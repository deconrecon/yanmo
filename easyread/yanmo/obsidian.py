"""研墨：导出到 Obsidian（阶段 4e）。

把论文笔记（整篇的论文笔记 + 按原文顺序的划线、笔记、问题、页边 AI 回答）、深度剖析、AI 导图、跨论文比较
写成 Obsidian Vault 里的 Markdown 笔记，互相用 [[链接]] 连起来；每篇论文的“论文笔记”是它的总页。

- 设置（Vault 位置、各类放哪个文件夹、文件名规则、新建笔记时加的属性）存在应用配置旁边的 yanmo-obsidian.json，
  只在这台电脑上，不进文献库、不进 /api/config。
- 研墨写的内容放在一对标记（START、END）之间。再导出时只换这一段：标记外面你写的字、你改过的属性都不动；
  笔记被你挪到别的文件夹、改了名，按属性里的 yanmo_id 找到它，原地更新。标记被删掉的笔记不改，报给你。
- 不移动、不删除 Vault 里的任何文件；新建时目标位置已有别的文件，就在文件名后面加 (2)、(3)。
- 记哪个 yanmo_id 写在哪（index），下次先按它找；找不到再扫一遍 Vault 里的 .md（只读开头）。
- 文件头的属性只在新建时写；论文改了标题等，属性不跟着改（可能被你改过），正文里的标题会跟着变。
"""
from __future__ import annotations

import os
import re
import threading
import time
from pathlib import Path

from ..app import config
from ..app.i18n import tr
from ..library.store import DataReadError, now_iso, read_json, write_json_atomic

START = "<!-- yanmo:start 研墨写的部分，重新导出时会替换；写在这对标记外面的不会动 -->"  # i18n-ok 写进笔记的标记，不翻
END = "<!-- yanmo:end -->"
_START_RE = re.compile(r"<!-- yanmo:start\b[^>]*-->")
KINDS = ("notes", "deep", "map", "compare")
PAPER_KINDS = ("notes", "deep", "map")
TYPES = {"notes": "paper", "deep": "deep-analysis", "map": "mind-map", "compare": "comparison"}
PLACEHOLDERS = ("title", "title_en", "short", "year", "author", "id")
MAX_PAPERS = 200
MAX_PROPS = 30
SCAN_LIMIT = 30000  # 扫 Vault 时最多看多少个 .md
RESERVED = {"yanmo_id", "yanmo_type"}
_KEY = re.compile(r"[A-Za-z_一-鿿][\w\-一-鿿]*")
_ID_LINE = re.compile(r'(?m)^yanmo_id:\s*"?([^"\r\n]+?)"?\s*$')

_lock = threading.Lock()


# ---------- 设置 ----------
def _file() -> Path:
    return config.CONFIG_PATH.with_name("yanmo-obsidian.json")


def _defaults() -> dict:
    base = tr("研墨")
    return {"notes": base + "/" + tr("论文笔记"), "deep": base + "/" + tr("深度剖析"), "map": base + "/" + tr("AI 导图"),
            "compare": base + "/" + tr("跨论文比较")}


def _raw() -> dict:
    try:
        data = read_json(_file(), {}) or {}
    except (UnicodeError, ValueError):
        raise DataReadError(_file()) from None
    return data if isinstance(data, dict) else {}


def settings() -> dict:
    data = _raw()
    folders = {**_defaults(), **{k: v for k, v in (data.get("folders") or {}).items() if k in KINDS and isinstance(v, str)}}
    return {"vault": str(data.get("vault") or ""), "folders": folders, "filename": str(data.get("filename") or "{title}"),
            "properties": str(data.get("properties") or "")}


def vault_problem(path: str, lib_root=None) -> str:
    """Vault 位置有什么问题，没有就空字符串。"""
    if not path:
        return tr("还没有填 Vault 的位置")
    p = Path(path).expanduser()
    if not p.is_absolute():
        return tr("要填完整路径，比如 /Users/你/Documents/我的 Vault")
    if not p.is_dir():
        return tr("找不到这个文件夹：{path}", path=str(p))
    if lib_root is not None:
        real, lib = os.path.realpath(p), os.path.realpath(lib_root)
        if real == lib or real.startswith(lib + os.sep):
            return tr("Vault 不能放在研墨的文献库里面")
    return ""


def check(vault: str, lib=None) -> dict:
    """一个 Vault 位置能不能用：{ready, problem, obsidian_dir}（没有 .obsidian 文件夹多半不是 Vault，只提醒）。"""
    vault = str(vault or "").strip()
    bad = vault_problem(vault, lib.root if lib else None) if vault else ""
    has_dir = bool(vault) and not bad and (Path(vault).expanduser() / ".obsidian").is_dir()
    return {"ready": bool(vault) and not bad, "problem": bad, "obsidian_dir": has_dir}


def public(lib=None) -> dict:
    """给设置页：设置 + Vault 状态。"""
    s = settings()
    return {**s, **check(s["vault"], lib), "defaults": _defaults(), "placeholders": list(PLACEHOLDERS)}


def _folder(value, kind: str) -> str:
    raw = str(value or "").strip().replace("\\", "/")
    if not raw:
        return ""
    parts = [p.strip() for p in raw.split("/") if p.strip()]
    if len(parts) > 6 or any(p in (".", "..") or p.startswith(".") for p in parts) or raw.startswith("/") or re.match(r"^[A-Za-z]:", raw):
        raise ValueError(tr("文件夹要写 Vault 里面的相对位置，比如“研墨/论文笔记”，不能用 .. 或以点开头的名字"))
    return "/".join(_safe_name(p, kind) for p in parts)


def parse_properties(text: str) -> list[tuple[str, str]]:
    """“键: 值”一行一个；空行、# 开头的跳过。值照原样写进属性（YAML）。"""
    out, seen = [], set()
    for n, line in enumerate(str(text or "").splitlines(), 1):
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        key, sep, value = s.partition(":")
        key, value = key.strip(), value.strip()
        if not sep or not _KEY.fullmatch(key):
            raise ValueError(tr("第 {n} 行要写成“名称: 值”，比如 reviewed: false", n=n))
        if key in RESERVED:
            raise ValueError(tr("第 {n} 行：{key} 是研墨自己用的，换个名字", n=n, key=key))
        if key in seen:
            raise ValueError(tr("第 {n} 行：{key} 重复了", n=n, key=key))
        if len(value) > 300:
            raise ValueError(tr("第 {n} 行太长了", n=n))
        seen.add(key)
        out.append((key, value))
    if len(out) > MAX_PROPS:
        raise ValueError(tr("属性最多 {n} 个", n=MAX_PROPS))
    return out


def _trim_blank_lines(text: str) -> str:
    """去掉开头和结尾的空行（空行在 parse_properties 里本来就被忽略）。"""
    lines = str(text or "").splitlines()
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines)


def save(lib, body) -> dict:
    """{vault, folders: {notes, deep, map, compare}, filename, properties}。"""
    if not isinstance(body, dict):
        raise ValueError(tr("参数不对"))
    vault = str(body.get("vault") or "").strip()
    if vault:
        vault = str(Path(vault).expanduser())
        bad = vault_problem(vault, lib.root)
        if bad:
            raise ValueError(bad)
    given = body.get("folders") if isinstance(body.get("folders"), dict) else {}
    folders = {k: _folder(given.get(k), k) or _defaults()[k] for k in KINDS}
    filename = " ".join(str(body.get("filename") or "").split())[:120] or "{title}"
    unknown = [m for m in re.findall(r"\{(\w+)\}", filename) if m not in PLACEHOLDERS]
    if unknown:
        raise ValueError(tr("文件名规则里不认识 {{{name}}}，能用的有 {list}", name=unknown[0], list=" ".join("{" + p + "}" for p in PLACEHOLDERS)))
    props = str(body.get("properties") or "")
    parse_properties(props)
    with _lock:
        data = _raw()
        data.update(vault=vault, folders=folders, filename=filename, properties=_trim_blank_lines(props))
        _file().parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(_file(), data)
    return public(lib)


# ---------- 名字和链接 ----------
_BAD = re.compile(r'[\\/:*?"<>|#^\[\]\x00-\x1f]')


def _safe_name(value: str, fallback: str) -> str:
    """文件名、文件夹名：去掉 Obsidian 和系统不认的字符，最长 100 个字。"""
    name = _BAD.sub(" ", str(value or ""))
    name = re.sub(r"\s+", " ", name).strip(" .")
    if len(name) > 100:
        name = name[:100].rsplit(" ", 1)[0].strip(" .") or name[:100]
    return name or fallback


def _link(rel: str, label: str = "") -> str:
    target = rel[:-3] if rel.endswith(".md") else rel
    label = re.sub(r"[\[\]|\r\n]", " ", label).strip()
    return f"[[{target}|{label}]]" if label else f"[[{target}]]"


def _open_link(pid: str, block: str = "") -> str:
    return f"yanmo://open?id={pid}" + (f"&block={block}" if block and re.fullmatch(r"[A-Za-z0-9_\-]{1,64}", block) else "")


def _q(value) -> str:
    """YAML 双引号字符串（JSON 的写法 YAML 也认）。"""
    import json
    return json.dumps(str(value), ensure_ascii=False)


def _frontmatter(fields: list[tuple[str, object]], props: list[tuple[str, str]]) -> str:
    keys = {k for k, _ in props}
    lines = ["---"]
    for key, value in fields:
        if key in keys or value in (None, "", []):
            continue
        if isinstance(value, list):
            lines.append(f"{key}:")
            lines.extend("  - " + _q(v) for v in value)
        elif isinstance(value, bool) or isinstance(value, int):
            lines.append(f"{key}: {str(value).lower() if isinstance(value, bool) else value}")
        else:
            lines.append(f"{key}: {_q(value)}")
    lines.extend(f"{k}: {v}" for k, v in props)
    lines.append("---")
    return "\n".join(lines) + "\n"


# ---------- 论文信息 ----------
def paper_info(ws, item: dict | None = None) -> dict:
    paper = ws.load("paper") or {}
    item = item if item is not None else (ws.load("item") or {})
    meta = {**(paper.get("meta") or {}), **{k: v for k, v in (item.get("meta_override") or {}).items() if v}}
    title = str(meta.get("title_zh") or meta.get("display_title") or meta.get("title_en") or ws.id)
    authors = str(meta.get("authors") or "")
    first = re.split(r"\s*[,;，、]\s*|\s+and\s+", authors)[0].strip() if authors else ""
    year = str(meta.get("year") or str(meta.get("date") or "")[:4] or "")
    arxiv = str(meta.get("arxiv") or "").replace("arXiv:", "").strip()
    return {"id": ws.id, "title": " ".join(title.split()), "title_en": " ".join(str(meta.get("title_en") or "").split()),
            "short": str(meta.get("short_zh") or title), "year": year if year.isdigit() else "", "authors": authors,
            "author": first.split()[-1] if first and re.match(r"[A-Za-z]", first) else first, "venue": str(meta.get("venue") or ""),
            "doi": str(meta.get("doi") or ""), "arxiv": arxiv, "url": str(meta.get("url") or ""), "paper": paper}


def filename(template: str, info: dict) -> str:
    name = re.sub(r"\{(\w+)\}", lambda m: str(info.get(m[1]) or "") if m[1] in PLACEHOLDERS else m[0], template or "{title}")
    return _safe_name(name, _safe_name(info.get("title") or info.get("id") or "", "paper"))


# ---------- 笔记内容 ----------
def _plain(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"\*\*|__|`", "", str(text or ""))).strip()


_ATX_HEAD = re.compile(r"^([ ]{0,3})(#{1,6})([ \t]+.*)$")
_FENCE_OPEN = re.compile(r"^[ ]{0,3}(`{3,}|~{3,})(.*)$")


def demote_headings(text: str, min_level: int = 3) -> str:
    """把嵌入在某级标题下的 Markdown 标题整体降级，使最浅的标题至少到 min_level（最多 6 级）；围栏代码块里的 # 不动。"""
    if not text:
        return ""
    lines = text.splitlines(keepends=True)
    headings: list[tuple[int, re.Match[str]]] = []
    fence: tuple[str, int] | None = None
    for i, line in enumerate(lines):
        raw = line.rstrip("\r\n")
        if fence is not None:
            ch, width = fence
            if re.match(rf"^[ ]{{0,3}}{re.escape(ch)}{{{width},}}[ \t]*$", raw):
                fence = None
            continue
        fm = _FENCE_OPEN.match(raw)
        if fm and not (fm[1][0] == "`" and "`" in fm[2]):
            fence = (fm[1][0], len(fm[1]))
            continue
        hm = _ATX_HEAD.match(raw)
        if hm:
            headings.append((i, hm))
    if not headings:
        return text
    shift = min_level - min(len(m[2]) for _, m in headings)
    if shift <= 0:
        return text
    for i, hm in headings:
        eol = lines[i][len(lines[i].rstrip("\r\n")):]
        lines[i] = f"{hm[1]}{'#' * min(6, len(hm[2]) + shift)}{hm[3]}{eol}"
    return "".join(lines)


def _inline_body(text) -> str:
    """列表行内接在冒号后面的用户批注：第一行不是标题，第二行起若写了标题则降到 #### 及以下。"""
    raw = str(text or "").strip()
    if "\n" not in raw:
        return raw
    first, rest = raw.split("\n", 1)
    return first + "\n" + demote_headings(rest, 4)


def _indent(text: str) -> str:
    return str(text or "").strip().replace("\n", "\n  ")


def _sections(paper: dict, edits: dict) -> tuple[dict, dict]:
    """块 id → 顺序、块 id → 所在章节的标题。"""
    order, section, cur = {}, {}, ""
    for n, b in enumerate(paper.get("blocks") or []):
        bid = str(b.get("id") or "")
        if b.get("type") in ("heading", "references"):
            text = (edits.get(bid) or {}).get("zh") or b.get("zh") or b.get("en") or ""
            cur = " ".join(x for x in (str(b.get("num") or "").strip(), _plain(text)) if x)
        order[bid], section[bid] = n, cur
    return order, section


def _media_lines(note: dict, blocks: dict, pid: str) -> list[str]:
    out = []
    for ref in note.get("media_refs") or []:
        if not isinstance(ref, dict) or not ref.get("id"):
            continue
        b = blocks.get(ref["id"]) or {}
        label = ref.get("title") or _plain(b.get("caption_zh") or b.get("caption_en") or "")[:60] or tr("图表")
        page = b.get("page") or ref.get("page") or "?"
        out.append("  - " + tr("相关图表") + tr("：") + f"[{_plain(label)} · " + tr("第 {page} 页", page=page) + f"]({_open_link(pid, ref['id'])})")
    return out


def annotations(info: dict, reader: dict, disc: dict) -> list[str]:
    """按原文顺序的批注（同阅读页“导出笔记”的样子）：章节标题，然后一条条。"""
    paper, pid = info["paper"], info["id"]
    order, section = _sections(paper, reader.get("edits") or {})
    blocks = {str(b.get("id")): b for b in paper.get("blocks") or []}
    notes = {k: n for k, n in (reader.get("notes") or {}).items() if isinstance(n, dict) and not n.get("deleted")}
    items = []
    base = lambda a: str(a or "").split("#")[0]  # noqa: E731 题注、列表项的键带 #
    for n in notes.values():
        items.append(("mine", base(n.get("anchor") or n.get("key")), str(n.get("created") or ""), n))
    for e in disc.get("entries") or []:
        if isinstance(e, dict):
            anchor = e.get("anchor") or (notes.get(e.get("reply_to")) or {}).get("anchor")
            items.append(("agent", base(anchor), str(e.get("at") or ""), e))
    items.sort(key=lambda it: (order.get(it[1], -1) if it[1] else -1, it[2]))
    out, last = [], None
    for src, anchor, _, d in items:
        sec = section.get(anchor, "") if anchor else ""
        sec = sec or tr("论文开头")
        if sec != last:
            out.extend(["", "### " + sec, ""])
            last = sec
        quote = _plain(d.get("quote"))
        go = f" [↗]({_open_link(pid, anchor)})" if anchor else ""
        if src == "mine":
            kind = d.get("kind")
            if kind == "highlight":
                line = "- " + (f"=={quote}==" if quote and "==" not in quote else tr("「{q}」", q=quote))
                line += (tr("（原文）") if d.get("side") == "en" else "") + (tr("：") + _indent(_inline_body(d.get("body"))) if d.get("body") else "")
            else:
                label = tr("我的问题") if kind == "question" else tr("我的笔记")
                line = f"- **{label}**" + (tr("「{q}」", q=quote) if quote else "") + (tr("（原文）") if quote and d.get("side") == "en" else "") + \
                    (tr("：") + _indent(_inline_body(d.get("body"))) if d.get("body") else "")
            out.append(line + go)
            out.extend(_media_lines(d, blocks, pid))
        else:
            head = "**AI" + (" " + tr("回答") if d.get("kind") == "reply" else "") + (tr("：") + _plain(d.get("title")) if d.get("title") else "") + "**"
            out.append("- " + head + (tr("「{q}」", q=quote) if quote else "") + (tr("（问：{q}）", q=_plain(d.get("q"))) if d.get("q") else "") + go)
            if d.get("body"):
                out.extend(["", "  " + _indent(demote_headings(str(d.get("body")).strip(), 4))])
    return out


def _paper_head(info: dict, title_prefix: str = "") -> list[str]:
    links = []
    if info["arxiv"]:
        links.append(f"[arXiv](https://arxiv.org/abs/{info['arxiv']})")
    if info["doi"]:
        links.append(f"[DOI](https://doi.org/{info['doi']})")
    elif info["url"].startswith(("http://", "https://")) and not (info["arxiv"] and "arxiv.org/" in info["url"]):  # arXiv 那条已经有了
        links.append(f"[{tr('原文链接')}]({info['url']})")
    lines = ["# " + title_prefix + info["title"], ""]
    if info["title_en"] and info["title_en"] != info["title"]:
        lines += [f"*{info['title_en']}*", ""]
    meta = " · ".join(x for x in (info["authors"], info["year"], info["venue"], *links) if x)
    if meta:
        lines += [meta, ""]
    return lines


def notes_body(info: dict, reader: dict, disc: dict, related: list[str]) -> str:
    lines = _paper_head(info)
    lines += [f"[{tr('在研墨中打开')}]({_open_link(info['id'])})" + ("　" + " · ".join(related) if related else ""), ""]
    note = demote_headings(str((reader.get("paper_note") or {}).get("body") or "").strip(), 3)
    marks = annotations(info, reader, disc)
    if note:
        lines += ["## " + tr("论文笔记"), "", note, ""]
    if marks:
        lines += ["## " + tr("批注"), *marks]
    if not note and not marks:
        lines += ["*" + tr("还没有论文笔记和批注。") + "*"]
    return "\n".join(lines).strip()


def analysis_body(info: dict, kind: str, result: dict, notes_rel: str) -> str:
    name = tr("深度剖析") if kind == "deep" else tr("AI 导图")
    bits = [str(result.get("model") or ""), str(result.get("created") or "")[:10]]
    if kind == "deep" and result.get("focus"):
        bits.append(tr("关注点：{focus}", focus=result["focus"]))
    paper = _link(notes_rel, info["title"]) if notes_rel else info["title"]
    lines = ["# " + name + tr("：") + info["title"], "", " · ".join(b for b in bits if b), "",
             tr("论文：") + paper + f" · [{tr('在研墨中打开')}]({_open_link(info['id'])})", "", str(result.get("markdown") or "").strip()]
    return "\n".join(lines).strip()


def compare_body(row: dict, paper_links: dict) -> str:
    bits = [tr("维度：{dims}", dims="、".join(row.get("dims") or [])), str(row.get("model") or ""), str(row.get("created") or "")[:10]]
    lines = ["# " + str(row.get("title") or ""), ""]
    if row.get("focus"):
        lines += [tr("焦点：{focus}", focus=row["focus"]), ""]
    lines += [" · ".join(b for b in bits if b), ""]
    for n, p in enumerate(row.get("papers") or [], 1):
        rel = paper_links.get(p.get("id"))
        lines.append(f"- **P{n}** " + (_link(rel, p.get("title") or "") if rel else str(p.get("title") or "")) + (f" ({p['year']})" if p.get("year") else ""))
    lines += ["", str(row.get("markdown") or "").strip()]
    return "\n".join(lines).strip()


# ---------- 找文件、写文件 ----------
def _read_head(path: Path) -> str:
    try:
        with open(path, "r", encoding="utf-8-sig", errors="replace") as f:
            return f.read(4096)
    except OSError:
        return ""


def _id_of(path: Path) -> str:
    head = _read_head(path)
    if not head.startswith("---"):
        return ""
    end = head.find("\n---", 3)
    m = _ID_LINE.search(head[:end if end > 0 else len(head)])
    return m[1].strip() if m else ""


def _inside(root: Path, rel: str) -> Path | None:
    if not rel or rel.startswith("/") or ".." in Path(rel).parts:
        return None
    p = root / rel
    try:
        if os.path.commonpath([os.path.realpath(root), os.path.realpath(p)]) != os.path.realpath(root):
            return None
    except ValueError:
        return None
    return p


def _scan(root: Path) -> dict:
    """Vault 里所有带 yanmo_id 的笔记：{yanmo_id: 相对路径}。跳过以点开头的文件夹（.obsidian、.trash）。"""
    found, seen = {}, 0
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for name in files:
            if not name.endswith(".md"):
                continue
            seen += 1
            if seen > SCAN_LIMIT:
                return found
            path = Path(folder) / name
            ident = _id_of(path)
            if ident and ident not in found:
                found[ident] = path.relative_to(root).as_posix()
    return found


class _Finder:
    """按 index 找，对不上再扫一遍 Vault（一次导出最多扫一次）。"""
    def __init__(self, root: Path, index: dict):
        self.root, self.index, self.scanned = root, dict(index), None

    def find(self, ident: str) -> str:
        rel = self.index.get(ident)
        p = _inside(self.root, rel) if rel else None
        if p and p.is_file():
            own = _id_of(p)
            # 属性里的 yanmo_id 被删了，但上次就写在这里、研墨那段还在：仍算这篇
            if own == ident or (not own and _START_RE.search(p.read_text(encoding="utf-8-sig", errors="replace"))):
                return rel
        if self.scanned is None:
            self.scanned = _scan(self.root)
        return self.scanned.get(ident, "")


def _merge(current: str, body: str) -> str | None:
    """把已有笔记里研墨那一段换成新的；找不到标记返回 None。"""
    m = _START_RE.search(current)
    end = current.find(END, m.end()) if m else -1
    if not m or end < 0:
        return None
    return current[:m.start()] + START + "\n" + body + "\n" + current[end:]


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{time.monotonic_ns()}.tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)


# ---------- 导出 ----------
def _map_in_note(ws, outline: str) -> bool:
    """AI 导图的大纲是不是已经原样放进了论文笔记（阅读页“放进论文笔记”）：大纲的每一行按顺序、连续出现在笔记里（行首尾空白、空行不计）。
    笔记里改过大纲就当两份，照常导出。"""
    lines = lambda text: [ln.strip() for ln in str(text or "").splitlines() if ln.strip()]  # noqa: E731
    try:
        note = lines(((ws.load("reader") or {}).get("paper_note") or {}).get("body"))
    except (DataReadError, OSError):
        return False
    want = lines(outline)
    return bool(want) and any(note[i:i + len(want)] == want for i in range(len(note) - len(want) + 1))


def _docs(lib, body: dict, s: dict) -> tuple[list[dict], list[dict]]:
    """要导出的笔记（还没定路径）和跳过的。"""
    from . import analysis, compare
    ids = body.get("papers") or []
    cids = body.get("comparisons") or []
    kinds = body.get("kinds") or list(PAPER_KINDS)
    if not isinstance(ids, list) or not isinstance(cids, list) or not isinstance(kinds, list) or \
            not all(isinstance(x, str) for x in ids + cids) or any(k not in PAPER_KINDS for k in kinds):
        raise ValueError(tr("参数不对"))
    if not ids and not cids:
        raise ValueError(tr("没有选要导出的论文或比较"))
    if len(ids) > MAX_PAPERS:
        raise ValueError(tr("一次最多导出 {n} 篇", n=MAX_PAPERS))
    folders, docs, skipped = s["folders"], [], []
    for pid in dict.fromkeys(ids):
        ws = lib.ws(pid)
        if ws is None:
            skipped.append({"title": pid, "reason": tr("文献库里没有这篇了")})
            continue
        try:
            info = paper_info(ws)
            data = analysis._load(ws)
        except (DataReadError, OSError) as e:
            skipped.append({"title": pid, "reason": tr("读不出这篇的数据：{msg}", msg=str(e)[:200])})
            continue
        name = filename(s["filename"], info)
        common = [("title", info["title"]), ("title_en", info["title_en"] if info["title_en"] != info["title"] else ""),
                  ("authors", info["authors"]), ("year", int(info["year"]) if info["year"] else ""), ("venue", info["venue"]),
                  ("doi", info["doi"]), ("arxiv", info["arxiv"]), ("yanmo", _open_link(pid))]
        for kind in PAPER_KINDS:
            if kind not in kinds and kind != "notes":  # 论文笔记是这篇的总页，总会导出
                continue
            result = data.get(kind) if kind != "notes" else None
            if kind != "notes" and not (isinstance(result, dict) and str(result.get("markdown") or "").strip()):
                continue
            if kind == "map" and _map_in_note(ws, result["markdown"]):  # 放进论文笔记的导图已经跟着论文笔记导出，不再单独一份
                skipped.append({"title": info["title"] + " · " + tr("AI 导图"), "reason": tr("已经放进论文笔记，跟着论文笔记导出")})
                continue
            same = kind != "notes" and folders[kind] == folders["notes"]
            fname = name + (" · " + (tr("深度剖析") if kind == "deep" else tr("AI 导图")) if same else "")
            docs.append({"id": f"paper/{pid}/{kind}", "kind": kind, "pid": pid, "title": info["title"], "folder": folders[kind],
                         "name": fname, "info": info, "ws": ws, "result": result,
                         "fields": [("yanmo_id", f"paper/{pid}/{kind}"), ("yanmo_type", TYPES[kind])] + common +
                                   ([("model", (result or {}).get("model") or ""), ("created", str((result or {}).get("created") or "")[:10])] if result else [])})
    for cid in dict.fromkeys(cids):
        try:
            row = compare.get(lib, cid)
        except (ValueError, DataReadError):
            skipped.append({"title": cid, "reason": tr("这份比较已经删掉了")})
            continue
        if row.get("state") != "done" or not row.get("markdown"):
            skipped.append({"title": row.get("title") or cid, "reason": tr("这份比较还没做好")})
            continue
        docs.append({"id": f"compare/{cid}", "kind": "compare", "title": row.get("title") or cid, "folder": folders["compare"],
                     "name": _safe_name(row.get("title") or "", "comparison"), "row": row,
                     "fields": [("yanmo_id", f"compare/{cid}"), ("yanmo_type", TYPES["compare"]), ("title", row.get("title") or ""),
                                ("focus", row.get("focus") or ""), ("dimensions", list(row.get("dims") or [])),
                                ("model", row.get("model") or ""), ("created", str(row.get("created") or "")[:10])]})
    return docs, skipped


def export(lib, body) -> dict:
    """{papers: [论文 id], kinds?: [deep, map]（默认都要；论文笔记总会导出）, comparisons: [比较 id], dry?: 只看会怎样}。
    返回 {vault, items: [{id, kind, title, path, action: create|update|same|conflict}], skipped: [{title, reason}]}。"""
    if not isinstance(body, dict):
        raise ValueError(tr("参数不对"))
    s = settings()
    bad = vault_problem(s["vault"], lib.root)
    if bad:
        raise ValueError(tr("先在 设置 → Obsidian 里填好 Vault 的位置（{msg}）", msg=bad))
    props = parse_properties(s["properties"])
    root = Path(s["vault"]).expanduser()
    with _lock:
        data = _raw()
        index = (data.get("index") or {}).get(os.path.realpath(root)) or {}
        docs, skipped = _docs(lib, body, s)
        finder, taken = _Finder(root, index), set()
        # 1. 定路径：已有的原地更新，新的放到设置的文件夹，重名加 (2)
        for d in docs:
            rel = finder.find(d["id"])
            if not rel:
                stem, n = f"{d['folder']}/{d['name']}", 1
                rel = stem + ".md"
                while (root / rel).exists() or rel in taken:
                    n += 1
                    rel = f"{stem} ({n}).md"
            taken.add(rel)
            d["path"] = rel
        # 2. 互相链接：这次导出的，加上以前导出过的
        paths = {d["id"]: d["path"] for d in docs}

        def where(ident):
            if ident not in paths:
                paths[ident] = finder.find(ident)
            return paths[ident]
        compare_rows = []
        if any(d["kind"] == "notes" for d in docs):
            from . import compare
            try:
                compare_rows = [r for r in compare._load(lib.root) if r.get("state") == "done"]
            except DataReadError:
                compare_rows = []
        items = []
        for d in docs:
            if d["kind"] == "notes":
                related = [_link(where(f"paper/{d['pid']}/{k}"), tr("深度剖析") if k == "deep" else tr("AI 导图"))
                           for k in ("deep", "map") if where(f"paper/{d['pid']}/{k}")]
                related += [_link(where("compare/" + r["id"]), r.get("title") or "") for r in compare_rows
                            if any(p.get("id") == d["pid"] for p in r.get("papers") or []) and where("compare/" + r["id"])]
                ws = d["ws"]
                text = notes_body(d["info"], ws.load("reader") or {}, ws.load("discussion") or {}, related)
            elif d["kind"] in ("deep", "map"):
                text = analysis_body(d["info"], d["kind"], d["result"], where(f"paper/{d['pid']}/notes"))
                d["fields"].insert(2, ("paper", _link(where(f"paper/{d['pid']}/notes"), d["title"])) if where(f"paper/{d['pid']}/notes") else ("paper", ""))
            else:
                links = {p["id"]: where(f"paper/{p['id']}/notes") for p in d["row"].get("papers") or []}
                text = compare_body(d["row"], {k: v for k, v in links.items() if v})
                d["fields"].insert(3, ("papers", [_link(v, p.get("title") or "") for p in d["row"].get("papers") or [] if (v := links.get(p["id"]))]))
            path = root / d["path"]
            current = path.read_text(encoding="utf-8-sig") if path.is_file() else ""
            if current:
                new = _merge(current, text)
                action = "conflict" if new is None else "same" if new == current else "update"
            else:
                new, action = _frontmatter(d["fields"], props) + "\n" + START + "\n" + text + "\n" + END + "\n", "create"
            if not body.get("dry") and action in ("create", "update"):
                _write(path, new)
            if action != "conflict":
                index[d["id"]] = d["path"]
            items.append({"id": d["id"], "kind": d["kind"], "title": d["title"], "path": d["path"], "action": action})
        if not body.get("dry"):
            data.setdefault("index", {})[os.path.realpath(root)] = index
            data["last_export"] = now_iso()
            write_json_atomic(_file(), data)
    return {"vault": str(root), "items": items, "skipped": skipped}


# ---------- 在 Obsidian 里打开 ----------
def open_uri(vault: str, rel: str) -> str:
    from urllib.parse import quote
    return "obsidian://open?path=" + quote(str(Path(vault).expanduser() / rel), safe="/")


def open_note(lib, body) -> dict:
    """{path: Vault 里的相对路径}：用 obsidian:// 链接让系统交给 Obsidian 打开（桌面版的窗口只放行 http 链接，所以由后端开）。"""
    import subprocess
    import sys
    rel = str((body or {}).get("path") or "") if isinstance(body, dict) else ""
    s = settings()
    if vault_problem(s["vault"], lib.root):
        raise ValueError(tr("还没有填 Vault 的位置"))
    p = _inside(Path(s["vault"]).expanduser(), rel) if rel.endswith(".md") else None
    if not p or not p.is_file():
        raise ValueError(tr("Vault 里找不到这篇笔记了"))
    uri = open_uri(s["vault"], rel)
    try:
        if sys.platform.startswith("win"):
            os.startfile(uri)  # noqa: S606
        else:
            r = subprocess.run(["open" if sys.platform == "darwin" else "xdg-open", uri], capture_output=True, timeout=15)
            if r.returncode != 0:
                raise OSError(r.stderr.decode("utf-8", "replace")[:200])
    except (OSError, subprocess.SubprocessError):
        raise ValueError(tr("打不开 Obsidian：这台电脑上可能没装 Obsidian")) from None
    return {"ok": True}
