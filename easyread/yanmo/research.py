"""研墨：科研看板的列（阅读状态）。移植自 PaperRead 的研究工作区，按 EasyRead 的做法存 JSON，不用数据库。

每篇论文的状态仍存在它自己的 item.json（status），看板只决定有哪些列、叫什么、什么颜色、什么顺序，
存在文献库的 .yanmo/research.json：{"statuses": [{"id": "unread"}, {"id": "s-1a2b3c", "label": "复现中", "color": "#5b8def"}, …]}。
内置五列（未读、在读、待整理、已读、暂停）删不掉，可以改名、改色、调顺序；没改名的按界面语言显示。
自己加的列可以删，删掉时里面的论文移到指定的列（默认未读）。
"""
from __future__ import annotations

import logging
import re
import secrets
from pathlib import Path

from ..app.i18n import tr
from ..library.store import DataReadError, read_json, write_json_atomic

# 颜色沿用 PaperRead；顺序也是：未读、在读、待整理、已读、暂停
BUILTIN = (
    ("unread", "未读", "#8b8b8b"),
    ("reading", "在读", "#6b9eb1"),
    ("organizing", "待整理", "#b68a54"),
    ("done", "已读", "#719879"),
    ("paused", "暂停", "#9a819e"),
)
_DEFAULT = {sid: (label, color) for sid, label, color in BUILTIN}
MAX = 20
_COLOR = re.compile(r"#[0-9a-fA-F]{6}")
_CUSTOM_ID = re.compile(r"s-[0-9a-f]{6,12}")
log = logging.getLogger(__name__)


def _file(lib_root) -> Path:
    return Path(lib_root) / ".yanmo" / "research.json"


def _label(sid: str) -> str:
    # 逐个写出来，tests/app/test_i18n.py 才查得到这几个词条
    return {"unread": tr("未读"), "reading": tr("在读"), "organizing": tr("待整理"), "done": tr("已读"), "paused": tr("暂停")}[sid]


def _stored(lib_root) -> list[dict]:
    """读不出来就当没改过（只是列的设置，文献库列表不能因为它打不开）。"""
    try:
        data = read_json(_file(lib_root), {}) or {}
    except (UnicodeError, ValueError, OSError):
        log.warning("看板设置读不出来，按默认的列显示：%s", _file(lib_root))
        return []
    rows = data.get("statuses") if isinstance(data, dict) else None
    return [r for r in rows if isinstance(r, dict) and isinstance(r.get("id"), str)] if isinstance(rows, list) else []


def statuses(lib_root) -> list[dict]:
    """看板的列，按顺序：[{id, label, color, builtin}]。文件里缺的内置列补在最后。"""
    out, seen = [], set()
    for r in _stored(lib_root):
        sid = r["id"]
        if sid in seen or not (sid in _DEFAULT or _CUSTOM_ID.fullmatch(sid)):
            continue
        builtin = sid in _DEFAULT
        label = r.get("label") if isinstance(r.get("label"), str) and r["label"].strip() else ""
        if not builtin and not label:
            continue
        color = r.get("color") if isinstance(r.get("color"), str) and _COLOR.fullmatch(r["color"]) else ""
        out.append({"id": sid, "label": label or _label(sid), "color": color or (_DEFAULT[sid][1] if builtin else "#8b8b8b"),
                    "builtin": builtin})
        seen.add(sid)
    for sid, _, color in BUILTIN:
        if sid not in seen:
            out.append({"id": sid, "label": _label(sid), "color": color, "builtin": True})
    return out


def _clean(values) -> list[dict]:
    """页面发来的整张列表 -> 要存的样子。新加的列没有 id，这里给一个。格式不对抛 ValueError。"""
    if not isinstance(values, list) or not values or len(values) > MAX:
        raise ValueError(tr("看板最多 {n} 列", n=MAX))
    rows, seen = [], set()
    for v in values:
        if not isinstance(v, dict):
            raise ValueError(tr("参数不对"))
        sid = v.get("id") or ""
        if not sid:
            sid = "s-" + secrets.token_hex(4)
        if not isinstance(sid, str) or sid in seen or not (sid in _DEFAULT or _CUSTOM_ID.fullmatch(sid)):
            raise ValueError(tr("参数不对"))
        label = v.get("label") if isinstance(v.get("label"), str) else ""
        label = label.strip()
        if len(label) > 30:
            raise ValueError(tr("列名最多 30 个字"))
        if sid not in _DEFAULT and not label:
            raise ValueError(tr("新加的列要有名字"))
        color = v.get("color") or ""
        if color and not (isinstance(color, str) and _COLOR.fullmatch(color)):
            raise ValueError(tr("参数不对"))
        row = {"id": sid}
        # 内置列的名字、颜色和默认一样就不存，换界面语言时跟着换
        if label and not (sid in _DEFAULT and label in (_DEFAULT[sid][0], _label(sid))):
            row["label"] = label
        if color and not (sid in _DEFAULT and color.lower() == _DEFAULT[sid][1]):
            row["color"] = color.lower()
        rows.append(row)
        seen.add(sid)
    missing = [sid for sid in _DEFAULT if sid not in seen]
    if missing:
        raise ValueError(tr("内置的列不能删"))
    return rows


def save(lib, values, moves=None) -> list[dict]:
    """保存整张列表。删掉的自定义列里的论文移到 moves[旧 id] 指定的列（没指定就是未读）。返回新的列表。"""
    rows = _clean(values)
    ids = {r["id"] for r in rows}
    moves = moves if isinstance(moves, dict) else {}
    gone = {r["id"] for r in _stored(lib.root)} - ids
    for old in gone:
        target = moves.get(old)
        if target not in ids:
            moves[old] = "unread"
    path = _file(lib.root)
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json_atomic(path, {"statuses": rows})
    if gone:
        for ws in lib.all():
            try:
                status = (ws.load("item") or {}).get("status")
            except (DataReadError, OSError):
                continue
            if status in gone:
                ws.patch_item({"status": moves[status]})
    return statuses(lib.root)
