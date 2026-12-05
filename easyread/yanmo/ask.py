"""研墨：问文献库（文献库层级的跨论文问答）。

在文献库根目录的 .yanmo/ask/ 下放一个伪论文目录，复用 Workspace 和 chat_store
存对话（chat.json），复用 server/chat_handler.py 做流式问答。
这里只管目录准备、参数校验、对话列表（带最近范围和轮数）以及改名、删除。
"""
from __future__ import annotations

from pathlib import Path

from ..app.i18n import tr
from ..chat import chat_store
from ..library.store import Workspace

_ALLOWED_CHAT_KEYS = ("text", "thread", "model", "answer_style", "chat_options")


def _dir(lib_root) -> Path:
    return Path(lib_root) / ".yanmo" / "ask"


def workspace(lib, create: bool = False) -> Workspace:
    """文献库对话用的伪论文目录。只读时不建目录；写入前传 create=True。"""
    path = _dir(lib.root)
    if create:
        path.mkdir(parents=True, exist_ok=True)
    ws = Workspace(path)
    ws.yanmo_library = True  # chat_handler 据此不把它当论文做“仅本地”检查（仅本地的论文由 library_search 按篇跳过）
    return ws


def _thread_scope(thread: dict) -> dict | None:
    """取对话里最后一条用户消息记录的 library_scope。"""
    for m in reversed(thread.get("messages") or []):
        if m.get("role") == "user" and isinstance(m.get("library_scope"), dict):
            return m["library_scope"]
    return None


def _rounds(thread: dict) -> int:
    return sum(1 for m in (thread.get("messages") or []) if m.get("role") == "user")


def listing(lib) -> list[dict]:
    """对话列表，最近的在前：[{id, title, updated, scope, n}]。"""
    ws = workspace(lib)
    return [
        {
            "id": t["id"],
            "title": t.get("title") or tr("新对话"),
            "updated": t.get("updated") or t.get("created") or "",
            "scope": _thread_scope(t),
            "n": _rounds(t),
        }
        for t in chat_store.threads(ws)
    ]


def get(lib, tid: str) -> dict:
    """取一个完整对话（含 messages 和 scope）。"""
    if not isinstance(tid, str) or not tid:
        raise ValueError(tr("参数不对"))
    t = chat_store.get(workspace(lib), tid)
    if t is None:
        raise ValueError(tr("这个对话已经删掉了"))
    return {**t, "scope": _thread_scope(t)}


def _validate_scope(scope) -> dict:
    """校验 library_scope：{}（整个文献库）、{"category": 分类名} 或非空 {"papers": [论文 id…]}。"""
    if not isinstance(scope, dict):
        raise ValueError(tr("请选择要问的论文"))
    picked = scope.get("papers")
    if "papers" in scope and picked is not None:
        if not isinstance(picked, list) or any(not isinstance(i, str) or not i for i in picked):
            raise ValueError(tr("论文选择无效"))
        papers = list(dict.fromkeys(picked))
        if not papers:
            raise ValueError(tr("请选择要问的论文"))
        return {"papers": papers}
    cat = scope.get("category")
    if cat is not None:
        if not isinstance(cat, str):
            raise ValueError(tr("分类名称无效"))
        cat = cat.strip()
        if cat:
            return {"category": cat}
    return {}


def prepare_chat(lib, body) -> tuple[Workspace, dict]:
    """校验问文献库请求体并准备伪论文目录。忽略 anchor、refs、images、documents 等单篇字段。"""
    if not isinstance(body, dict):
        raise ValueError(tr("参数不对"))
    scope = _validate_scope(body.get("library_scope"))
    clean = {"library_scope": scope}
    for key in _ALLOWED_CHAT_KEYS:
        if key in body:
            clean[key] = body[key]
    if not str(clean.get("text") or "").strip():
        raise ValueError(tr("问题是空的"))
    return workspace(lib, create=True), clean


def edit(lib, body) -> dict:
    """{thread, action: rename(title) | delete}。"""
    if not isinstance(body, dict) or not isinstance(body.get("thread"), str) or not body["thread"]:
        raise ValueError(tr("参数不对"))
    tid, action = body["thread"], body.get("action")
    ws = workspace(lib)
    if action == "delete":
        if _dir(lib.root).exists():
            chat_store.delete(ws, tid)
        return {"deleted": tid}
    if action == "rename":
        title = " ".join(str(body.get("title") or "").split())[:60]
        if not title:
            raise ValueError(tr("名称不能是空的"))
        if chat_store.get(ws, tid) is None:
            raise ValueError(tr("这个对话已经删掉了"))
        chat_store.rename(ws, tid, title)
        return get(lib, tid)
    raise ValueError(tr("参数不对"))
