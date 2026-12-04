"""研墨：候选清单（科研看板里“想读、还没导入”的论文）。

存在文献库的 .yanmo/candidates.json：{"items": [{key, title, authors, year, venue, doi, arxiv, url, pdf_url, is_oa, cited,
abstract, note, added}, …]}，新加的排在前面。只存在本机，不发给任何服务。
“已在文献库”按 DOI、arXiv 编号或标题对出来，不另存，导入以后自然就对上了。
"""
from __future__ import annotations

import re
import threading
from datetime import datetime, timezone
from pathlib import Path

from ..app.i18n import tr
from ..library.store import DataReadError, read_json, write_json_atomic

MAX = 2000
_FIELDS = {"key": 200, "openalex": 40, "title": 1000, "authors": 1000, "venue": 300, "doi": 300, "arxiv": 40, "url": 2000,
           "pdf_url": 2000, "abstract": 3000, "kind": 10}  # kind：web 是网页文章（阶段 5e，按链接加的）
_lock = threading.Lock()


def _file(lib_root) -> Path:
    return Path(lib_root) / ".yanmo" / "candidates.json"


def _load(lib_root) -> list[dict]:
    """读不出来就报错，不当成空清单（否则下次加一篇就把原来的覆盖了）。"""
    try:
        data = read_json(_file(lib_root), {}) or {}
    except (UnicodeError, ValueError) as e:
        raise DataReadError(_file(lib_root)) from e
    rows = data.get("items") if isinstance(data, dict) else None
    return [r for r in rows if isinstance(r, dict) and isinstance(r.get("key"), str) and r["key"]] if isinstance(rows, list) else []


def _save(lib_root, rows: list[dict]) -> None:
    path = _file(lib_root)
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json_atomic(path, {"items": rows})


def _clean(work) -> dict:
    if not isinstance(work, dict):
        raise ValueError(tr("参数不对"))
    row = {k: work[k].strip()[:n] for k, n in _FIELDS.items() if isinstance(work.get(k), str) and work[k].strip()}
    if not row.get("key") or not row.get("title"):
        raise ValueError(tr("参数不对"))
    year = work.get("year")
    if isinstance(year, int) or (isinstance(year, str) and year.isdigit()):
        row["year"] = int(year)
    row["is_oa"] = work.get("is_oa") is True
    cited = work.get("cited")
    if row.get("kind") != "web":  # 网页文章没有引用数
        row["cited"] = cited if isinstance(cited, int) and cited >= 0 else 0
    for k in ("url", "pdf_url"):
        if row.get(k) and not re.match(r"https?://", row[k], re.I):
            del row[k]
    return row


# ---------- 和文献库对一对 ----------
def _doi(v) -> str:
    return re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", str(v or "").strip(), flags=re.I).rstrip(".,;").lower()


def _arxiv(v) -> str:
    m = re.search(r"(\d{4}\.\d{4,5})", str(v or ""))
    return m.group(1) if m else ""


def _title(v) -> str:
    t = re.sub(r"[\W_]+", "", str(v or "").lower())
    return t if len(t) >= 12 else ""  # 太短的标题对不准，不按标题认


def _url(v) -> str:
    """网页链接对比用：不分 http/https、www、末尾斜杠和 #后面的部分。"""
    m = re.match(r"^https?://(?:www\.)?([^/?#]+)([^#]*)", str(v or "").strip(), re.I)
    return (m.group(1).lower() + m.group(2).rstrip("/")) if m else ""


def library_index(items) -> dict:
    """文献库列表 -> 四张对照表（DOI、arXiv 编号、标题、网页链接 -> 论文 id）。"""
    index = {"doi": {}, "arxiv": {}, "title": {}, "url": {}}
    for i in items or []:
        pid = i.get("id")
        for kind, value in (("doi", _doi(i.get("doi"))), ("arxiv", _arxiv(i.get("arxiv"))),
                            ("title", _title(i.get("title_en"))), ("title", _title(i.get("display_title"))),
                            ("url", _url(i.get("url")) if i.get("source_type") == "web" else "")):
            if value and pid:
                index[kind].setdefault(value, pid)
    return index


def in_library(work: dict, index: dict) -> str:
    """这篇在文献库里的 id，没有就是空字符串。"""
    for kind, value in (("doi", _doi(work.get("doi"))), ("arxiv", _arxiv(work.get("arxiv"))), ("title", _title(work.get("title"))),
                        ("url", _url(work.get("url")) if work.get("kind") == "web" else "")):
        if value and value in index.get(kind, {}):
            return index[kind][value]
    return ""


def mark(works: list[dict], lib_items, lib_root) -> list[dict]:
    """给搜索结果或候选清单的每一条标上 in_library（论文 id）和 candidate（在不在候选清单）。"""
    index = library_index(lib_items)
    try:
        keys = {r["key"] for r in _load(lib_root)}
    except DataReadError:  # 候选清单坏了也不耽误搜索
        keys = set()
    return [{**w, "in_library": in_library(w, index), "candidate": w.get("key") in keys} for w in works]


# ---------- 增删改 ----------
def listing(lib, lib_items=None) -> list[dict]:
    return mark(_load(lib.root), lib.list() if lib_items is None else lib_items, lib.root)


def change(lib, body) -> list[dict]:
    """{action: add, work} / {action: add-url, url} / {action: remove, key} / {action: note, key, note}。返回新的清单。"""
    if not isinstance(body, dict):
        raise ValueError(tr("参数不对"))
    action = body.get("action")
    if action == "add-url":  # 研墨：按链接加一篇网页文章（先读页面的标题等，不占着锁）
        body = {"action": "add", "work": web_work(body.get("url"))}
        action = "add"
    with _lock:
        rows = _load(lib.root)
        if action == "add":
            row = _clean(body.get("work"))
            old = next((r for r in rows if r["key"] == row["key"]), None)
            if old:
                old.update({k: v for k, v in row.items() if k not in ("note", "added")})
            else:
                if len(rows) >= MAX:
                    raise ValueError(tr("候选清单最多 {n} 篇，先移出一些", n=MAX))
                row["note"] = ""
                row["added"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
                rows.insert(0, row)
        elif action == "remove":
            rows = [r for r in rows if r["key"] != body.get("key")]
        elif action == "note":
            note = body.get("note")
            if not isinstance(note, str) or len(note) > 2000:
                raise ValueError(tr("备注最多 2000 个字"))
            row = next((r for r in rows if r["key"] == body.get("key")), None)
            if row is None:
                raise ValueError(tr("候选清单里没有这篇"))
            row["note"] = note.strip()
        else:
            raise ValueError(tr("参数不对"))
        _save(lib.root, rows)
    return listing(lib)


def web_work(raw) -> dict:
    """一个网页链接 -> 候选清单的一条（kind=web）。只读这一页的标题、站点、作者、简介。"""
    import hashlib
    from urllib.parse import urldefrag
    from .web_sources import page_info
    url = urldefrag(str(raw or "").strip().strip("<>"))[0]
    if not re.match(r"^https?://[^/\s]+", url, re.I) or len(url) > 2000:
        raise ValueError(tr("要一个以 http:// 或 https:// 开头的网页链接。"))
    info = page_info(url)
    return {"key": "url:" + hashlib.sha256(_url(url).encode()).hexdigest()[:20], "kind": "web", "url": url,
            **{k: v for k, v in info.items() if k in ("title", "authors", "venue", "abstract", "year") and v}}
