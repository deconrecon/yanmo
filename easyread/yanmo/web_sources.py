"""研墨：网页文章的站点规则和正文识别（阶段 5）。

snapshot.freeze 把网页冻成快照、按 DOM 切段。研墨在它前面加一步 prepare：
- 微信公众号：正文默认藏着（等脚本显示），图片只有 data-src；这里显示出来、去掉二维码等页面外壳，
  作者取公众号名、日期取页面里的发布时间。遇到“环境异常”验证页直接告诉用户，不绕过。
- 其他网页：用 trafilatura（Apache-2.0）判断哪一块是正文，给那个容器标上 data-yanmo-main，
  freeze 只在里面切段，导航、侧栏、推荐、评论区不进段落。只用它挑容器和取作者、日期、站点名；
  正文仍按原网页的 DOM 切，图、图注、代码不丢，阅读器里还是原网页的样子。
- 用 <br><br> 分段、没有 <p> 的老式网页（整篇在一个 <td> 里），把每段包进 <p>，不然整篇会成一段。
X / Twitter 链接见 web_x.py（FxTwitter，默认关）。
"""
from __future__ import annotations

import html
import re
import warnings
from datetime import datetime, timezone
from urllib.parse import urlparse

from bs4 import BeautifulSoup, Comment, NavigableString, Tag

from ..app.i18n import tr

MAIN = "data-yanmo-main"
TITLE = "data-yanmo-title"  # 正文容器外面的文章标题 <h1>
MORE = "data-yanmo-more"  # 正文容器外的补充区块（如登录后导入的 X 评论区），freeze 接着切段
_SKIP = {"script", "style", "noscript", "template", "svg", "math", "head", "title"}
_INLINE = {"a", "abbr", "b", "bdi", "bdo", "big", "cite", "code", "data", "del", "dfn", "em", "font", "i", "img",
           "ins", "kbd", "mark", "nobr", "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time",
           "tt", "u", "var", "wbr", "br"}
_NO_WRAP = {"p", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "code", "a", "button", "label", "summary"}


class WebBlocked(ValueError):
    """网页需要验证或登录才能看，研墨不绕过；带错误码给导入框显示原位替代入口。"""
    code = "web_blocked"

    def __init__(self, message: str, code: str | None = None):
        super().__init__(message)
        if code:
            self.code = code


class VerifyPage(WebBlocked):
    """网站要求先做人机验证，研墨不绕过。"""
    code = "web_verify"


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _wechat(url: str) -> bool:
    return (urlparse(url).hostname or "").lower() in ("mp.weixin.qq.com", "weixin.qq.com")


def check_blocked(soup, url: str) -> None:
    """验证页、已删除的公众号文章：说清楚原因，别冻成一篇“正文”只有一句话的文章。"""
    text = _norm(soup.get_text(" ")) if soup else ""
    raw = str(soup)[:400_000] if soup else ""
    page = url + " " + raw[:20_000]
    if _wechat(url) and (("环境异常" in text and "验证" in text) or "wappoc_appmsgcaptcha" in page or "secitptpage" in page):  # i18n-ok 识别网页上的字
        raise VerifyPage(tr("公众号要求先在浏览器里完成验证（“环境异常”页面），研墨不会绕过验证。请稍后再试，"
                            "或在浏览器里打开这篇文章，复制正文后用“粘贴网页正文”导入；桌面版也可以用“登录后导入”。"))
    if _wechat(url) and not soup.select_one("#js_content") and re.search(
            "该内容已被发布者删除|此内容因违规无法查看|内容无法查看|该公众号已迁移", text):  # i18n-ok 识别网页上的字
        raise ValueError(tr("这篇公众号文章已经删除，或者现在看不了。"))


# ---------- 微信公众号 ----------

def _js_var(raw: str, name: str) -> str:
    m = re.search(r"\bvar\s+" + name + r"""\s*=\s*(?:htmlDecode\()?\s*(["'])(.*?)\1""", raw)
    return html.unescape(m.group(2)).strip() if m else ""


def _wechat_prepare(soup, raw: str) -> dict:
    extra = {}
    name_tag = soup.select_one("#js_name")
    nickname = _js_var(raw, "nickname") or (_norm(name_tag.get_text()) if name_tag else "")
    author = _js_var(raw, "author")
    ct = _js_var(raw, "ct")
    title = _js_var(raw, "msg_title")
    heading = soup.select_one("#activity-name")
    if not title and heading:
        title = _norm(heading.get_text())
    if title:
        extra["title_en"] = title
    if author or nickname:
        extra["authors"] = author or nickname
    if nickname:
        extra["venue"] = nickname
    if ct.isdigit():
        extra["date"] = datetime.fromtimestamp(int(ct), timezone.utc).astimezone().strftime("%Y-%m-%d")
    content = soup.select_one("#js_content")
    if not content:
        return extra
    # 正文要等页面脚本显示；快照里没有脚本，直接去掉隐藏
    style = re.sub(r"(visibility\s*:\s*hidden|opacity\s*:\s*0)\s*;?", "", content.get("style", ""), flags=re.I).strip()
    if style:
        content["style"] = style
    else:
        content.attrs.pop("style", None)
    for img in soup.find_all("img"):
        if img.get("data-src") and not (img.get("src") or "").startswith("http"):
            img["src"] = img["data-src"]
    keep = soup.select_one("#img-content") or content
    # 页面外壳：只留从 <body> 到文章的这一条路，旁边的二维码、广告、底部工具栏、各种弹窗都去掉（样式表留着）
    node = keep
    while node.parent and node.parent.name not in ("[document]", "html"):
        for sib in list(node.parent.children):
            if sib is not node and isinstance(sib, Tag) and sib.name not in ("style", "link", "meta"):
                sib.decompose()
        node = node.parent
    for sel in ("#js_novel_card", "#js_tags", ".rich_media_tool", "#js_pc_qr_code", "#js_sponsor_ad_area", "#js_top_ad_area"):
        for el in keep.select(sel):
            el.decompose()
    meta_line = soup.select_one("#meta_content")
    if meta_line:
        meta_line["translate"] = "no"  # 公众号名、日期这一行不进段落
        when = meta_line.select_one("#publish_time")
        if when is not None and not _norm(when.get_text()) and extra.get("date"):
            when.string = extra["date"]
    keep[MAIN] = ""
    return extra


# ---------- 一般网页：trafilatura 找正文容器 ----------

def _extract(raw: str, url: str):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")  # urllib3 没装 SOCKS 支持时的提示，和这里无关
            import trafilatura
            return trafilatura.bare_extraction(raw, url=url, with_metadata=True, include_comments=False,
                                               include_tables=True, include_images=False, favor_recall=True,
                                               # 只认页面上写明的日期；“只找到年份就当 1 月 1 日”的猜测不要
                                               date_extraction_params={"extensive_search": False, "original_date": True})
    except Exception:  # noqa: BLE001  解析失败、没装上：退回原来按 <article>/<main> 找
        return None


def _text_nodes(root):
    for node in root.find_all(string=True):
        if isinstance(node, Comment) or not node.strip():
            continue
        if any(p.name in _SKIP for p in node.parents):
            continue
        yield node


def _container(soup, text: str, title: str):
    """正文所在的最小元素：从 <body> 往下走，只要某个子元素装着 95% 以上和 trafilatura 正文对得上的字，就进去。"""
    body = soup.body
    target = _norm(text)
    if not body or len(target) < 200:
        return None
    weight, total = {}, 0
    for node in _text_nodes(body):
        piece = _norm(str(node))
        if len(piece) < 15 or piece not in target:
            continue
        total += len(piece)
        for p in node.parents:
            weight[id(p)] = weight.get(id(p), 0) + len(piece)
            if p is body:
                break
    if total < 0.5 * len(target):
        return None
    node = body
    while True:
        child = next((c for c in node.find_all(True, recursive=False) if weight.get(id(c), 0) >= 0.95 * total), None)
        if child is None:
            break
        node = child
    if node is body:
        return None
    return _with_title(node, soup, title)


def _with_title(node, soup, title: str):
    """正文容器常常不含文章标题（标题在外面的 <header> 里）；标题离得近就把它也包进来。"""
    t = _norm(title).lower()
    if len(t) < 4:
        return node
    inside = len(_norm(node.get_text(" ")))
    for h1 in soup.find_all("h1"):
        h = _norm(h1.get_text(" ")).lower()
        if len(h) < 4 or not (h in t or t in h):
            continue
        ups = {id(p) for p in h1.parents}
        if id(node) in ups:  # 标题本来就在里面
            return node
        top = next((p for p in node.parents if id(p) in ups), None)
        if (top is not None and top is not soup.body and top.name not in ("html", "[document]")
                and len(_norm(top.get_text(" "))) - inside <= len(h) + 400):
            return top
        if any(el is node for el in h1.next_elements):
            h1[TITLE] = ""  # 离得远（中间隔着目录、作者栏等）：容器不扩大，标题单独收进来，freeze 先读它
        return node
    return node


def _year_ok(date: str) -> str:
    return date if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date or "") else ""


def _plain(nodes) -> str:
    return _norm("".join(x.get_text() if isinstance(x, Tag) else str(x) for x in nodes))


def _wrap_br_paragraphs(root) -> int:
    """<br><br> 分段的老式网页（整篇在一个 <td>/<font> 里）：把每段包进 <p style="margin:0">。

    段落 = 被两个以上连续 <br>、或块元素（如 <blockquote>）隔开的一串行内内容；单个 <br> 是段内换行。
    包好以后去掉每段后面那个用来换行的 <br>，剩下的 <br> 还是原来的空行，看上去和原来一样。
    """
    wrapped = 0
    for el in [root, *root.find_all(True)]:
        if el.name in _SKIP or el.name in _NO_WRAP or any(p.name in _NO_WRAP for p in el.parents):
            continue
        kids = list(el.children)
        if sum(1 for k in kids if isinstance(k, Tag) and k.name == "br") < 2 or len(_norm(el.get_text(" "))) < 200:
            continue
        parts, cur, gap, split = [], [], [], False
        for k in kids:
            if isinstance(k, Tag) and k.name == "br":
                gap.append(k)
            elif isinstance(k, NavigableString) and not isinstance(k, Comment) and not k.strip():
                (gap if gap else cur).append(k)
            elif isinstance(k, Tag) and k.name not in _INLINE:
                parts.append((cur, gap))
                cur, gap = [], []
            else:
                if sum(1 for b in gap if isinstance(b, Tag)) >= 2:
                    parts.append((cur, gap))
                    cur, gap, split = [], [], split or bool(_plain(cur) or parts[-1][0])
                cur.extend(gap)
                gap = []
                cur.append(k)
        parts.append((cur, gap))
        texty = [part for part, _ in parts if _plain(part)]
        if not split or len(texty) < 2:
            continue
        soup = _soup_of(el)
        for part, gap in parts:
            if not _plain(part):
                continue
            p = soup.new_tag("p", attrs={"style": "margin:0"})
            part[0].insert_before(p)
            for x in part:
                p.append(x.extract())
            wrapped += 1
            first = next((b for b in gap if isinstance(b, Tag)), None)
            if first is not None:
                first.decompose()
    return wrapped


def _soup_of(el):
    while el.parent is not None:
        el = el.parent
    return el


def prepare(soup, url: str) -> dict:
    """冻快照之前整理网页；返回要补进 meta 的字段（作者、日期、站点名、标题，只在原来没有时用）。"""
    check_blocked(soup, url)
    raw = str(soup)
    if _wechat(url):
        extra = _wechat_prepare(soup, raw)
    else:
        extra = {}
        if soup.body and not soup.find(attrs={MAIN: True}):
            # 补充区块（如评论区）先暂离，免得短帖子时 trafilatura 错把评论区当成正文容器
            stashed = []
            for el in list(soup.find_all(attrs={MORE: True})):
                if any(p.has_attr(MORE) for p in el.parents):
                    continue
                mark = soup.new_tag("span")
                el.replace_with(mark)
                stashed.append((mark, el))
            try:
                doc = _extract(str(soup) if stashed else raw, url)
                if doc is not None:
                    title = getattr(doc, "title", "") or ""
                    main = _container(soup, getattr(doc, "text", "") or "", title)
                    if main is not None:
                        main[MAIN] = ""
                    author, date, site = (getattr(doc, k, "") or "" for k in ("author", "date", "sitename"))
                    extra = {k: v for k, v in (("authors", _norm(author)), ("date", _year_ok(date)),
                                                ("venue", "" if site.startswith("@") else _norm(site)),
                                                ("title_en", _norm(title))) if v}
            finally:
                for mark, el in stashed:
                    mark.replace_with(el)
    root = soup.find(attrs={MAIN: True}) or soup.body
    if root is not None:
        _wrap_br_paragraphs(root)
    return extra


def merge_meta(meta: dict, extra: dict, *, override: bool = False) -> dict:
    """网页 <meta> 里有的优先（公众号的规则 override=True：页面上的 meta 不准）。站点名只替换默认的主机名。"""
    host = urlparse(meta.get("url", "")).hostname
    for k, v in extra.items():
        if not v:
            continue
        if override or not meta.get(k) or (k == "venue" and meta.get(k) == host):
            meta[k] = v
    return meta


def freeze(soup, url: str, extra: dict | None = None, *, assets=None):
    """snapshot.fetch、X 帖子、粘贴导入、登录后导入共用：整理 → 冻快照 → 补 meta。

    extra 是调用方确定知道的信息（X 帖子的作者、日期；粘贴时用户填的标题），比网页上猜的优先。"""
    from ..weblog import snapshot
    found = prepare(soup, url)
    html_text, meta, blocks = snapshot.freeze(soup, url, assets=assets)  # assets：上游互动网页不存资源
    merge_meta(meta, found, override=_wechat(url))
    merge_meta(meta, extra or {}, override=True)
    stamp = re.match(r"(\d{4}-\d{2}-\d{2})T\d", meta.get("date") or "")
    if stamp:  # article:published_time 常是 2023-06-23T00:00:00+00:00，只留页面上写的那一天
        meta["date"] = stamp.group(1)
    return html_text, meta, blocks


# ---------- 科研看板用（阶段 5e） ----------
def lead(paper: dict, limit: int = 600) -> str:
    """网页文章正文开头几段（代替摘要）：跳过标题、图、代码，凑够 limit 个字为止。"""
    out, size = [], 0
    for b in paper.get("blocks") or []:
        if b.get("type") != "para" or str(b.get("en", "")).startswith("```"):
            continue
        text = _norm(b.get("zh") or b.get("en") or "")
        if len(text) < 2:
            continue
        out.append(text)
        size += len(text)
        if size >= limit:
            break
    joined = " ".join(out)
    return joined if len(joined) <= limit else joined[:limit].rstrip() + "…"


def page_info(url: str) -> dict:
    """候选清单加一个网页链接：读这一页的标题、站点、作者、日期、简介（只读这一页，不跟链接）。读不到就只有链接。"""
    from . import web_x
    host = (urlparse(url).hostname or "").lower()
    info = {"title": url, "venue": host[4:] if host.startswith("www.") else host}
    if web_x.is_x(url):  # X 不登录读不到，链接里有作者就写上
        m = re.match(r"^/([A-Za-z0-9_]{1,15})/status", urlparse(url).path)
        info.update(venue="X", title=tr("@{user} 的帖子", user=m.group(1)) if m else url)
        return info
    from ..weblog import snapshot
    try:
        soup, final = snapshot._read_page(url)
    except Exception:  # noqa: BLE001  打不开也照样加进候选，读的时候再导入
        return info
    def meta(*keys):
        for k in keys:
            tag = soup.find("meta", attrs={"property": k}) or soup.find("meta", attrs={"name": k})
            if tag and _norm(tag.get("content", "")):
                return _norm(tag["content"])
        return ""
    title = meta("og:title", "twitter:title") or (_norm(soup.title.get_text()) if soup.title else "")
    if _wechat(final):
        raw = str(soup)
        title = _js_var(raw, "msg_title") or title
        info["venue"] = _js_var(raw, "nickname") or info["venue"]
        ct = _js_var(raw, "ct")
        if ct.isdigit():
            info["year"] = datetime.fromtimestamp(int(ct), timezone.utc).year
    else:
        doc = _extract(str(soup), final)  # 页面 <meta> 里没写的站点名、作者、日期，用 trafilatura 认出来的补上
        guess = lambda k: _norm(getattr(doc, k, "") or "") if doc is not None else ""
        site = guess("sitename")
        info["venue"] = meta("og:site_name") or ("" if site.startswith("@") else site) or info["venue"]
        date = meta("article:published_time", "date", "citation_publication_date") or _year_ok(guess("date"))
        if re.match(r"\d{4}", date):
            info["year"] = int(date[:4])
        info["authors"] = guess("author")
    info.update({k: v for k, v in (("title", title[:1000]), ("authors", meta("author", "article:author", "citation_author")[:1000]),
                                   ("abstract", meta("og:description", "description", "twitter:description")[:3000])) if v})
    if not info.get("authors"):
        info.pop("authors", None)
    return info
