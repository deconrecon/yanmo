"""额度用完时按备用顺序换模型。

设置存在 config["chat"]["fallbacks"]：模型名单里卡片 ID 的有序列表（设置 → 模型 → 按任务选模型 → 额度用完时依次改用）。
所有模型调用都经过 engines.run，这里包在它外面：
- 调用报额度类错误（用量到上限、余额不足、RESOURCE_EXHAUSTED、429……）时，按顺序换下一张卡片重试；
- Antigravity 的额度池（Gemini 一个，Claude 与 GPT 一个）已知剩余不到 LOW_PERCENT 时直接跳过这张卡片。
  只读缓存的额度（设置页或上次出错时查的），不为这个现查，免得每次调用多等一次 agy usage；
- 报过额度错误的模型记 COOLDOWN 秒，这段时间里后续调用直接用备用的，不再白等一次失败。
带原页图的调用只换到看图方式相同的卡片：提示词里怎么让模型看原页图，是按原来的模型写的。
"""
from __future__ import annotations

import re
import threading
import time

from ..app.log import log
from ..engines import engines
from . import agy_models, local_only

QUOTA = re.compile(
    r"session limit|usage limit|rate limit|quota|resource[_ ]exhausted|insufficient[_ ]quota|insufficient balance|"
    r"余额不足|额度|用量到上限|被限流|(?:接口返回|API returned|HTTP|status|code)\s*:?\s*(?:429|402)", re.I)  # i18n-ok 匹配报错原文
LOW_PERCENT = 5
COOLDOWN = 30 * 60
MAX_FALLBACKS = 3
_lock = threading.Lock()
_exhausted: dict[str, float] = {}


def is_quota(message: str) -> bool:
    return bool(QUOTA.search(message or ""))


def key(cfg: dict) -> str:
    """同一个额度的标识：agy 按额度池，API 按地址 + 模型，其他 CLI 按引擎 + 模型。"""
    e = cfg.get("engine") or ""
    c = cfg.get(e) if isinstance(cfg.get(e), dict) else {}
    model = c.get("model") or ""
    if e == "agy":
        return "agy:" + (agy_models.pool_of(model) or model)
    if e == "openai":
        return f"openai:{c.get('preset') or c.get('base_url') or ''}:{model}"
    return f"{e}:{model}"


def mark_exhausted(cfg: dict) -> None:
    with _lock:
        _exhausted[key(cfg)] = time.time() + COOLDOWN
    if cfg.get("engine") == "agy":  # 顺手刷新额度，设置页和下次判断用
        threading.Thread(target=agy_models.usage, args=(cfg, True), daemon=True).start()


def blocked(cfg: dict) -> bool:
    with _lock:
        if _exhausted.get(key(cfg), 0) > time.time():
            return True
    if cfg.get("engine") == "agy":
        left = agy_models.remaining((cfg.get("agy") or {}).get("model") or "", agy_models.cached_usage())
        return left is not None and left < LOW_PERCENT
    return False


def sanitize(ids, models: list[dict]) -> list[str]:
    """设置页提交的备用顺序：只留名单里还有的卡片，去重，最多 MAX_FALLBACKS 张。"""
    known = {m.get("id") for m in models}
    out: list[str] = []
    for mid in ids if isinstance(ids, list) else []:
        if mid in known and mid not in out:
            out.append(str(mid))
    return out[:MAX_FALLBACKS]


def chain(cfg: dict, images=None) -> list[dict]:
    """[原配置, 备用 1, 备用 2 …]；和原配置同一个额度的、看图方式对不上的不放进来。"""
    from ..chat import chat_models
    ids = (cfg.get("chat") or {}).get("fallbacks") or []
    if not ids:
        return [cfg]
    known = {m.get("id") for m in chat_models.models(cfg)}
    out, seen = [cfg], {key(cfg)}
    for mid in ids:
        if mid not in known:
            continue
        try:
            alt = chat_models.engine_cfg(cfg, mid)[0]
        except engines.EngineError:
            continue
        if key(alt) in seen or (images and engines.image_mode(alt) != engines.image_mode(cfg)):
            continue
        if cfg.get(local_only.MARK) and not local_only.is_local(alt):  # 仅本地的论文只换到别的本地模型
            continue
        seen.add(key(alt))
        out.append(alt)
    return out


def call(cfg: dict, images, fn):
    """fn(配置) 就是一次模型调用；额度类错误时按 chain 换下一个。"""
    options = chain(cfg, images)
    if len(options) == 1:
        return fn(cfg)
    ready = [c for c in options if not blocked(c)] or options[:1]
    last: Exception | None = None
    for c in ready:
        try:
            out = fn(c)
        except engines.OutputLimitReached:
            raise
        except engines.EngineError as e:
            if not is_quota(str(e)):
                raise
            mark_exhausted(c)
            log.warning("额度用完，换备用模型：%s → %s", key(c), str(e)[:200])
            last = e
            continue
        if c is not cfg:
            log.info("用备用模型完成：%s（原来是 %s）", key(c), key(cfg))
        return out
    raise last if last else engines.EngineError("")
