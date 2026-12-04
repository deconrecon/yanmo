"""研墨：任务监控。把后台耗时的 AI 任务汇总给文献库、阅读页、科研看板顶栏的“任务”按钮。

现在有这几类：
- 阅读路径（paths.py）：在生成的，和 RECENT_HOURS 小时内结束的（排好、出错、取消）；能取消，结束后点开看结果；
- 深度剖析（kind analysis）和 AI 导图（kind mindmap），都在 analysis.py：在跑的，和这次运行研墨以来结束的；
  能取消，结束后点开阅读页的“AI 剖析”面板（导图带 &view=map）；
- 智能划线（kind marks，marks.py）：同上，带做到第几段（done/total）和提出几条（count），查看带 &view=marks；
- 跨论文比较（kind compare，compare.py）：同阅读路径，带做到第几步（done/total），查看打开科研看板的“跨论文比较”；
- 整篇翻译（server/jobs.py 的后台队列）：只列正在跑的翻译、整理原文、译图，显示到第几页；能停，
  停法和文献库的“停止翻译”一样（已译的保留）。只渲染原页的不算，它不用模型。
以后的任务接进来：写一个 _xxx_tasks，加进 overview 和 cancel。

每个任务：{kind, id, title, state: running|done|error|cancelled, stage, error, started, finished, model,
         url: 看结果的地址, done/total: 翻译到第几页, paper: 论文标题的几种写法（页面按界面语言挑）}。
页面在任务刚结束时提示一次（是否提示过记在页面的 localStorage 里，跨页面共用）。
"""
from __future__ import annotations

import threading
import time
from datetime import datetime

from ..app.i18n import tr
from ..library.store import DataReadError
from . import analysis, compare, marks, paths

RECENT_HOURS = 24  # 结束的任务在按钮里留多久
MAX_DONE = 8  # 结束的最多列几个

_titles: dict[str, tuple[float, dict]] = {}  # 正在翻译的论文 → (取的时间, 标题)，paper.json 可能很大，不每次都读
_titles_lock = threading.Lock()
_TITLE_TTL = 30  # 第一页译完才有译文标题，所以隔一会儿再取一次


def _age_hours(iso: str) -> float:
    try:
        return (time.time() - datetime.fromisoformat(iso).timestamp()) / 3600
    except (TypeError, ValueError):
        return float("inf")


def _path_tasks(lib) -> list[dict]:
    try:
        rows = paths.listing(lib)
    except DataReadError:
        return []  # 文件坏了由阅读路径页报错，这里不挡别的任务
    out = []
    for r in rows:
        state, finished = r.get("state"), r.get("finished") or ""
        if state != "running" and _age_hours(finished) > RECENT_HOURS:
            continue  # 早结束的、以前版本没记结束时间的，都不列
        out.append({"kind": "path", "id": r["id"], "title": r.get("topic") or "", "state": state,
                    "stage": r.get("stage") or "" if state == "running" else "", "error": r.get("error") or "",
                    "started": r.get("created") or "", "finished": finished if state != "running" else "",
                    "model": r.get("model") or "", "count": r.get("count", 0), "considered": r.get("considered", 0),
                    "url": "/research#path/" + r["id"], "cancel": state == "running"})
    return out


def _compare_tasks(lib) -> list[dict]:
    try:
        rows = compare.listing(lib)
    except DataReadError:
        return []  # 文件坏了由比较页报错
    out = []
    for r in rows:
        state, finished = r.get("state"), r.get("finished") or ""
        if state != "running" and _age_hours(finished) > RECENT_HOURS:
            continue
        out.append({"kind": "compare", "id": r["id"], "title": r.get("title") or "", "state": state,
                    "stage": r.get("stage") or "" if state == "running" else "", "error": r.get("error") or "",
                    "started": r.get("created") or "", "finished": finished if state != "running" else "",
                    "model": r.get("model") or "", "done": r.get("done") or 0, "total": r.get("total") or 0,
                    "count": r.get("count", 0), "url": "/research#compare/" + r["id"], "cancel": state == "running"})
    return out


def _paper_title(ws) -> dict:
    now = time.monotonic()
    with _titles_lock:
        hit = _titles.get(ws.id)
        if hit and now - hit[0] < _TITLE_TTL:
            return hit[1]
    try:
        meta = (ws.load("paper") or {}).get("meta") or {}
        item = ws.load("item") or {}
    except (DataReadError, OSError, ValueError):
        meta, item = {}, {}
    meta = {**meta, **{k: v for k, v in (item.get("meta_override") or {}).items() if v}}
    title = {k: meta.get(k, "") for k in ("display_title", "title_zh", "title_en", "short_zh", "target")}
    with _titles_lock:
        _titles[ws.id] = (now, title)
        for pid in [p for p, (t, _) in _titles.items() if now - t > _TITLE_TTL * 10]:
            _titles.pop(pid, None)
    return title


_JOB_KIND = {"translate": "translate", "read": "read", "figure-images": "figures"}


def _translation_tasks(lib, jobs) -> list[dict]:
    if jobs is None:
        return []
    with jobs.lock:
        ids = list(jobs.cancels)
    out = []
    for pid in ids:
        ws = lib.ws(pid)
        if not ws:
            continue
        try:
            job = ws.load("job") or {}
        except (DataReadError, OSError, ValueError):
            continue
        kind = _JOB_KIND.get(job.get("type"))
        if job.get("state") != "running" or not kind:
            continue  # 只渲染原页（prepare）的不用模型，不算
        out.append({"kind": kind, "id": pid, "title": "", "paper": _paper_title(ws), "state": "running",
                    "stage": job.get("message") or "", "error": "", "started": "", "finished": "",
                    "done": job.get("done") or 0, "total": job.get("total") or 0, "model": job.get("model") or "",
                    "url": "/read/" + pid, "cancel": True})
    return out


def _analysis_tasks(lib) -> list[dict]:
    out = []
    for r in analysis.running_tasks(lib):
        running = r.get("state") == "running"
        if not running and _age_hours(r.get("finished") or "") > RECENT_HOURS:
            continue
        mind = r.get("kind") == "map"
        out.append({"kind": "mindmap" if mind else "analysis", "id": r["id"], "title": "", "paper": r.get("paper") or {}, "state": r.get("state"),
                    "stage": "", "error": r.get("error") or "", "started": r.get("started") or "",
                    "finished": "" if running else r.get("finished") or "", "model": r.get("model") or "",
                    "url": "/read/" + r["id"] + "?panel=analysis" + ("&view=map" if mind else ""), "cancel": running})
    return out


def _marks_tasks(lib) -> list[dict]:
    out = []
    for r in marks.running_tasks(lib):
        running = r.get("state") == "running"
        if not running and _age_hours(r.get("finished") or "") > RECENT_HOURS:
            continue
        out.append({"kind": "marks", "id": r["id"], "title": "", "paper": r.get("paper") or {}, "state": r.get("state"),
                    "stage": "", "error": r.get("error") or "", "started": r.get("started") or "",
                    "finished": "" if running else r.get("finished") or "", "model": r.get("model") or "",
                    "done": r.get("done") or 0, "total": r.get("total") or 0, "count": r.get("found") or 0,
                    "url": "/read/" + r["id"] + "?panel=analysis&view=marks", "cancel": running})
    return out


def overview(lib, jobs=None) -> dict:
    """在跑的在前（翻译、阅读路径、比较、剖析、划线），然后是最近结束的，新的在前。"""
    tasks = _translation_tasks(lib, jobs) + _path_tasks(lib) + _compare_tasks(lib) + _analysis_tasks(lib) + _marks_tasks(lib)
    running = [t for t in tasks if t["state"] == "running"]
    done = sorted((t for t in tasks if t["state"] != "running"), key=lambda t: t["finished"], reverse=True)[:MAX_DONE]
    return {"tasks": running + done, "running": len(running)}


def cancel(lib, jobs, kind: str, tid: str) -> dict:
    if kind == "path":
        return paths.cancel(lib, tid)
    if kind in ("analysis", "mindmap"):
        return analysis.cancel(lib, tid, "map" if kind == "mindmap" else "deep")
    if kind == "marks":
        return marks.cancel(lib, tid)
    if kind == "compare":
        return compare.cancel(lib, tid)
    if kind in _JOB_KIND.values():
        if jobs is None:
            raise ValueError(tr("参数不对"))
        return {"ok": True, "stopped": jobs.stop_model_work([tid])}
    raise ValueError(tr("参数不对"))
