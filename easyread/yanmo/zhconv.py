"""研墨：译文在简体、繁体之间直接转换（OpenCC，不调模型，几秒做完）。

“翻译成其他语言…”里简体、繁体互换时可以选这个，代替整篇重新翻译。
转的：论文标题、各块译文（段落、列表项按句转，句子对齐 sents 跟着重算）、图注、图内文字、表格、术语表、
你改过的段落（改时译者稿的指纹 base 跟着换，免得误报“译者稿有更新”）、划线和笔记挂的原话
（quote 和前后文；笔记正文是你写的，不动）、页边讨论、深度剖析、AI 导图、智能划线、文献库里改过的中文标题。
不转：原文、公式、参考文献、问 AI 的对话记录。
手写和贴纸靠段落文字的指纹定位：文字变了的段落上的，标 rehash，页面上段落宽高比对得上就认，并换成新指纹（ink.js）。
嵌着译文的图片（translated_image）转不了：记的语言和论文对不上后，页面改显示原图和文字译文，需要再重新生成。
转之前把这几个文件备份到论文目录的 history/zhconv-时间/。
已经是目标字形的不转：PaperRead 带来的论文有的记着繁体、正文其实是简体，一篇里也可能简繁混着；
按繁体转简体时 OpenCC 会把简体的“么”当繁体字转成“幺”。所以每块先看只在简体、只在繁体里用的字哪边多，
已经是目标字形就跳过；挂在块上的划线、讨论跟着所在块走，两边才对得上。

默认只换字形（s2tw / tw2s），用词照旧、不会改错意思。可以选连用语一起换（s2twp / tw2sp，软件↔軟體、数据↔資料），
但 OpenCC 的词表不看上下文，会改错论文里的术语：范式↔正規化、参数→引數、向量→矢量、“在线程”切成“線上程”。
依赖 opencc-python-reimplemented（纯 Python）；装的是官方 opencc 也能用，两个包的模块名都是 opencc。
"""
from __future__ import annotations

from datetime import datetime
from functools import lru_cache

from ..app.i18n import tr
from ..library.store import dir_lock, read_json, text_hash, write_json_atomic
from ..translate import langs
from ..translate.sentences import u16

CHINESE = ("zh", "zh-Hant")
# (原来, 改成) → (连用语一起换, 只换字形)
CONFIGS = {("zh", "zh-Hant"): ("s2twp", "s2tw"), ("zh-Hant", "zh"): ("tw2sp", "tw2s")}
FILES = ("paper", "reader", "discussion", "item", "yanmo-analysis", "yanmo-marks")
SKIP_TYPES = ("math", "references")  # 挂在这些块上的原话不转：公式、参考文献都不转


@lru_cache(maxsize=None)
def _opencc(config: str):
    from opencc import OpenCC
    try:
        return OpenCC(config)
    except Exception:  # 官方版要写配置文件名
        return OpenCC(config + ".json")


def available() -> bool:
    try:
        _opencc("s2tw")
        return True
    except Exception:
        return False


def converter(src: str, dst: str, phrases: bool = False):
    """照转不误的转换函数（不看本来是什么字形）；按段判断的见 pick。"""
    try:
        cc = _opencc(CONFIGS[(src, dst)][0 if phrases else 1])
        _opencc("s2t"), _opencc("t2s")  # 判断字形用
    except ImportError:
        raise ValueError(tr("缺少简繁转换组件 OpenCC，装上 opencc-python-reimplemented 后再试")) from None
    return lambda s: cc.convert(s) if isinstance(s, str) and s else s


@lru_cache(maxsize=None)
def _kind(c: str) -> str:
    """“s” 只在简体里用的字，“t” 只在繁体里用的字；两边都用、两边都会变（如“么”）的不算。"""
    a, b = _opencc("s2t").convert(c) != c, _opencc("t2s").convert(c) != c
    return "s" if a and not b else "t" if b and not a else ""


def already(text: str, dst: str) -> bool:
    """这段本来就是 dst 的字形：只在简体、只在繁体里用的字哪边多算哪边；一样多（包括都没有）当作要转。"""
    n = {"s": 0, "t": 0, "": 0}
    for c in text or "":
        if "\u3400" <= c <= "\u9fff":
            n[_kind(c)] += 1
    return n["s"] > n["t"] if dst == "zh" else n["t"] > n["s"]


def pick(conv, dst: str):
    """按段判断：已经是目标字形的原样返回。标题、术语、讨论正文、剖析这些自成一段的用它。"""
    return lambda s: s if not isinstance(s, str) or not s or already(s, dst) else conv(s)


def _same(s):
    return s


def current(paper: dict) -> str:
    """论文现在的译文语言；没记的按 langs.switch 的规矩：有译文就是简体。"""
    meta = paper.get("meta") or {}
    translated = any(b.get("zh") or b.get("caption_zh") for b in paper.get("blocks", []) if isinstance(b, dict))
    return langs.recorded(meta) or ("zh" if meta.get("title_zh") or translated else "")


def _busy(pid: str) -> bool:
    from . import analysis, marks
    return pid in marks._running or any(f"{pid}:{k}" in analysis._running for k in ("deep", "map"))


# ---------- 文字 ----------

def _sentences(conv, obj: dict) -> bool:
    """段落、列表项：有对得上的 sents 就按句转，再按转好的长度重算句尾；返回改了没有。"""
    zh = obj.get("zh")
    if not isinstance(zh, str) or not zh:
        return False
    sents = obj.get("sents")
    raw = zh.encode("utf-16-le")
    ok = (isinstance(sents, list) and sents and all(isinstance(p, list) and len(p) == 2 and all(isinstance(v, int) for v in p) for p in sents)
          and sents[-1][1] == len(raw) // 2 and all(a[1] <= b[1] for a, b in zip(sents, sents[1:])))
    if ok:
        try:
            out, ends, prev, total = [], [], 0, 0
            for en_end, zh_end in sents:
                seg = conv(raw[prev * 2:zh_end * 2].decode("utf-16-le"))
                out.append(seg)
                total += u16(seg)
                ends.append([en_end, total])
                prev = zh_end
            obj["zh"], obj["sents"] = "".join(out), ends
        except UnicodeDecodeError:  # 句尾切在代理对中间：不该有，整段转
            obj["zh"] = conv(zh)
    else:
        obj["zh"] = conv(zh)
    return obj["zh"] != zh


def _fields(conv, obj: dict, names) -> bool:
    changed = False
    for name in names:
        value = obj.get(name)
        if isinstance(value, str) and value:
            obj[name] = conv(value)
            changed |= obj[name] != value
    return changed


def anchor(conv, item: dict) -> bool:
    """划线、笔记、智能划线挂的原话：和前后文连起来转（用语转换看上下文），再切回三段。
    长度没变就按原来的位置切；变了看前后文单独转的结果能不能对上头尾；都不行才各转各的。"""
    q = item.get("quote")
    if not isinstance(q, str) or not q:
        return False
    pre = item.get("prefix") if isinstance(item.get("prefix"), str) else ""
    suf = item.get("suffix") if isinstance(item.get("suffix"), str) else ""
    whole = conv(pre + q + suf)
    a, c = conv(pre), conv(suf)
    if len(whole) == len(pre + q + suf):
        a, b, c = whole[:len(pre)], whole[len(pre):len(pre) + len(q)], whole[len(pre) + len(q):]
    elif whole.startswith(a) and whole.endswith(c) and len(a) + len(c) < len(whole):
        b = whole[len(a):len(whole) - len(c)]
    else:
        b = conv(q)
    item["quote"] = b
    if "prefix" in item:
        item["prefix"] = a
    if "suffix" in item:
        item["suffix"] = c
    return b != q


def agent_texts(paper: dict) -> dict:
    """每个可编辑处的译者稿（没译的用原文），和页面 render.js 的 agentText 一致；算改过段落的 base 用。"""
    out = {}
    for b in paper.get("blocks", []):
        if not isinstance(b, dict):
            continue
        bid = str(b.get("id", ""))
        out[bid] = b.get("zh") or b.get("en") or ""
        out[bid + "#caption"] = b.get("caption_zh") or b.get("caption_en") or ""
        out[bid + "#image"] = b.get("image_zh") or b.get("image_en") or ""
        for i, it in enumerate(b.get("items") or []):
            if isinstance(it, dict):
                out[f"{bid}#{i}"] = it.get("zh") or it.get("en") or ""
    return out


def _block_texts(b: dict) -> list:
    out = [b.get(f) for f in ("zh", "caption_zh", "image_zh")]
    out += [it.get("zh") for it in b.get("items") or [] if isinstance(it, dict)]
    for part in ("head", "rows"):
        for row in b.get(part) or []:
            out += row if isinstance(row, list) else []
    return [t for t in out if isinstance(t, str) and t]


def _paper(conv, text, dst: str, paper: dict, edits: dict) -> tuple[set, dict]:
    """就地转论文。每块连同你改过的版本一起看字形，决定这块转不转（decided：块 id → 转换函数）。
    返回（文字变了的块 id，decided）。"""
    meta = paper.setdefault("meta", {})
    _fields(text, meta, ("title_zh", "short_zh"))
    if isinstance(paper.get("translation"), dict):
        _fields(text, paper["translation"], ("note",))
    for g in paper.get("glossary") or []:
        if isinstance(g, dict):
            _fields(text, g, ("zh", "note"))
    mine = {}
    for key, e in (edits or {}).items():
        if isinstance(e, dict) and isinstance(e.get("zh"), str):
            mine.setdefault(key.split("#")[0], []).append(e["zh"])
    changed, decided = set(), {}
    for b in paper.get("blocks", []):
        if not isinstance(b, dict) or b.get("type") == "math":
            continue
        bid = str(b.get("id", ""))
        texts = _block_texts(b) + mine.get(bid, [])
        conv_b = decided[bid] = conv if texts and not already("\n".join(texts), dst) else _same
        hit = _sentences(conv_b, b) if b.get("type") == "para" else _fields(conv_b, b, ("zh",))
        hit |= _fields(conv_b, b, ("caption_zh", "image_zh"))
        for it in b.get("items") or []:
            if isinstance(it, dict):
                hit |= _sentences(conv_b, it)
        if b.get("type") == "table":
            for part in ("head", "rows"):
                rows = b.get(part)
                if isinstance(rows, list):
                    for row in rows:
                        if isinstance(row, list):
                            for i, cell in enumerate(row):
                                if isinstance(cell, str) and cell:
                                    new = conv_b(cell)
                                    hit |= new != cell
                                    row[i] = new
        if hit:
            changed.add(bid)
    return changed, decided


def _reader(text, decided: dict, reader: dict, before: dict, after: dict, types: dict, changed: set) -> dict:
    """改过的段落、划线和笔记挂的原话跟着所在块转不转（decided）；不知道是哪块的按段判断（text）。"""
    of = lambda anchor: decided.get(str(anchor or "").split("#")[0], text)  # noqa: E731
    count = {"edits": 0, "notes": 0, "ink": 0}
    for key, e in (reader.get("edits") or {}).items():
        if not isinstance(e, dict):
            continue
        base_ok = e.get("base") and key in before and e["base"] == text_hash(before[key])
        if _fields(of(key), e, ("zh", "prev")):
            count["edits"] += 1
            changed.add(key.split("#")[0])
        if base_ok:  # 改的时候译者稿就是现在这版：跟着换；本来就过时的保持过时
            e["base"] = text_hash(after.get(key, ""))
    for n in (reader.get("notes") or {}).values():
        if not isinstance(n, dict) or n.get("deleted"):
            continue
        hit = False
        parts = n.get("parts") if isinstance(n.get("parts"), list) and n.get("parts") else None
        for p in parts or [n]:
            if isinstance(p, dict) and p.get("side") != "en" and types.get(str(p.get("anchor", ""))) not in SKIP_TYPES:
                hit |= anchor(of(p.get("anchor")), p)
        if parts and n.get("side") != "en" and types.get(str(n.get("anchor", ""))) not in SKIP_TYPES:
            hit |= _fields(text, n, ("quote",))  # 跨段的：总的原话只拿来显示
        count["notes"] += hit
    for table in ("ink", "stickers"):
        for item in (reader.get(table) or {}).values():
            if isinstance(item, dict) and not item.get("deleted") and str(item.get("anchor", "")) in changed:
                item["rehash"] = True
                count["ink"] += 1
    return count


def convert(ws, body: dict) -> dict:
    """POST /api/p/<id>/yanmo-convert {target: "zh" | "zh-Hant", phrases: false}。phrases 为 true 才连用语一起换。"""
    body = body if isinstance(body, dict) else {}
    dst = langs.ALIASES.get(body.get("target"), body.get("target"))
    if dst not in CHINESE:
        raise ValueError(tr("只有简体和繁体译文之间能直接转换"))
    with dir_lock(ws.root):
        paper = ws.load("paper") or {}
        src = current(paper)
        if src not in CHINESE:
            raise ValueError(tr("只有简体和繁体译文之间能直接转换"))
        if src == dst:
            raise ValueError(tr("这篇已经是{lang}了", lang=langs.TARGETS[dst][0]))
        job = ws.load("job") or {}
        if job.get("state") in ("queued", "running") or _busy(ws.id):
            raise ValueError(tr("这篇论文有翻译、剖析或划线任务在跑，等它结束，或先取消再转换。"))
        conv = converter(src, dst, body.get("phrases") is True)
        text = pick(conv, dst)

        data = {name: read_json(ws.root / f"{name}.json", None) for name in FILES[1:]}
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        backup = ws.root / "history" / f"zhconv-{stamp}"
        backup.mkdir(parents=True, exist_ok=True)
        for name in FILES:
            path = ws.root / f"{name}.json"
            if path.exists():
                (backup / path.name).write_bytes(path.read_bytes())

        before = agent_texts(paper)
        types = {str(b.get("id", "")): b.get("type") for b in paper.get("blocks", []) if isinstance(b, dict)}
        edits = data["reader"].get("edits") if isinstance(data["reader"], dict) else None
        changed, decided = _paper(conv, text, dst, paper, edits)
        of = lambda anchor: decided.get(str(anchor or "").split("#")[0], text)  # noqa: E731
        paper["meta"]["target"] = dst
        count = {"blocks": len(changed)}
        if isinstance(data["reader"], dict):
            count.update(_reader(text, decided, data["reader"], before, agent_texts(paper), types, changed))
            data["reader"]["rev"] = int(data["reader"].get("rev", 0)) + 1
        disc = data["discussion"]
        if isinstance(disc, dict):
            n = 0
            for e in disc.get("entries") or []:
                if isinstance(e, dict):
                    hit = _fields(text, e, ("title", "q", "body"))
                    if types.get(str(e.get("anchor", ""))) not in SKIP_TYPES:
                        hit |= _fields(of(e.get("anchor")), e, ("quote",))
                    n += hit
            count["discussion"] = n
        item = data["item"]
        if isinstance(item, dict) and isinstance(item.get("meta_override"), dict):
            _fields(text, item["meta_override"], ("title_zh", "short_zh"))
        an = data["yanmo-analysis"]
        if isinstance(an, dict):
            count["analysis"] = sum(_fields(text, an[k], ("markdown",)) for k in ("deep", "map") if isinstance(an.get(k), dict))
        mk = data["yanmo-marks"]
        if isinstance(mk, dict):
            n = 0
            for it in mk.get("items") or []:
                if isinstance(it, dict):
                    n += anchor(of(it.get("key") or it.get("anchor")), it) | _fields(text, it, ("section", "why"))
            count["marks"] = n

        write_json_atomic(ws.paper_path, paper)
        for name, value in data.items():
            if value is not None:
                write_json_atomic(ws.root / f"{name}.json", value)
    return {"target": dst, "from": src, "count": count, "backup": f"history/{backup.name}"}
