"""研墨：不经过“读链接”的网页导入（阶段 5c、5d）。

- 粘贴导入（paste）：在浏览器里复制文章正文，粘进研墨。剪贴板里有网页格式（HTML）就用它，图、链接、小标题都在；
  只有纯文字就按 Markdown 读。可以填原文链接和标题；填了链接，作者、日期之类照常从页面结构里认不出来，就留空。
- 登录后导入（page）：桌面版在研墨自己的窗口里登录、打开文章，点“导入这一页”，把渲染好的整页交过来，
  和链接导入一样找正文、冻快照。登录信息只在那个窗口里，研墨不读、也不存别的浏览器的 Cookie。
两条路最后都走 web_sources.freeze → Library.create_web，和链接导入的文章完全一样（阅读、翻译、笔记、导出）。
"""
from __future__ import annotations

import html
import re
from urllib.parse import urldefrag, urlparse

from bs4 import BeautifulSoup

from ..app.i18n import tr
from ..library.library import sha256_bytes
from . import web_sources, web_x, web_x_login

MAX_HTML = 8 * 1024 * 1024


def _url(raw) -> str:
    url = urldefrag(str(raw or "").strip().strip("<>"))[0]
    if not url:
        return ""
    if urlparse(url).scheme not in ("http", "https") or not urlparse(url).hostname:
        raise ValueError(tr("原文链接要以 http:// 或 https:// 开头。"))
    return url


def _text(body, key: str) -> str:
    v = body.get(key)
    if v is None:
        return ""
    if not isinstance(v, str):
        raise ValueError(tr("参数不对"))
    if len(v.encode("utf-8", "ignore")) > MAX_HTML:
        raise ValueError(tr("内容太大了（超过 8 MB）。"))
    return v


# ---------- Markdown → HTML（够用就好：标题、段落、列表、引用、代码、图片、链接、粗斜体） ----------
_IMG = re.compile(r"!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
_A = re.compile(r"\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")


def _inline(text: str) -> str:
    keep = []

    def stash(piece: str) -> str:  # 代码、图片、链接先换成占位符，粗斜体不会改到网址里的 _ 和 *
        keep.append(piece)
        return "\x00" + str(len(keep) - 1) + "\x00"
    e = html.escape
    text = re.sub(r"`([^`]+)`", lambda m: stash("<code>" + e(m.group(1)) + "</code>"), text.replace("\x00", ""))
    text = _IMG.sub(lambda m: stash(f'<img src="{e(m.group(2))}" alt="{e(m.group(1))}">'), text)
    text = _A.sub(lambda m: stash(f'<a href="{e(m.group(2))}">{e(m.group(1))}</a>'), text)
    text = re.sub(r"https?://[^\s<>()\[\]]+[^\s<>()\[\].,;:!?）】」’”]",
                  lambda m: stash(f'<a href="{e(m.group(0))}">{e(m.group(0))}</a>'), text)
    out = e(text, quote=False)
    out = re.sub(r"\*\*(.+?)\*\*|__(.+?)__", lambda m: "<b>" + (m.group(1) or m.group(2)) + "</b>", out)
    out = re.sub(r"(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])|(?<![_\w])_(?!\s)(.+?)(?<!\s)_(?![_\w])",
                 lambda m: "<i>" + (m.group(1) or m.group(2)) + "</i>", out)
    return re.sub("\x00(\\d+)\x00", lambda m: keep[int(m.group(1))], out)


def markdown_html(md: str) -> str:
    lines = (md or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out, para, i = [], [], 0

    def flush():
        if para:
            out.append("<p>" + "<br>".join(_inline(l) for l in para) + "</p>")
            para.clear()
    while i < len(lines):
        line = lines[i]
        s = line.strip()
        fence = re.match(r"^(```|~~~)", s)
        if fence:
            flush()
            code = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith(fence.group(1)):
                code.append(lines[i])
                i += 1
            out.append("<pre><code>" + html.escape("\n".join(code)) + "</code></pre>")
            i += 1
            continue
        if not s:
            flush()
        elif re.match(r"^#{1,6}\s", s):
            flush()
            level = min(len(s) - len(s.lstrip("#")), 6)
            out.append(f"<h{level}>" + _inline(s[level:].strip().rstrip("#").strip()) + f"</h{level}>")
        elif re.fullmatch(r"(-\s*){3,}|(\*\s*){3,}|(_\s*){3,}", s):
            flush()
            out.append("<hr>")
        elif s.startswith(">"):
            flush()
            quote = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                quote.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            out.append("<blockquote>" + markdown_html("\n".join(quote)) + "</blockquote>")
            continue
        elif re.match(r"^([-*+]|\d{1,3}[.)])\s+", s):
            flush()
            ordered = bool(re.match(r"^\d", s))
            items = []
            while i < len(lines) and re.match(r"^\s*([-*+]|\d{1,3}[.)])\s+", lines[i]):
                items.append("<li>" + _inline(re.sub(r"^\s*([-*+]|\d{1,3}[.)])\s+", "", lines[i])) + "</li>")
                i += 1
            tag = "ol" if ordered else "ul"
            out.append(f"<{tag}>" + "".join(items) + f"</{tag}>")
            continue
        else:
            para.append(s)
        i += 1
    flush()
    return "".join(out)


# ---------- 导入 ----------
def _title_from(soup) -> str:
    for el in soup.find_all(["h1", "h2", "h3", "p", "li"]):
        t = re.sub(r"\s+", " ", el.get_text(" ")).strip()
        if t:
            return t if len(t) <= 80 else t[:78].rstrip() + "…"
    return ""


def _document(fragment: str, title: str, url: str):
    """粘贴的一段网页（或 Markdown 转出来的）包成完整网页；整段就是正文，不再找容器。"""
    frag = BeautifulSoup(fragment, "html.parser")
    for el in frag.find_all(["html", "head", "body"]):
        el.unwrap()
    for el in frag.find_all(["meta", "title", "link"]):
        el.decompose()
    title = title or _title_from(frag) or (urlparse(url).hostname if url else "") or tr("粘贴的文章")
    page = BeautifulSoup(
        '<!doctype html><html><head><meta charset="utf-8"><title></title><style>'
        "body{max-width:38em;margin:2.2em auto;padding:0 1.2em;font:17px/1.75 -apple-system,BlinkMacSystemFont,"
        '"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1d1d1f}img{max-width:100%;height:auto}'
        "pre{background:#f5f5f7;padding:.8em 1em;overflow:auto;border-radius:8px}"
        "blockquote{margin:1em 0;padding:.2em 1em;border-left:3px solid #d2d2d7;color:#3a3a3c}"
        '</style></head><body><article data-yanmo-main=""></article></body></html>', "html.parser")
    page.title.string = title
    og = page.new_tag("meta", attrs={"property": "og:title", "content": title})
    page.head.append(og)
    page.article.append(frag)
    return page, title


def _digest(kind: str, url: str, content: str) -> str:
    # 填了原文链接：和“从链接导入”算同一篇（以后再从链接导入不会重复）；没填：按内容算
    return sha256_bytes(("web:" + url).encode() if url else (kind + ":" + content).encode())


def paste(lib, body) -> tuple:
    if not isinstance(body, dict):
        raise ValueError(tr("参数不对"))
    url, title = _url(body.get("url")), _text(body, "title").strip()[:300]
    rich, text = _text(body, "html"), _text(body, "text")
    if not re.sub(r"\s+", "", BeautifulSoup(rich, "html.parser").get_text() if rich else text):
        raise ValueError(tr("没有粘贴到内容。"))
    digest = _digest("paste", url, rich or text)
    existing = lib.ws(digest[:12])
    if existing:
        return existing, False
    page, title = _document(rich or markdown_html(text), title, url)
    html_text, meta, blocks = web_sources.freeze(page, url, {"title_en": title, "web_via": "paste"})
    return lib.create_web(digest, html_text, _clean(meta, url), blocks)


def page(lib, body) -> tuple:
    """登录后导入：桌面版窗口里渲染好的整页（document.documentElement.outerHTML）和它的地址。"""
    if not isinstance(body, dict):
        raise ValueError(tr("参数不对"))
    url = _url(body.get("url"))
    if not url:
        raise ValueError(tr("缺少网页地址。"))
    raw = _text(body, "html")
    if not raw.strip():
        raise ValueError(tr("没有拿到网页内容。"))
    digest = _digest("page", url, raw)
    existing = lib.ws(digest[:12])
    if existing and (existing.load("paper") or {}).get("meta", {}).get("source_type") == "web":
        return existing, False
    soup = BeautifulSoup(raw, "html.parser")
    extra = {"web_via": "login"}
    if web_x.is_x(url) and web_x.status_id(url):
        extra = web_x_login.prepare(soup, url, body.get("x_replies"))
    html_text, meta, blocks = web_sources.freeze(soup, url, extra)
    return lib.create_web(digest, html_text, _clean(meta, url), blocks)


def _clean(meta: dict, url: str) -> dict:
    if not url:  # 没填链接：别留“None”当来源
        meta.update(url="", source="")
        meta["venue"] = meta.get("venue") or ""
    return meta
