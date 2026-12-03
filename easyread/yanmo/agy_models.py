"""Antigravity CLI（agy）的模型名单和额度。

- `agy models` 每行是“模型 ID<Tab>显示名”，ID 里带推理强度后缀：gemini-4-neon-high / Gemini 4 Neon (High)。
  这里按后缀分组成“模型系列 + 推理强度”，设置页先选系列再选强度，存进卡片的仍是完整 ID（gemini-4-neon-high），
  和 `agy models` 列出来的一致；没有后缀的（Orchestrator）单独一项。
  实测（agy 1.5.22）`--model gemini-4-neon-low` 与 `--model gemini-4-neon --effort low` 等价。
- `agy usage` 每行是“额度池<Tab>窗口<Tab>剩余百分比<Tab>重置时间”，分 Gemini 和 Claude/GPT 两个池；
  重置时间 1970 表示这个窗口还没开始用。
名单缓存一天（.agy-models.json），设置页点“重新检测”时重查；额度缓存 5 分钟。
"""
from __future__ import annotations

import re
import subprocess
import threading
import time
from pathlib import Path

from ..library.store import read_json, write_json_atomic

EFFORTS = ("low", "medium", "high", "xhigh", "max")
_SUFFIX = re.compile(r"^(?P<family>.+)-(?P<effort>low|medium|high|xhigh|max)$")
_NAME_SUFFIX = re.compile(r"\s*\((?:Low|Medium|High|XHigh|Max)\)\s*$", re.I)
_CACHE_SECONDS = 24 * 3600
_USAGE_SECONDS = 300
_lock = threading.Lock()
_usage_cache: dict = {}


def _cache_path() -> Path:
    from ..app import config
    return config.HOME / ".agy-models.json"


def _exe(cfg: dict | None) -> str | None:
    from ..engines import agent_cli
    return agent_cli.path("agy", (cfg or {}).get("agy") or {})


def _run(args: list[str], cfg: dict | None, timeout: int = 40) -> str:
    from ..engines import netcheck
    exe = _exe(cfg)
    if not exe:
        return ""
    try:
        r = subprocess.run([exe, *args], capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=timeout, env=netcheck.proxy_env(), stdin=subprocess.DEVNULL)
        return r.stdout or ""
    except (OSError, subprocess.SubprocessError):
        return ""


def parse_models(text: str) -> list[dict]:
    """`agy models` 的输出 → [{"id": 系列, "name", "efforts": [...], "slugs": {强度: 完整 ID}}]，保持 agy 的顺序。"""
    families: dict[str, dict] = {}
    for line in (text or "").splitlines():
        if "\t" not in line:
            continue
        slug, name = (x.strip() for x in line.split("\t", 1))
        if not slug or " " in slug:
            continue
        m = _SUFFIX.match(slug)
        family, effort = (m.group("family"), m.group("effort")) if m else (slug, "")
        entry = families.setdefault(family, {"id": family, "name": _NAME_SUFFIX.sub("", name) or family, "efforts": [], "slugs": {}})
        if effort:
            entry["slugs"][effort] = slug
        else:
            entry["slugs"][""] = slug
    for entry in families.values():
        entry["efforts"] = [e for e in EFFORTS if e in entry["slugs"]]
    return list(families.values())


def split(model: str, catalog: list[dict]) -> tuple[str, str]:
    """卡片里存的完整 ID → (系列, 强度)；名单里没有的原样当系列。"""
    for fam in catalog:
        for effort, slug in fam["slugs"].items():
            if slug == model:
                return fam["id"], effort
    m = _SUFFIX.match(model or "")
    return (m.group("family"), m.group("effort")) if m else (model or "", "")


def label(model: str, catalog: list[dict]) -> str:
    """gemini-4-neon-high → Gemini 4 Neon · High。"""
    family, effort = split(model, catalog)
    fam = next((f for f in catalog if f["id"] == family), None)
    name = fam["name"] if fam else family
    return f"{name} · {effort.capitalize() if effort != 'xhigh' else 'XHigh'}" if effort else name


def cached_label(model: str) -> str:
    """顶栏引擎标签用：只读缓存，不调用 agy；没有缓存就原样返回模型 ID。"""
    models = (read_json(_cache_path(), {}) or {}).get("models") or []
    return label(model, models) if model and models else model


def catalog(cfg: dict | None = None, fresh: bool = False) -> dict:
    """{"models": [...], "fetched": 时间戳}；agy 没装或查不到就是空名单（设置页退回手填）。"""
    with _lock:
        cached = read_json(_cache_path(), {}) or {}
        if not fresh and cached.get("models") and time.time() - cached.get("fetched", 0) < _CACHE_SECONDS:
            return cached
        models = parse_models(_run(["models"], cfg))
        if not models:
            return cached if cached.get("models") else {"models": [], "fetched": 0}
        out = {"models": models, "fetched": time.time()}
        try:
            write_json_atomic(_cache_path(), out)
        except OSError:
            pass
        return out


def parse_usage(text: str) -> list[dict]:
    """`agy usage` → [{"pool", "window", "remaining", "reset"}]；remaining 是 0–100 的整数。"""
    out = []
    for line in (text or "").splitlines():
        parts = [p.strip() for p in line.split("\t")]
        if len(parts) < 3:
            continue
        m = re.match(r"(\d+(?:\.\d+)?)%", parts[2])
        if not m:
            continue
        reset = parts[3] if len(parts) > 3 and not parts[3].startswith("1970") else ""
        window = "weekly" if "week" in parts[1].lower() else "5h" if "five" in parts[1].lower() or "5" in parts[1] else parts[1]
        out.append({"pool": parts[0], "window": window, "remaining": round(float(m.group(1))), "reset": reset})
    return out


def pool_of(model: str) -> str:
    """模型属于哪个额度池：Gemini 一个池，Claude 和 GPT 一个池。"""
    m = (model or "").lower()
    if m.startswith(("claude", "gpt")):
        return "Claude and GPT models"
    if m.startswith("gemini") or not m:
        return "Gemini Models"
    return ""


def usage(cfg: dict | None = None, fresh: bool = False) -> dict:
    """{"pools": [...], "checked": 时间戳}；查不到就是空名单。"""
    with _lock:
        if not fresh and _usage_cache and time.time() - _usage_cache.get("checked", 0) < _USAGE_SECONDS:
            return dict(_usage_cache)
        pools = parse_usage(_run(["usage"], cfg, timeout=30))
        _usage_cache.clear()
        _usage_cache.update({"pools": pools, "checked": time.time()})
        return dict(_usage_cache)


def cached_usage(max_age: int = 1800) -> list[dict]:
    """只读缓存的额度（不调用 agy）；太旧或没查过就是空名单。备用链判断用。"""
    with _lock:
        if _usage_cache and time.time() - _usage_cache.get("checked", 0) < max_age:
            return list(_usage_cache.get("pools") or [])
    return []


def remaining(model: str, pools: list[dict]) -> int | None:
    """这个模型所在额度池最紧的那个窗口还剩百分之几；不知道就 None。"""
    pool = pool_of(model)
    values = [p["remaining"] for p in pools if p.get("pool", "").lower() == pool.lower()]
    return min(values) if values else None
