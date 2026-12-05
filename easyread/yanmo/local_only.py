"""研墨：仅本地模型。

论文或分类打上“仅本地”后，这些论文的内容只发给用户标成“本地模型”的卡片
（Ollama、llama.cpp、LM Studio 这类跑在本机或自己主机上的接口），防止实验数据发到云端。

- 单篇的任务（翻译、问 AI、笔记助手、按相似论文归类、相似论文）改用本地模型；没有本地模型就报错，什么都不发。
- 几篇一起的任务（全库问 AI、分类建议、相似论文的候选）用的不是本地模型时，跳过仅本地的论文。
- engines.run、chat.stream 再按工作目录查一遍：漏掉的入口也发不到云端。额度备用链只换到别的本地模型。

“本地”只认用户在卡片上自己勾的：127.0.0.1 也可能是把请求转给云端的网关，不能按地址猜。
标记存放：单篇在论文的 item.json（local_only: true）；分类在文献库目录的 .yanmo/local_only.json，
跟着文献库走（云同步的库换台电脑也有效）。
"""
from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path

from ..app.i18n import tr
from ..engines import engines
from ..library.store import DataReadError, Workspace, read_json, write_json_atomic

MARK = "_local_only"  # 配置上带这个键：这次调用只能用本地模型（备用链也只换本地的）
NAME = "_local_name"  # 改用的本地模型叫什么，出错时告诉用户
SEP = "/"


# ---------- 标记 ----------
def _file(lib_root) -> Path:
    return Path(lib_root) / ".yanmo" / "local_only.json"


def categories(lib_root) -> list[str]:
    try:
        data = read_json(_file(lib_root), {}) or {}
    except (UnicodeError, ValueError):
        raise DataReadError(_file(lib_root)) from None
    cats = data.get("categories") if isinstance(data, dict) else None
    return [c for c in cats if isinstance(c, str) and c] if isinstance(cats, list) else []


def _save(lib_root, cats) -> list[str]:
    path = _file(lib_root)
    path.parent.mkdir(parents=True, exist_ok=True)
    cats = sorted(set(cats))
    write_json_atomic(path, {"categories": cats})
    return cats


def under(tag: str, cat: str) -> bool:
    return tag == cat or tag.startswith(cat + SEP)


def set_category(lib_root, name: str, on: bool) -> list[str]:
    cats = [c for c in categories(lib_root) if c != name]
    return _save(lib_root, cats + [name] if on else cats)


def rename_category(lib_root, old: str, new: str) -> list[str]:
    """分类改名或移动：它和子分类上的标记跟着走。"""
    cats = categories(lib_root)
    if not any(under(c, old) for c in cats):
        return cats
    return _save(lib_root, [new + c[len(old):] if under(c, old) else c for c in cats])


def reason(item: dict, cats: list[str]) -> str:
    """这篇为什么仅本地：'paper'（单篇打的）、分类名，或空字符串（不是）。"""
    if item.get("local_only") is True:
        return "paper"
    return next((c for c in cats for t in item.get("tags") or [] if isinstance(t, str) and under(t, c)), "")


def paper_local(ws: Workspace) -> bool:
    """读不出 item.json 时当成仅本地：宁可报错，不能把可能要保护的内容发出去。"""
    try:
        return bool(reason(ws.load("item") or {}, categories(ws.root.parent)))
    except (DataReadError, OSError):
        return True


def workspace_of(cwd) -> Workspace | None:
    """模型调用的工作目录在哪篇论文的目录里（或它的子目录里）。"""
    if not cwd:
        return None
    try:
        path = Path(cwd).resolve()
    except OSError:
        return None
    for p in (path, *path.parents[:3]):
        if (p / "paper.json").is_file():
            return Workspace(p)
    return None


# ---------- 模型 ----------
def is_local_card(m: dict) -> bool:
    return m.get("engine") == "openai" and m.get("local") is True


def local_cards(cfg: dict) -> list[dict]:
    return [m for m in (cfg.get("chat") or {}).get("models") or [] if is_local_card(m)]


def local_card(cfg: dict) -> dict | None:
    """仅本地的论文用哪张卡片：设置里选的；没选或选的已不是本地模型，就用第一张本地卡片。"""
    cards = local_cards(cfg)
    chosen = (cfg.get("chat") or {}).get("local_model")
    return next((m for m in cards if m.get("id") == chosen), cards[0] if cards else None)


def is_local(cfg: dict) -> bool:
    """engine_cfg 从本地卡片生成的配置才算（openai.local 由它按卡片写入）。"""
    return cfg.get("engine") == "openai" and (cfg.get("openai") or {}).get("local") is True


def route(cfg: dict, card: dict | None = None) -> tuple[dict, dict | None]:
    """这次调用必须用本地模型：(配置, 实际用的卡片)。配置带上 MARK。"""
    if is_local(cfg):
        return {**cfg, MARK: True, NAME: (cfg.get("openai") or {}).get("model") or ""}, card
    m = local_card(cfg)
    if m is None:
        raise engines.EngineError(tr("这篇论文设成了仅本地模型，但还没有本地模型。请在 设置 → 模型 里添加 Ollama、LM Studio 或自建接口，并勾选“本地模型”"))
    from ..chat import chat_models
    out, m = chat_models.engine_cfg(cfg, m["id"])
    out[MARK], out[NAME] = True, chat_models.label(m)
    return out, m


def for_paper(cfg: dict, ws: Workspace | None, card: dict | None = None) -> tuple[dict, dict | None]:
    """单篇任务用的模型：论文仅本地就换成本地模型。"""
    if ws is None or not paper_local(ws):
        return cfg, card
    return route(cfg, card)


def for_request(cfg: dict, ws: Workspace | None, card: dict | None = None) -> tuple[dict, dict | None]:
    """同 for_paper，给网页请求用：没有本地模型时报 ValueError，页面直接显示原因。"""
    try:
        return for_paper(cfg, ws, card)
    except engines.EngineError as e:
        raise ValueError(str(e)) from None


def guard(cfg: dict, cwd, images=None) -> dict:
    """最后一道关（engines.run、chat.stream 调用）：工作目录在仅本地的论文里，就只能用本地模型。"""
    if cfg.get(MARK):
        if not is_local(cfg):
            raise engines.EngineError(tr("仅本地的论文不能发给云端模型"))
        return cfg
    ws = workspace_of(cwd)
    if ws is None or not paper_local(ws):
        return cfg
    out, _ = route(cfg)
    if images and engines.image_mode(out) == "text":
        raise engines.EngineError(tr("这篇论文仅用本地模型，本地模型不看图，这一步要发页面图片，没有发出"))
    return out


@contextmanager
def explained(cfg: dict):
    """改用了本地模型的调用出错时，在报错后面说明这篇只用本地模型、用的是哪个，免得读者对不上报错里的地址。"""
    try:
        yield
    except engines.EngineError as e:
        if type(e) is not engines.EngineError or not cfg.get(MARK) or not cfg.get(NAME):
            raise
        raise engines.EngineError(tr("{msg}（这篇论文仅用本地模型，用的是“{name}”）", msg=str(e), name=cfg[NAME])) from None


def check(cfg: dict) -> None:
    """改用了本地模型的整篇任务先试连一次：整篇翻译开头自己查连通性，不经过 engines.run，报错要在这里补上说明。"""
    if not cfg.get(MARK):
        return
    from ..engines import netcheck
    bad = netcheck.problem(cfg)
    if bad:
        with explained(cfg):
            raise engines.EngineError(bad)


def hidden(item: dict, cfg: dict, cats: list[str]) -> bool:
    """几篇一起发的任务里，这篇要不要跳过：仅本地的论文只给本地模型看。"""
    return not is_local(cfg) and bool(reason(item, cats))


def keep(items: list[dict], cfg: dict, lib_root) -> list[dict]:
    """全库任务：模型不是本地的，去掉仅本地的论文（items 是文献库列表里的条目，带 tags 和 local_only）。"""
    if is_local(cfg):
        return items
    cats = categories(lib_root)
    return [i for i in items if not reason(i, cats)]


def keep_ids(ids, cfg: dict, lib_root) -> list[str]:
    """同 keep，只有论文 ID 时用（读各篇的 item.json）。"""
    if is_local(cfg):
        return list(ids)
    cats = categories(lib_root)
    out = []
    for pid in ids:
        ws = Workspace(Path(lib_root) / pid)
        try:
            item = ws.load("item") or {}
        except (DataReadError, OSError):
            continue  # 读不出就不发
        if not reason(item, cats):
            out.append(pid)
    return out


# ---------- 给页面 ----------
def status(lib, cfg: dict) -> dict:
    """{categories, papers: 单篇打了标记的 ID, model: 本地模型名（没有就空）}"""
    from ..chat import chat_models
    papers = []
    for ws in lib.all():
        try:
            if (ws.load("item") or {}).get("local_only") is True:
                papers.append(ws.id)
        except DataReadError:
            continue
    m = local_card(cfg)
    return {"categories": categories(lib.root), "papers": papers,
            "model": chat_models.label(m) if m else "", "model_id": m["id"] if m else ""}


def change(lib, cfg: dict, body: dict) -> dict:
    """页面提交：{paper, on} 单篇；{category, on} 分类；{rename: [旧, 新]} 分类改名。"""
    if not isinstance(body, dict):
        raise ValueError(tr("参数不对"))
    if "paper" in body:
        ws = lib.ws(str(body.get("paper") or ""))
        if ws is None or type(body.get("on")) is not bool:
            raise ValueError(tr("参数不对"))
        on = body["on"]

        def apply(item):
            if on:
                item["local_only"] = True
            else:
                item.pop("local_only", None)
        ws.update("item", apply)
    elif "category" in body:
        name = body.get("category")
        if not isinstance(name, str) or not name.strip() or len(name) > 120 or type(body.get("on")) is not bool:
            raise ValueError(tr("分类名称无效"))
        set_category(lib.root, name.strip(), body["on"])
    elif "rename" in body:
        pair = body.get("rename")
        if not (isinstance(pair, list) and len(pair) == 2 and all(isinstance(x, str) and x.strip() for x in pair)):
            raise ValueError(tr("分类名称无效"))
        rename_category(lib.root, pair[0].strip(), pair[1].strip())
    else:
        raise ValueError(tr("参数不对"))
    return status(lib, cfg)


def sanitize_model(mid, models: list[dict]) -> str:
    return mid if isinstance(mid, str) and any(m.get("id") == mid and is_local_card(m) for m in models) else ""


def chat_listing(ws: Workspace, listing: dict, cfg: dict) -> dict:
    """阅读页问 AI 的模型名单：仅本地的论文只列本地模型、默认选设置里给仅本地论文选的那张，
    免得选择器显示的是云端模型、实际却改用本地模型。没有本地模型时名单是空的，发问会报“还没有本地模型”。"""
    if not paper_local(ws):
        return listing
    note = tr("这篇论文仅用本地模型")
    card = local_card(cfg)
    return {**listing, "models": [{**m, "source": note + " · " + str(m.get("source") or "")} for m in listing.get("models") or [] if is_local_card(m)],
            "default": card["id"] if card else ""}
