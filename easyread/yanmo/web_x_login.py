"""研墨：登录后导入 X 帖子（去账号外壳、提主帖信息、插评论区）。

桌面版窗口登录后打开 X 单条帖子（/status/<数字>），标好主帖 data-yanmo-focal，
按 X 显示顺序收前 20 条评论放进 x_replies，和整页 HTML 一起交给 /api/yanmo/web/page。
这里先把左右栏、回复框、虚拟列表占位和未读数清掉，从主帖 DOM 取作者、日期和标题，
有 x_replies 时在主帖后面插评论区（带 data-yanmo-more，阅读排版也会切成段）。
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from urllib.parse import urlparse

from bs4 import BeautifulSoup, Comment, NavigableString, Tag

from ..app.i18n import tr
from . import web_sources, web_x

MAX_REPLIES = 40
MAX_TEXT = 5000
MAX_REASON = 300
MAX_PHOTOS = 4
_MAX_TS = 253402300799  # 9999-12-31T23:59:59Z，防止异常大时间戳让 fromtimestamp 报错

_UNREAD = re.compile(r"^\s*\(\d+\+?\)\s+")
_HANDLE = re.compile(r"^[A-Za-z0-9_]{1,15}$")
_DIGITS = re.compile(r"^[0-9]+$")
_PROFILE_HREF = re.compile(r"^(?:https?://(?:www\.|mobile\.)?(?:x|twitter)\.com)?/([A-Za-z0-9_]{1,15})/?$", re.I)
_URL_HANDLE = re.compile(r"^/([A-Za-z0-9_]{1,15})/status(?:es)?/", re.I)

_CHROME_SELECTORS = (
    'header[role="banner"]',
    '[data-testid="sidebarColumn"]',
    '[data-testid="BottomBar"]',
    '[data-testid="chat-drawer-root"]',
    '[data-testid="GrokDrawer"]',
    "#layers",
)

# 去掉左右栏后让中间栏居中，宽度不超过 X 原来的 600px 左右
CHROME_CSS = (
    'main[role="main"]{align-items:center !important;width:100% !important}'
    'main[role="main"]>div{width:100% !important;max-width:600px !important;margin-left:auto !important;margin-right:auto !important}'
    '[data-testid="primaryColumn"]{max-width:600px !important;width:100% !important;margin-left:auto !important;margin-right:auto !important;box-sizing:border-box}'
)

# 只作用于评论区，文字与背景继承 X 原页（兼容浅色/深色），分隔线用半透明 currentColor
COMMENTS_CSS = (
    '.yx-comments{color:inherit;background:transparent;'
    'font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;'
    'border-top:2px solid color-mix(in srgb,currentColor 18%,transparent);margin:1.6em 0 2em;padding:1em 16px 0}'
    '.yx-comments h2{font-size:1.25em;line-height:1.35;margin:0 0 .5em;color:inherit}'
    '.yx-comments .yx-c{font-size:15px;margin:1.1em 0;padding-top:.9em;'
    'border-top:1px solid color-mix(in srgb,currentColor 12%,transparent)}'
    '.yx-comments .yx-c:first-of-type{border-top:0;padding-top:0}'
    '.yx-comments .yx-cby{font-size:13px;opacity:.68;margin:0 0 .3em;color:inherit}'
    '.yx-comments .yx-c p{margin:.35em 0;color:inherit;word-break:break-word}'
    '.yx-comments .yx-c a{color:inherit;text-decoration:underline}'
    '.yx-comments .yx-cby a{color:inherit;text-decoration:none}'
    '.yx-comments .yx-cby a:hover{text-decoration:underline}'
    '.yx-comments .yx-mine{border-left:3px solid color-mix(in srgb,currentColor 35%,transparent);padding-left:.85em}'
    '.yx-comments .yx-badge{display:inline-block;font-size:11px;line-height:1.4;padding:0 .45em;border-radius:4px;'
    'border:1px solid color-mix(in srgb,currentColor 35%,transparent);vertical-align:1px}'
    '.yx-comments figure{margin:.6em 0}'
    '.yx-comments img{max-width:100%;height:auto;border-radius:10px;display:block}'
)


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _status_pat(sid: str) -> re.Pattern:
    return re.compile(rf"/status(?:es)?/{re.escape(sid)}(?:[/?#]|$)")


def _find_focal(soup: BeautifulSoup, sid: str = "") -> Tag | None:
    focal = soup.select_one("[data-yanmo-focal]")
    if focal is not None:
        return focal
    focal = soup.select_one('article[data-testid="tweet"][tabindex="-1"]')
    if focal is not None:
        return focal
    if sid:
        pat = _status_pat(sid)
        articles = soup.select('article[data-testid="tweet"]') or soup.find_all("article")
        for art in articles:
            for a in art.find_all("a", href=True):
                if a.find("time") is not None and pat.search(str(a["href"])):
                    return art
    return None


def _drop_style(tag: Tag, *names: str) -> None:
    raw = tag.get("style")
    if not raw:
        return
    drop = {n.lower() for n in names}
    kept = []
    for part in raw.split(";"):
        piece = part.strip()
        if not piece:
            continue
        if ":" in piece:
            k, v = piece.split(":", 1)
            key = k.strip().lower()
            if key in drop and (key != "position" or v.strip().lower().startswith("absolute")):
                continue
        kept.append(piece)
    if kept:
        tag["style"] = "; ".join(kept)
    else:
        tag.attrs.pop("style", None)


def _ensure_style(soup: BeautifulSoup, attr: str, css: str) -> None:
    head = soup.head
    if head is None:
        if soup.html is None:
            return
        head = soup.new_tag("head")
        soup.html.insert(0, head)
    if soup.find("style", attrs={attr: True}) is not None:
        return
    style = soup.new_tag("style", attrs={attr: ""})
    style.string = css
    head.append(style)


def strip_chrome(soup: BeautifulSoup, sid: str = "") -> BeautifulSoup:
    """去掉 X 登录后页面的账号外壳、回复框和虚拟列表占位；重复调用结果不变。"""
    col = soup.select_one('[data-testid="primaryColumn"]')
    if col is not None:
        node = col
        while node.parent is not None and node.parent.name not in ("[document]", "html"):
            for sib in list(node.parent.children):
                if sib is not node and isinstance(sib, Tag) and sib.name not in ("style", "link", "meta"):
                    sib.decompose()
            node = node.parent
    else:
        for sel in _CHROME_SELECTORS:
            for el in list(soup.select(sel)):
                el.decompose()

    # 删主帖下面的回复框（含 tweetTextarea_0 的整块）和 inline_reply_offscreen
    for box in list(soup.select('[data-testid="tweetTextarea_0"]')):
        if box.parent is None:
            continue
        cur = box
        while (cur.parent is not None and isinstance(cur.parent, Tag)
               and cur.parent.name not in ("body", "html", "[document]", "article", "section", "main")
               and cur.parent.get("data-testid") not in ("primaryColumn", "cellInnerDiv")
               and cur.parent.find("article") is None
               and cur.parent.select_one(".yx-comments") is None):
            cur = cur.parent
        cur.decompose()
    for el in list(soup.select('[data-testid="inline_reply_offscreen"]')):
        el.decompose()

    # 虚拟列表：只留主帖所在的 cellInnerDiv，去掉定位样式和父元素的 min-height
    focal = _find_focal(soup, sid)
    cell = focal.find_parent(attrs={"data-testid": "cellInnerDiv"}) if focal is not None else None
    if cell is not None:
        parent = cell.parent
        if parent is not None and isinstance(parent, Tag):
            passed = False
            for sib in list(parent.children):
                if sib is cell:
                    passed = True
                    continue
                if isinstance(sib, Tag) and sib.name not in ("style", "link", "meta"):
                    if sib.get("data-testid") == "cellInnerDiv" or passed:
                        sib.decompose()
            _drop_style(parent, "min-height")
        _drop_style(cell, "position", "transform", "-webkit-transform")

    _ensure_style(soup, "data-yanmo-x", CHROME_CSS)

    if soup.title is not None:
        old = soup.title.get_text()
        new = _UNREAD.sub("", old)
        if new != old:
            soup.title.string = new
    return soup


def strip_chrome_html(raw: str, sid: str = "") -> str:
    """导出离线 HTML 时清理旧的 X 登录后快照：只去外壳，不动正文、评论和 data-easyread-*。"""
    soup = BeautifulSoup(raw, "html.parser")
    strip_chrome(soup, sid=sid)
    return str(soup)


# ---------- 主帖信息 ----------

def _author_info(focal: Tag, url: str) -> tuple[str, str]:
    name, handle = "", ""
    box = focal.select_one('[data-testid="User-Name"]')
    if box is not None:
        for a in box.find_all("a", href=True):
            href = str(a["href"])
            if "/status/" in href or "/statuses/" in href:
                continue
            txt = _norm(a.get_text(" "))
            if txt.startswith("@") and _HANDLE.fullmatch(txt[1:]):
                if not handle:
                    handle = txt[1:]
            elif txt and not name:
                name = txt
            if not handle:
                m = _PROFILE_HREF.match(href)
                if m and m.group(1).lower() != "i":
                    handle = m.group(1)
    if not handle:
        m = _URL_HANDLE.match(urlparse(url).path)
        if m and m.group(1).lower() != "i":
            handle = m.group(1)
    return name, handle


def _parse_iso_date(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if s.endswith(("Z", "z")):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        m = re.match(r"(\d{4}-\d{2}-\d{2})", s)
        return m.group(1) if m else ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone().strftime("%Y-%m-%d")


def _post_date(focal: Tag, sid: str) -> str:
    if sid:
        pat = _status_pat(sid)
        for a in focal.find_all("a", href=True):
            if pat.search(str(a["href"])):
                t = a.find("time", attrs={"datetime": True})
                if t is not None:
                    return _parse_iso_date(t.get("datetime", ""))
    t = focal.select_one("time[datetime]")
    return _parse_iso_date(t.get("datetime", "")) if t is not None else ""


def _tweet_text(el: Tag) -> str:
    parts = []
    for node in el.descendants:
        if isinstance(node, Tag):
            if node.name == "br":
                parts.append("\n")
            elif node.name == "img" and node.get("alt"):
                parts.append(str(node["alt"]))
        elif isinstance(node, NavigableString) and not isinstance(node, Comment):
            parts.append(str(node))
    return "".join(parts)


def _extract_meta(focal: Tag, url: str, sid: str) -> tuple[dict, str]:
    name, handle = _author_info(focal, url)
    who = f"{name} (@{handle})" if name and handle else name or (f"@{handle}" if handle else "")
    date = _post_date(focal, sid)

    title = ""
    art_title = focal.select_one('[data-testid="twitter-article-title"]')
    if art_title is not None:
        title = _norm(art_title.get_text(" "))
        if title:
            art_title[web_sources.TITLE] = ""
    if not title:
        tt = focal.select_one('[data-testid="tweetText"]')
        if tt is not None:
            title = web_x._title_of(_tweet_text(tt))
    if not title:
        title = name or (f"@{handle}" if handle else "")

    extra = {"venue": "X", "web_via": "login"}
    if who:
        extra["authors"] = who
    if date:
        extra["date"] = date
    if title:
        extra["title_en"] = title
    return extra, handle


# ---------- 评论区 ----------

def _nonneg_int(v) -> int | None:
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def _clean_replies(raw: list) -> list[dict]:
    out = []
    for r in raw:
        if len(out) >= MAX_REPLIES:
            break
        if not isinstance(r, dict):
            continue
        rid = r.get("id")
        if not isinstance(rid, str) or not _DIGITS.fullmatch(rid):
            continue
        text = r.get("text")
        if not isinstance(text, str):
            continue
        author = r.get("author")
        if not isinstance(author, dict):
            continue
        name, screen_name = author.get("name"), author.get("screen_name")
        if not isinstance(name, str) or not isinstance(screen_name, str) or not _HANDLE.fullmatch(screen_name):
            continue
        ts = _nonneg_int(r.get("created_timestamp"))
        if ts is not None and ts > _MAX_TS:
            ts = None
        photos = []
        media = r.get("media")
        if isinstance(media, dict) and isinstance(media.get("photos"), list):
            for p in media["photos"]:
                if not isinstance(p, dict):
                    continue
                u = p.get("url")
                if isinstance(u, str) and u.startswith("https://") and urlparse(u).hostname:
                    photo = {"url": u}
                    if isinstance(p.get("altText"), str) and p["altText"]:
                        photo["altText"] = p["altText"][:500]
                    photos.append(photo)
                    if len(photos) >= MAX_PHOTOS:
                        break
        item = {
            "id": rid,
            "text": text[:MAX_TEXT],
            "author": {"name": name, "screen_name": screen_name},
            "likes": _nonneg_int(r.get("likes")),
            "created_timestamp": ts,
        }
        if photos:
            item["media"] = {"photos": photos}
        out.append(item)
    return out


def _comments_html(replies, author_handle: str) -> str:
    head = f'<section class="yx-comments" {web_sources.MORE}=""><h2>' + web_x._e(tr("评论")) + "</h2>"
    if isinstance(replies, str):
        reason = replies[:MAX_REASON]
        return head + '<p class="yx-cby" translate="no">' + web_x._e(tr("这次没取到评论：{msg}", msg=reason)) + "</p></section>"
    items = _clean_replies(replies)
    if not items:
        return head + '<p class="yx-cby" translate="no">' + web_x._e(tr("没有可收的评论。")) + "</p></section>"
    me = (author_handle or "").lower()
    note = '<p class="yx-cby" translate="no">' + web_x._e(
        tr("导入时按 X 显示的顺序收了前 {n} 条评论。", n=len(items))) + "</p>"
    parts = [head, note]
    for r in items:
        is_mine = bool(me) and r["author"]["screen_name"].lower() == me
        parts.append(web_x._comment(r, " yx-mine", badge=tr("帖子作者")) if is_mine else web_x._comment(r))
    return "".join(parts) + "</section>"


def prepare(soup: BeautifulSoup, url: str, replies=None) -> dict:
    """整理登录后导入的 X 帖子：去外壳、提主帖 meta、按需在主帖后插评论区。返回传给 freeze 的 extra。"""
    sid = web_x.status_id(url)
    strip_chrome(soup, sid=sid)
    focal = _find_focal(soup, sid)
    if focal is None:
        return {"venue": "X", "web_via": "login"}
    extra, handle = _extract_meta(focal, url, sid)
    web_x.tidy_links(focal)  # 手写的 Markdown 链接、独占一行的链接外壳
    if isinstance(replies, (list, str)):
        sec = BeautifulSoup(_comments_html(replies, handle), "html.parser").find("section")
        if sec is not None:
            focal.insert_after(sec)
            _ensure_style(soup, "data-yanmo-x-comments", COMMENTS_CSS)
    return extra
