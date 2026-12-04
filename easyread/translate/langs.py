"""译文语言：论文翻成哪种语言。设置里可以改，每篇论文第一次翻译时记下当时的语言。

研墨：设置里多一项“跟随界面语言”（auto，新装默认）：简体界面译成简体，繁体界面译成繁体，英文界面译成英文
（英文界面导入时默认“读英文原文”、不翻译，见 import.js）。每篇只译一种语言；换界面语言不会重译已经译过的论文。
PaperRead 记的是 zh-TW，按繁体中文读，免得接着译的页变成简体。

数据格式不变：译文仍然存在 zh / caption_zh / title_zh 这些字段里，字段名只是历史叫法。
"""
from __future__ import annotations

# 代码 → (界面上显示的名字, 提示词里怎么称呼, 英文名)
TARGETS = {
    "zh": ("简体中文", "中文", "Chinese"),  # i18n-ok 语言名
    "zh-Hant": ("繁體中文", "繁体中文（正體中文）", "Traditional Chinese"),  # i18n-ok
    "en": ("English", "英文（English）", "English"),  # i18n-ok 原文可能是任何语言，见 prompts.py 的 _EN
    "ja": ("日本語", "日语（日本語）", "Japanese"),  # i18n-ok
    "ko": ("한국어", "韩语（한국어）", "Korean"),  # i18n-ok
    "es": ("Español", "西班牙语（Español）", "Spanish"),  # i18n-ok
    "fr": ("Français", "法语（Français）", "French"),  # i18n-ok
    "de": ("Deutsch", "德语（Deutsch）", "German"),  # i18n-ok
    "it": ("Italiano", "意大利语（Italiano）", "Italian"),  # i18n-ok
}
DEFAULT = "zh"
AUTO = "auto"  # 研墨：跟随界面语言
ALIASES = {"zh-TW": "zh-Hant", "zh-HK": "zh-Hant", "zh-MO": "zh-Hant", "zh-Hans": "zh", "zh-CN": "zh"}  # 研墨：PaperRead 等写法


def follow_ui() -> str:
    """跟随界面语言时译成什么：界面是简体、繁体、英文之一，都在 TARGETS 里。"""
    from ..app import i18n
    ui = i18n.lang()
    return ui if ui in TARGETS else DEFAULT


def valid(code: str | None) -> str:
    code = ALIASES.get(code, code)
    if code == AUTO:
        return follow_ui()
    return code if code in TARGETS else DEFAULT


def setting(code: str | None) -> str:
    """设置里存的值：跟随界面语言原样存 auto，其余同 valid。"""
    return AUTO if code == AUTO else valid(code)


def recorded(meta: dict | None) -> str:
    """论文上记的译文语言（认 PaperRead 的 zh-TW）；没记或不认识返回空。"""
    code = (meta or {}).get("target")
    code = ALIASES.get(code, code)
    return code if code in TARGETS else ""


def of_paper(meta: dict | None, cfg: dict | None = None) -> str:
    """这篇论文的译文语言：翻过的用当时记下的，没翻过的用设置里的。"""
    meta = meta or {}
    if recorded(meta):
        return recorded(meta)
    if meta.get("title_zh"):  # 1.3 以前译的论文没记语言，都是中文
        return DEFAULT
    if cfg is None:
        from ..app import config
        cfg = config.load()
    return valid(cfg.get("target"))


def remember(ws, code: str | None) -> None:
    """导入时选了译文语言：记到这篇论文上。已经有译文的论文不改，免得一篇里混两种语言。"""
    code = ALIASES.get(code, code)
    if code not in TARGETS:
        return

    def apply(paper):
        meta = paper.setdefault("meta", {})
        if not meta.get("target") and not any(b.get("zh") or b.get("caption_zh") for b in paper.get("blocks", [])):
            meta["target"] = code
    ws.update("paper", apply)


def switch(ws, code: str | None) -> str:
    """研墨：整篇改译成另一种语言之前调用。把论文记的译文语言改成 code，返回规范写法。
    换了语言就清掉术语表：它是旧语言的译法，翻译提示词要求“必须沿用”，留着会把旧语言带进新译文；
    重译时按新语言重新生成。已有的译文、你改过的段落、划线和笔记都不动。"""
    code = ALIASES.get(code, code)
    if code not in TARGETS:
        from ..app.i18n import tr  # 跟 reply_lang 一样按需导入
        raise ValueError(tr("不认识的译文语言：{code}", code=str(code)[:20]))

    def apply(paper):
        meta = paper.setdefault("meta", {})
        translated = any(b.get("zh") or b.get("caption_zh") for b in paper.get("blocks", []))
        before = recorded(meta) or ("zh" if meta.get("title_zh") or translated else "")
        meta["target"] = code
        if before and before != code:
            paper["glossary"] = []
    ws.update("paper", apply)
    return code


def chinese(code: str | None) -> bool:
    """简体、繁体都按中文写提示词（中文标点、短标题按字数），繁体再加一条用字要求。"""
    return valid(code) in ("zh", "zh-Hant")


def prompt_name(code: str) -> str:
    return TARGETS[valid(code)][1]


def listing() -> list[dict]:
    return [{"id": k, "name": v[0]} for k, v in TARGETS.items()]


def reply_lang(meta: dict | None) -> str:
    """问 AI、整理笔记用什么语言回答：论文翻过就用译文语言，没翻过跟界面语言。提示词里的称呼。"""
    meta = meta or {}
    if recorded(meta):
        return prompt_name(recorded(meta))
    if meta.get("title_zh"):  # 1.3 以前译的论文没记语言，都是中文
        return "中文"  # i18n-ok 提示词
    from ..app import i18n
    return prompt_name(i18n.lang())
