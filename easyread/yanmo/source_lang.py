"""研墨：导入时粗判原文语言，避免原文已经是目标语言时还走翻译、白花额度。

只看字符分布，不调模型，也不细分法/德/西等其他拉丁语言（统一归为 en），够导入防误翻用。
只在导入时选了翻译这一条路上拦截；用户之后手动点翻译不拦。
"""
from __future__ import annotations

from ..app.i18n import tr
from ..translate import langs

MAX_CHARS = 20000
MIN_LETTERS = 200


def detect_text(text: str | None) -> str | None:
    """按前 2 万字符的文字分布粗判语言：zh / ja / ko / en，字太少或拿不准返回 None。

    注：拉丁字母为主时统一判为 "en"，不细分法语、德语、西班牙语等其他拉丁语言。
    """
    if not isinstance(text, str) or not text:
        return None
    han = kana = hangul = latin = 0
    for ch in text[:MAX_CHARS]:
        cp = ord(ch)
        if (0x4E00 <= cp <= 0x9FFF) or (0x3400 <= cp <= 0x4DBF) or (0xF900 <= cp <= 0xFAFF) or (0x20000 <= cp <= 0x2FA1F):
            han += 1
        elif (0x3040 <= cp <= 0x309F) or (0x30A0 <= cp <= 0x30FF) or (0x31F0 <= cp <= 0x31FF) or (0xFF66 <= cp <= 0xFF9F):
            kana += 1
        elif (0xAC00 <= cp <= 0xD7AF) or (0x1100 <= cp <= 0x11FF) or (0x3130 <= cp <= 0x318F):
            hangul += 1
        elif (0x0041 <= cp <= 0x005A) or (0x0061 <= cp <= 0x007A) or (0x00C0 <= cp <= 0x024F and cp not in (0x00D7, 0x00F7)):
            latin += 1
    total = han + kana + hangul + latin
    if total < MIN_LETTERS:
        return None
    # 假名明显多判日文（避免中文里夹几个假名误判）
    if kana >= 20 and kana >= han * 0.1 and kana >= total * 0.08:
        return "ja"
    # 谚文明显多判韩文
    if hangul >= 20 and hangul >= total * 0.15:
        return "ko"
    # 汉字占比足够高且假名/谚文很少判中文（允许技术博客夹杂大量英文术语）
    if han > 0 and han >= (han + latin) * 0.3 and kana < han * 0.1 and hangul < max(10, han * 0.05):
        return "zh"
    # 拉丁字母为主粗判为 en（不细分其他拉丁语言）
    if latin >= total * 0.5:
        return "en"
    return None


def _web_text(paper: dict) -> str:
    """从网页文章 paper.json 收集正文文字，跳过代码块免得英文代码拉偏中文技术博客。"""
    parts: list[str] = []
    size = 0
    meta = paper.get("meta") or {}
    title = meta.get("title_en")
    if isinstance(title, str) and title.strip():
        parts.append(title)
        size += len(title)
    for block in paper.get("blocks") or []:
        if not isinstance(block, dict):
            continue
        if block.get("type") == "code" or block.get("role") == "code":
            continue
        for key in ("en", "caption_en"):
            val = block.get(key)
            if isinstance(val, str) and val.strip():
                parts.append(val)
                size += len(val)
        items = block.get("items")
        if isinstance(items, list):
            for item in items:
                val = item.get("en") if isinstance(item, dict) else item
                if isinstance(val, str) and val.strip():
                    parts.append(val)
                    size += len(val)
        if size >= MAX_CHARS:
            break
    return "\n".join(parts)


def _pdf_text(ws) -> str:
    """从 PDF 已抽取的前 5 页文字中收集文本。"""
    extract = ws.root / "extract"
    if not extract.is_dir():
        return ""
    parts: list[str] = []
    size = 0
    for path in sorted(extract.glob("page-*.txt"))[:5]:
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        parts.append(text)
        size += len(text)
        if size >= MAX_CHARS:
            break
    return "\n".join(parts)


def detect(ws) -> str | None:
    """判断一篇文献的原文语言：网页看 paper.json 各块，PDF 看 extract 前 5 页。"""
    paper = ws.load("paper") or {}
    if (paper.get("meta") or {}).get("source_type") == "web":
        return detect_text(_web_text(paper))
    return detect_text(_pdf_text(ws))


def _base(code: str | None) -> str:
    if not isinstance(code, str):
        return ""
    c = code.strip()
    if not c:
        return ""
    if c == langs.AUTO:
        c = langs.valid(c)
    low = c.lower().replace("_", "-")
    if low == "zh" or low.startswith("zh-"):
        return "zh"
    head = low.split("-", 1)[0]
    return head if head in langs.TARGETS else ""


def same_language(source: str | None, target: str | None) -> bool:
    """原文语言与目标译文语言是否相同。中文简繁（zh / zh-Hans / zh-CN / zh-Hant / zh-TW / zh-HK 等）都算相同。"""
    src, dst = _base(source), _base(target)
    return bool(src and dst and src == dst)


def lang_name(code: str | None) -> str:
    """语言代码 → 当前界面语言下的语言名。"""
    base = _base(code)
    if base == "zh":
        return tr("中文")
    if base == "en":
        return tr("英语")
    if base == "ja":
        return tr("日语")
    if base == "ko":
        return tr("韩语")
    return langs.TARGETS.get(base, (base or "",))[0]


def skip_if_same(ws, target: str | None = None) -> tuple[bool, str | None, str]:
    """若原文已经是目标语言，把 source_lang 记进 meta 并返回 (True, source_lang, 说明)；否则返回 (False, source_lang, "")。"""
    resolved = langs.valid(target) if target else langs.of_paper((ws.load("paper") or {}).get("meta"))
    src = detect(ws)
    if not same_language(src, resolved):
        return False, src, ""

    def mark(paper):
        paper.setdefault("meta", {})["source_lang"] = src

    ws.update("paper", mark)
    return True, src, tr("原文已经是{lang}，没有翻译", lang=lang_name(src))
