"""研墨：X / Twitter 帖子导入（阶段 5b）。

X 的网页不登录看不到内容。研墨不碰浏览器里的登录信息，可以选的路有三条：
- 设置里打开“用 FxTwitter 导入 X 帖子”（默认关）：向 FxTwitter 的公开接口（api.fxtwitter.com，开源项目 FxEmbed，MIT）
  要这条帖子和作者自己接着发的整串帖子，拼成一篇文章；长文（X Articles）按段落、小标题、列表、图片、代码拼。
  打开后，要导入的帖子链接会发给这个第三方服务。帖子有社区注释（Community Note）的一起收进来。
- 另一个开关“连同评论一起导入”（默认关，要先开 FxTwitter）：再向 FxTwitter 要一次这条帖子的评论，只取第一页
  （按点赞排，约 40 条），作者在评论区的回复连同被回复的那条评论都收，别人的评论收点赞最多的 20 条，放在正文后面。
- 粘贴网页正文、桌面版登录后导入（web_import.py）。
设置存在应用配置旁边的 yanmo-web.json，只在这台电脑上。
"""
from __future__ import annotations

import html
import json
import re
import threading
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from bs4 import BeautifulSoup, NavigableString, Tag

from ..app import config
from ..app.i18n import tr
from ..library.store import DataReadError, read_json, write_json_atomic
from ..pdf import sources
from ..server import http
from .web_sources import WebBlocked

API = "https://api.fxtwitter.com/2/thread/{id}"
CONVERSATION = "https://api.fxtwitter.com/2/conversation/{id}?ranking_mode=likes"
TOP_REPLIES = 20  # 别人的评论最多收几条
HOSTS = {"x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com", "fxtwitter.com", "fixupx.com",
         "vxtwitter.com", "fixvx.com", "nitter.net"}
_STATUS = re.compile(r"^/(?:[A-Za-z0-9_]{1,15}|i(?:/web)?)/status(?:es)?/(\d{1,25})(?:/|$)")
_lock = threading.Lock()


# ---------- 设置 ----------
def _file() -> Path:
    return config.CONFIG_PATH.with_name("yanmo-web.json")


def settings() -> dict:
    try:
        data = read_json(_file(), {}) or {}
    except (UnicodeError, ValueError):
        raise DataReadError(_file()) from None
    data = data if isinstance(data, dict) else {}
    return {"fxtwitter": data.get("fxtwitter") is True, "x_replies": data.get("x_replies") is True}


def save(body) -> dict:
    if not isinstance(body, dict):
        raise ValueError(tr("设置格式不对"))
    with _lock:
        current = settings()
        for key in ("fxtwitter", "x_replies"):
            if key in body:
                current[key] = body[key] is True
        write_json_atomic(_file(), current)
    return current


# ---------- 链接 ----------
def is_x(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    host = host[4:] if host.startswith("www.") else host
    return host in HOSTS


def status_id(url: str) -> str:
    m = _STATUS.match(urlparse(url).path)
    return m.group(1) if m else ""


def special(url: str):
    """X 帖子：返回 (网页, 链接, 补充信息)，交给 web_sources.freeze；别的链接返回 None，照常读网页。"""
    if not is_x(url):
        return None
    sid = status_id(url)
    if not sid:
        raise ValueError(tr("X 只能导入单条帖子（链接里有 /status/ 的那种）。长文请打开它的帖子链接再导入。"))
    opts = settings()
    if not opts["fxtwitter"]:
        raise WebBlocked(tr("X 的网页要登录才能看到内容。可以在“设置 → 网页文章”里打开“用 FxTwitter 导入 X 帖子”；"
                            "也可以复制帖子内容，用“粘贴网页正文”导入；桌面版还可以用“登录后导入”。"), code="web_login")
    data = _get_thread(sid)
    return build(data, sid, _get_replies(sid) if opts["x_replies"] else None)


def _get_replies(sid: str):
    """评论第一页（按点赞排）。取不到不影响导入帖子本身：返回出错的说明，文章里写一句。"""
    try:
        data = _get_thread(sid, CONVERSATION)
    except ValueError as e:
        return str(e)
    replies = data.get("replies")
    return [r for r in replies if isinstance(r, dict)] if isinstance(replies, list) else []


def _get_thread(sid: str, api: str = API) -> dict:
    req = urllib.request.Request(api.format(id=sid), headers={"User-Agent": sources.UA, "Accept": "application/json"})
    try:
        with http.urlopen(req, timeout=30) as r:
            data = json.loads(r.read(8_000_000))
    except urllib.error.HTTPError as e:
        data = _error_body(e)
    except (OSError, ValueError) as e:
        raise ValueError(tr("连不上 FxTwitter（{err}）。请稍后再试，或用“粘贴网页正文”导入。", err=e)) from None
    code = data.get("code", 200) if isinstance(data, dict) else 500
    if code == 200 and isinstance(data.get("status"), dict):
        return data
    if code == 404:
        raise ValueError(tr("找不到这条帖子：可能已经删除，或者账号不公开。"))
    if code == 401:
        raise WebBlocked(tr("这条帖子的账号不公开，FxTwitter 读不到。可以在桌面版用“登录后导入”。"), code="web_login")
    raise ValueError(tr("FxTwitter 暂时没给出这条帖子（{code}）。请稍后再试，或用“粘贴网页正文”导入。", code=code))


def _error_body(e) -> dict:
    try:
        data = json.loads(e.read(100_000))
        return data if isinstance(data, dict) else {"code": e.code}
    except (OSError, ValueError):
        return {"code": e.code}


# ---------- 拼成一篇文章 ----------
CSS = """body{max-width:38em;margin:2.2em auto;padding:0 1.2em;font:17px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1d1d1f;background:#fff}
h1{font-size:1.6em;line-height:1.3;margin:0 0 .4em}h2{font-size:1.3em;margin:1.6em 0 .5em}h3{font-size:1.1em;margin:1.4em 0 .4em}
img,video{max-width:100%;height:auto;border-radius:10px}figure{margin:1em 0}a{color:#1d6fb8}
.yx-by{color:#6e6e73;font-size:14px;margin:0 0 1.4em}.yx-post+.yx-post{border-top:1px solid #e5e5ea;margin-top:1.3em;padding-top:1.3em}
blockquote{margin:1em 0;padding:.3em 1em;border-left:3px solid #d2d2d7;color:#3a3a3c}
.yx-quote{border:1px solid #e5e5ea;border-radius:12px;padding:.6em 1em}.yx-quote .yx-by{margin:0 0 .3em}
pre{background:#f5f5f7;padding:.8em 1em;border-radius:8px;overflow:auto;font-size:14px;line-height:1.5}
.yx-note{background:#fff8e6;border:1px solid #f0dca8;border-radius:10px;padding:.5em 1em;margin:1em 0;font-size:15px}
.yx-note-h{font-weight:600;margin:.2em 0}.yx-comments{border-top:2px solid #e5e5ea;margin-top:2.4em;padding-top:.6em}
.yx-c{font-size:15px;margin:1.1em 0}.yx-cby{color:#6e6e73;font-size:13px;margin:0 0 .2em}.yx-c p{margin:.3em 0}
.yx-pair{border-left:3px solid #d2d2d7;padding-left:1em;margin:1.2em 0}.yx-pair .yx-c{margin:.6em 0}.yx-mine{color:#1d1d1f}
.yx-ctx{color:#3a3a3c}"""


def _e(s) -> str:
    return html.escape(str(s or ""), quote=True)


def _date(st: dict) -> str:
    ts = st.get("created_timestamp")
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, timezone.utc).astimezone().strftime("%Y-%m-%d")
    return ""


def _url(st: dict, sid: str = "") -> str:
    a = st.get("author") or {}
    sid = str(st.get("id") or sid)
    return f"https://x.com/{a.get('screen_name') or 'i'}/status/{sid}"


def _by(st: dict, sid: str = "") -> str:
    a = st.get("author") or {}
    name, handle, when = a.get("name") or "", a.get("screen_name") or "", _date(st)
    parts = [f"<b>{_e(name)}</b>" if name else "", f"@{_e(handle)}" if handle else "",
             f'<a href="{_e(_url(st, sid))}">{_e(when or "x.com")}</a>']
    return '<p class="yx-by" translate="no">' + " · ".join(p for p in parts if p) + "</p>"


_LINK = re.compile(r"https?://[^\s<>\"]+")


def _linkify(text: str) -> str:
    out, last = [], 0
    for m in _LINK.finditer(text):
        url = m.group(0).rstrip(".,;:!?)）】」’”")
        out += [_e(text[last:m.start()]), f'<a href="{_e(url)}">{_e(url)}</a>']
        last = m.start() + len(url)
    out.append(_e(text[last:]))
    return "".join(out)


def _paragraphs(text: str) -> str:
    """帖子正文：空行分段，单个换行保留。"""
    paras = [p.strip("\n") for p in re.split(r"\n\s*\n", (text or "").strip()) if p.strip()]
    return "".join("<p>" + "<br>".join(_linkify(line) for line in p.split("\n")) + "</p>" for p in paras)


def _media(st: dict) -> str:
    media = st.get("media") or {}
    items = media.get("all") or [*(media.get("photos") or []), *(media.get("videos") or [])]
    out = []
    for m in items:
        if not isinstance(m, dict) or not m.get("url"):
            continue
        if m.get("type") in ("video", "gif"):
            poster = f' poster="{_e(m.get("thumbnail_url"))}"' if m.get("thumbnail_url") else ""
            loop = " loop muted autoplay playsinline" if m.get("type") == "gif" else ""
            out.append(f'<figure><video controls preload="none"{poster}{loop} src="{_e(m["url"])}"></video></figure>')
        else:
            out.append(f'<figure><img src="{_e(m["url"])}" alt="{_e(m.get("altText") or "")}"></figure>')
    return "".join(out)


def _quote(st: dict) -> str:
    q = st.get("quote")
    if not isinstance(q, dict) or q.get("type") == "tombstone" or not (q.get("text") or q.get("media")):
        return ""
    return '<blockquote class="yx-quote">' + _by(q) + _paragraphs(q.get("text") or "") + _media(q) + "</blockquote>"


def _note(st: dict) -> str:
    """社区注释（Community Note）：X 在帖子下面给所有人看的补充背景。"""
    n = st.get("community_note")
    text = n.get("text") if isinstance(n, dict) else ""
    if not isinstance(text, str) or not text.strip():
        return ""
    return '<aside class="yx-note"><p class="yx-note-h">' + _e(tr("社区注释")) + "</p>" + _paragraphs(text) + "</aside>"


def _post(st: dict, sid: str = "") -> str:
    return '<div class="yx-post">' + _paragraphs(st.get("text") or "") + _media(st) + _quote(st) + _note(st) + "</div>"


# ---------- 评论（开关“连同评论一起导入”） ----------
_MENTIONS = re.compile(r"^(?:@[A-Za-z0-9_]{1,15}\s+)*@[A-Za-z0-9_]{1,15}(?:\s+|$)")


def _reply_text(r: dict) -> str:
    """X 不显示评论开头那串 @账号（回复给谁），这里也去掉。"""
    return _MENTIONS.sub("", (r.get("text") or "").lstrip(), count=1)


def _handle(st: dict) -> str:
    return str((st.get("author") or {}).get("screen_name") or "").lower()


def _comment(r: dict, cls: str = "", badge: str = "") -> str:
    # 署名单独一段、不标 translate="no"：研墨排版（只显示段落）里也要看得出是谁说的
    a = r.get("author") or {}
    name, handle = a.get("name") or "", a.get("screen_name") or ""
    who = f"{name} (@{handle})" if name and handle else name or (f"@{handle}" if handle else "")
    likes = r.get("likes")
    bits = [_e(who), f'<span class="yx-badge">{_e(badge)}</span>' if badge else "",
            f"♥ {likes:,}" if isinstance(likes, int) and likes > 0 else "",
            f'<a href="{_e(_url(r))}">{_e(_date(r) or "x.com")}</a>']
    return (f'<div class="yx-c{cls}"><p class="yx-cby">' + " · ".join(b for b in bits if b) + "</p>" +
            _paragraphs(_reply_text(r)) + _media(r) + _quote(r) + "</div>")


def _comments(replies, root: dict, thread_ids: set) -> str:
    """作者在评论区的回复（连同被回复的那条）+ 别人点赞最多的评论。replies 是字符串时表示没取到。"""
    head = '<section class="yx-comments"><h2>' + _e(tr("评论")) + "</h2>"
    if isinstance(replies, str):
        return head + '<p class="yx-cby" translate="no">' + _e(tr("这次没取到评论：{msg}", msg=replies)) + "</p></section>"
    me = _handle(root)
    seen = set(thread_ids)
    items = [r for r in replies if str(r.get("id")) not in seen and r.get("type", "status") == "status"]
    by_id = {str(r.get("id")): r for r in items}
    mine = sorted((r for r in items if _handle(r) == me), key=lambda r: r.get("created_timestamp") or 0)
    pairs = []
    for r in mine:
        to = r.get("replying_to") if isinstance(r.get("replying_to"), dict) else {}
        ctx = by_id.get(str(to.get("status") or ""))
        if ctx is not None and _handle(ctx) != me:
            seen.add(str(ctx.get("id")))
            pairs.append('<div class="yx-pair">' + _comment(ctx, " yx-ctx") + _comment(r, " yx-mine") + "</div>")
        else:
            pairs.append('<div class="yx-pair">' + _comment(r, " yx-mine") + "</div>")
    seen.update(str(r.get("id")) for r in mine)
    tops = {str(root.get("id"))} | set(thread_ids)  # 直接评论帖子（或整串里的某一条）的，不收楼中楼
    others = [r for r in items if str(r.get("id")) not in seen and _handle(r) != me
              and str((r.get("replying_to") or {}).get("status") or "") in tops
              and (_reply_text(r).strip() or r.get("media"))]
    others = sorted(others, key=lambda r: -(r.get("likes") or 0) if isinstance(r.get("likes"), int) else 0)[:TOP_REPLIES]
    total = root.get("replies")
    out = [head, '<p class="yx-cby" translate="no">' + _e(tr(
        "导入时从 FxTwitter 取的第一页评论（这条帖子共 {total} 条评论）：作者的回复 {mine} 条，别人的评论按点赞取前 {top} 条。",
        total=f"{total:,}" if isinstance(total, int) else "?", mine=len(mine), top=len(others))) + "</p>"]
    if pairs:
        out += ["<h3>" + _e(tr("作者的回复")) + "</h3>", *pairs]
    if others:
        out += ["<h3>" + _e(tr("点赞最多的评论")) + "</h3>", *(_comment(r) for r in others)]
    if not pairs and not others:
        out.append('<p class="yx-cby" translate="no">' + _e(tr("没有可收的评论。")) + "</p>")
    return "".join(out) + "</section>"


def _title_of(text: str) -> str:
    line = next((l.strip() for l in (text or "").splitlines() if l.strip()), "")
    line = _LINK.sub("", line).strip() or line
    return line if len(line) <= 80 else line[:78].rstrip() + "…"


def build(data: dict, sid: str, replies=None):
    """replies：None 不收评论；列表是 FxTwitter 评论接口的第一页；字符串是没取到评论的原因。"""
    st = data["status"]
    # 整串里这条用 status 那份（字段最全，比如引用的帖子）；整串里没有它就放在最前面
    thread = [st if str(t.get("id")) == str(st.get("id")) else t for t in (data.get("thread") or []) if isinstance(t, dict)]
    if not any(t is st for t in thread):
        thread.insert(0, st)
    author = st.get("author") or {}
    article = st.get("article") if isinstance(st.get("article"), dict) else None
    if article:
        title = article.get("title") or _title_of(st.get("text"))
        body = "<h1>" + _e(title) + "</h1>" + _by(st, sid) + _note(st) + _article(article)
    else:
        title = _title_of(st.get("text")) or (author.get("name") or "X")
        body = _by(st, sid) + "".join(_post(t) for t in thread)
    if replies is not None:
        body += _comments(replies, st, {str(t.get("id")) for t in thread})
    name, handle = author.get("name") or "", author.get("screen_name") or ""
    who = f"{name} (@{handle})" if name and handle else name or handle
    url = _url(st, sid)
    doc = (f'<!doctype html><html lang="{_e(st.get("lang") or "")}"><head><meta charset="utf-8"><title>{_e(title)}</title>'
           f'<meta property="og:title" content="{_e(title)}"><meta name="author" content="{_e(who)}">'
           f'<style>{CSS}</style></head><body><article data-yanmo-main>{body}</article></body></html>')
    extra = {"authors": who, "venue": "X", "date": _date(st), "title_en": title, "web_via": "fxtwitter"}
    soup = BeautifulSoup(doc, "html.parser")
    tidy_links(soup.find("article"))
    return soup, url, {k: v for k, v in extra.items() if v}


# ---------- 整理正文里的链接（FxTwitter 和登录后导入都用） ----------
# 作者在 X 长文里手写的 Markdown 链接 [网址](网址)，X 不认、原样显示，网址还被自动识别成两个链接
_MD_LINK = re.compile(r"\[([^\[\]\n]{1,500})\]\((https?://[^\s()<>]{1,2000})\)")
_PARA_TAGS = {"p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "figcaption", "td", "th"}
_KEEP_TAGS = ["img", "video", "picture", "svg", "iframe", "br"]


def _is_para(el) -> bool:
    return isinstance(el, Tag) and (el.name in _PARA_TAGS or el.get("data-block") == "true")


def _bare(s: str) -> str:
    return re.sub(r"^https?://(?:www\.)?", "", s.strip(), flags=re.I).rstrip("/").lower()


def _tidy_text(nodes: list) -> list:
    """一段里的文字节点：[网址](网址) 只留前一个网址，[文字](网址) 去掉方括号。返回被删空的节点原来的父元素。"""
    text = "".join(str(t) for t in nodes)
    drop = set()
    for m in _MD_LINK.finditer(text):
        if _bare(m.group(1)) == _bare(m.group(2)):
            drop.add(m.start())
            drop.update(range(m.end(1), m.end()))
        else:
            drop.update((m.start(), m.end(1)))
    emptied, pos = [], 0
    for t in nodes if drop else []:
        old = str(t)
        new = "".join(ch for i, ch in enumerate(old, pos) if i not in drop)
        pos += len(old)
        if new == old:
            continue
        if new:
            t.replace_with(NavigableString(new))
        else:
            emptied.append(t.parent)
            t.extract()
    return emptied


def tidy_links(scope) -> None:
    """X 正文整理：手写的 Markdown 链接收成一个链接；长文里独占一行的链接外壳 div 拆掉，链接回到句子里。代码块不动。"""
    if not isinstance(scope, Tag):
        return
    groups: dict = {}
    for t in scope.find_all(string=True):
        if type(t) is not NavigableString or t.find_parent(["pre", "code", "script", "style", "textarea"]):
            continue
        box = next((p for p in t.parents if _is_para(p)), None)
        if box is not None:
            groups.setdefault(id(box), (box, []))[1].append(t)
    for box, nodes in groups.values():
        for el in _tidy_text(nodes) if "](" in "".join(nodes) else []:
            while el is not None and el is not box and not el.decomposed and el.name in ("a", "span", "div") \
                    and not el.get_text() and el.find(_KEEP_TAGS) is None:
                up = el.parent
                el.decompose()
                el = up
    for box in scope.select('[data-block="true"]'):
        for a in box.find_all("a"):
            wrap = a.parent
            if (isinstance(wrap, Tag) and wrap is not box and wrap.name == "div" and not wrap.has_attr("data-offset-key")
                    and [c for c in wrap.children if not (isinstance(c, NavigableString) and not c.strip())] == [a]):
                wrap.unwrap()


# ---------- 评论区从哪一段开始（阅读页“隐藏评论”用） ----------
_COMMENTS_AT = re.compile(r'class="[^"]*\byx-comments\b')
_FIRST_BLOCK = re.compile(r'data-easyread-(?:run|block)="(web-\d+)')


def backfill_comments(ws) -> None:
    """X 帖子在 meta.comments_from 记下评论区第一块的 id，没收评论记空串。只看一次快照，记下后不再看。"""
    paper = ws.load("paper") or {}
    meta = paper.get("meta") or {}
    if meta.get("source_type") != "web" or "comments_from" in meta or not is_x(meta.get("url") or meta.get("source") or ""):
        return
    try:
        raw = (ws.root / "source.html").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return
    found = ""
    at = _COMMENTS_AT.search(raw)
    first = _FIRST_BLOCK.search(raw, at.end()) if at else None
    if first and any(b.get("id") == first.group(1) for b in paper.get("blocks") or [] if isinstance(b, dict)):
        found = first.group(1)
    ws.update("paper", lambda cur: cur.setdefault("meta", {}).setdefault("comments_from", found))


# ---------- X 长文（Draft.js 格式） ----------
def _u16(text: str):
    """Draft.js 的位置按 UTF-16 数；换成 Python 字符串的下标。"""
    index = []
    for i, ch in enumerate(text):
        index.append(i)
        if ord(ch) > 0xFFFF:  # 码位超过 BMP 的字（多数 emoji）在 UTF-16 里占两个位置
            index.append(i)
    index.append(len(text))
    return lambda n: index[max(0, min(int(n), len(index) - 1))]


def _inline(block: dict) -> str:
    text = block.get("text") or ""
    at = _u16(text)
    n = len(text)
    styles = [set() for _ in range(n)]
    links = [None] * n
    for r in block.get("inlineStyleRanges") or []:
        s = r.get("style")
        if s in ("Bold", "Italic", "Strikethrough"):
            for i in range(at(r.get("offset", 0)), at(r.get("offset", 0) + r.get("length", 0))):
                styles[i].add(s)
    data = block.get("data") or {}
    for kind, href in (("urls", "{t}"), ("mentions", "https://x.com/{t}"), ("hashtags", "https://x.com/hashtag/{t}")):
        for sp in data.get(kind) or []:
            if not isinstance(sp, dict) or not sp.get("text"):
                continue
            target = href.format(t=sp["text"])
            if not target.startswith(("http://", "https://")):
                continue
            for i in range(at(sp.get("fromIndex", 0)), at(sp.get("toIndex", 0))):
                links[i] = target
    tags = {"Bold": "b", "Italic": "i", "Strikethrough": "s"}
    out, i = [], 0
    while i < n:
        j = i
        while j < n and styles[j] == styles[i] and links[j] == links[i]:
            j += 1
        piece = _e(text[i:j])
        for s in ("Strikethrough", "Italic", "Bold"):
            if s in styles[i]:
                piece = f"<{tags[s]}>{piece}</{tags[s]}>"
        if links[i]:
            piece = f'<a href="{_e(links[i])}">{piece}</a>'
        out.append(piece)
        i = j
    return "".join(out).replace("\n", "<br>")


def _entity(entity_map, key):
    if isinstance(entity_map, dict):
        v = entity_map.get(str(key))
        return v.get("value", v) if isinstance(v, dict) else None
    for e in entity_map or []:
        if isinstance(e, dict) and str(e.get("key")) == str(key):
            return e.get("value")
    return None


def _media_html(media_entities, media_id) -> str:
    m = next((x for x in media_entities or [] if isinstance(x, dict) and str(x.get("media_id")) == str(media_id)), None)
    info = (m or {}).get("media_info") or {}
    if info.get("original_img_url"):
        return f'<figure><img src="{_e(info["original_img_url"])}" alt=""></figure>'
    variants = info.get("variants") or (info.get("video_info") or {}).get("variants") or []
    mp4 = [v for v in variants if isinstance(v, dict) and v.get("url") and ".m3u8" not in v["url"]]
    if mp4:
        best = max(mp4, key=lambda v: v.get("bit_rate") or 0)
        return f'<figure><video controls preload="none" src="{_e(best["url"])}"></video></figure>'
    return ""


def _atomic(block, entity_map, media_entities) -> str:
    out = []
    for r in block.get("entityRanges") or []:
        ent = _entity(entity_map, r.get("key")) or {}
        kind, data = ent.get("type"), ent.get("data") or {}
        if kind == "MEDIA":
            out += [_media_html(media_entities, it.get("mediaId")) for it in data.get("mediaItems") or [] if isinstance(it, dict)]
        elif kind == "MARKDOWN":
            md = data.get("markdown") or ""
            if md.startswith("```"):
                lines = md.split("\n")
                code = "\n".join(lines[1:-1] if lines[-1].strip().startswith("```") else lines[1:])
                out.append(f"<pre>{_e(code)}</pre>")
            elif md.strip():
                out.append(_paragraphs(md))
        elif kind == "TWEET" and data.get("tweetId"):
            link = f"https://x.com/i/status/{_e(data['tweetId'])}"
            out.append(f'<p translate="no"><a href="{link}">{link}</a></p>')
        elif kind == "DIVIDER":
            out.append("<hr>")
    return "".join(out)


def _article(article: dict) -> str:
    content = article.get("content") or {}
    entity_map, media = content.get("entityMap") or [], article.get("media_entities") or []
    cover = ((article.get("cover_media") or {}).get("media_info") or {}).get("original_img_url")
    out = [f'<figure><img src="{_e(cover)}" alt=""></figure>'] if cover else []
    lists = {"unordered-list-item": "ul", "ordered-list-item": "ol"}
    open_list = None
    for b in content.get("blocks") or []:
        if not isinstance(b, dict):
            continue
        kind = b.get("type")
        if open_list and lists.get(kind) != open_list:
            out.append(f"</{open_list}>")
            open_list = None
        if kind in lists:
            if not open_list:
                open_list = lists[kind]
                out.append(f"<{open_list}>")
            out.append("<li>" + _inline(b) + "</li>")
        elif kind == "atomic":
            out.append(_atomic(b, entity_map, media))
        elif not (b.get("text") or "").strip():
            continue
        elif kind == "header-one":
            out.append("<h2>" + _inline(b) + "</h2>")
        elif kind in ("header-two", "header-three"):
            out.append("<h3>" + _inline(b) + "</h3>")
        elif kind == "blockquote":
            out.append("<blockquote><p>" + _inline(b) + "</p></blockquote>")
        elif kind == "code-block":
            out.append("<pre>" + _e(b.get("text")) + "</pre>")
        else:
            out.append("<p>" + _inline(b) + "</p>")
    if open_list:
        out.append(f"</{open_list}>")
    return "".join(out)
