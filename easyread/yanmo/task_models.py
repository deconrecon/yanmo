"""按任务选模型：翻译、问 AI 之外的任务各自可以指定模型名单里的一张卡片，没指定就跟“问 AI 默认”。

存在 config["chat"]["tasks"]：{任务 ID: 模型卡片 ID}。翻译仍由卡片上的“默认翻译”决定（config["engine"]）。
以后移植的功能（智能划线、深度剖析、研究看板……）在 TASKS 里加一项，调用处用 engine_cfg(cfg, 任务 ID)。
"""
from __future__ import annotations

from ..app.i18n import tr
from ..chat import chat_models

# (ID, 名称, 说明)；名称和说明写中文原文，显示时过 tr
TASKS = [
    ("organize", "整理文献库", "按相似论文归类、分类建议、相似论文"),
    ("reading_path", "阅读路径", "科研看板里按主题把文献库和候选排成阅读顺序"),
    ("deep_analysis", "深度剖析", "阅读页“AI 剖析”：按审稿人的眼光剖析整篇论文，发论文正文"),
    ("mind_map", "AI 导图", "阅读页“AI 剖析”里的导图：把论文整理成大纲、画成思维导图，发论文正文"),
    ("smart_marks", "智能划线", "阅读页“AI 剖析”里的智能划线：按段提出值得划的句子，分段发论文正文，调用次数看强度"),
    ("compare", "跨论文比较", "科研看板里按维度比较 2–5 篇论文：每篇摘一次（已有深度剖析的直接用），再写一份报告，发论文正文"),
]


def task_list() -> list[dict]:
    return [{"id": tid, "name": tr(name), "desc": tr(desc)} for tid, name, desc in TASKS]


def chosen(cfg: dict) -> dict:
    tasks = (cfg.get("chat") or {}).get("tasks") or {}
    return {tid: str(tasks.get(tid) or "") for tid, _, _ in TASKS}


def model_id(cfg: dict, task: str) -> str | None:
    """任务用哪张卡片；没指定或那张卡片已删掉就 None（engine_cfg 会用问 AI 默认）。"""
    mid = chosen(cfg).get(task) or ""
    return mid if mid and any(m.get("id") == mid for m in chat_models.models(cfg)) else None


def engine_cfg(cfg: dict, task: str) -> tuple[dict, dict]:
    return chat_models.engine_cfg(cfg, model_id(cfg, task))


def sanitize(tasks, models: list[dict]) -> dict:
    """设置页提交的 {任务: 卡片}：只留认识的任务、名单里还有的卡片；空字符串表示跟随默认。"""
    ids = {m.get("id") for m in models}
    tasks = tasks if isinstance(tasks, dict) else {}
    return {tid: (str(tasks.get(tid)) if tasks.get(tid) in ids else "") for tid, _, _ in TASKS}
