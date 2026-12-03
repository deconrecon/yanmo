"""研墨：手写笔迹和贴纸存进 reader.json（移植自 PaperRead）。

页面用 reader 操作提交：ink / ink_del 一笔笔迹，sticker / sticker_del 一张贴纸。
和笔记一样带时间戳、按较新的为准，删除留墓碑（deleted: true），断网重发不会重复或倒退。
笔迹、贴纸都挂在一个段落（anchor）上，存下当时段落的大小（ref）和文字指纹（textHash），
段落文字改了就不显示，免得画到别的地方。
"""
from __future__ import annotations

import base64
import binascii
import io
import json
import math
import re
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree

from PIL import Image

KINDS = ("ink", "ink_del", "sticker", "sticker_del")
TEXT_BOX = "paperread-text-box"  # 文字框贴纸的素材 ID，沿用 PaperRead 的，导进来的旧标注照样能用
_HEX = re.compile(r"#[0-9a-fA-F]{6}")
_ID = re.compile(r"[a-z0-9-]{1,80}")


def _newer(a: str | None, b: str | None) -> bool:
    return (a or "") >= (b or "")


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _ref(v) -> bool:
    return isinstance(v, list) and len(v) == 2 and all(_num(x) and 1 <= x <= 5000 for x in v)


def _hash(v) -> bool:
    return isinstance(v, str) and re.fullmatch(r"[0-9a-f]{8}", v.lower()) is not None


def valid_link(value) -> bool:
    if not isinstance(value, str) or len(value) > 2048 or any(ord(c) < 33 or ord(c) == 127 for c in value):
        return False
    try:
        parsed = urlsplit(value)
        return (parsed.scheme in ("http", "https") and bool(parsed.hostname) and parsed.username is None
                and parsed.password is None and (parsed.port is None or 0 < parsed.port < 65536))
    except ValueError:
        return False


_SVG_TAGS = {"svg", "g", "defs", "style", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "title", "desc"}


def valid_image(value) -> bool:
    """自己上传的贴纸图：PNG、WebP 或只含简单图形的 SVG（不能有脚本、外链、样式导入）。"""
    if not isinstance(value, str) or len(value) > 540000:
        return False
    match = re.fullmatch(r"data:(image/(?:png|webp|svg\+xml));base64,([A-Za-z0-9+/=]+)", value)
    if not match:
        return False
    try:
        raw = base64.b64decode(match.group(2), validate=True)
        if not raw or len(raw) > 400000:
            return False
        if match.group(1) != "image/svg+xml":
            with Image.open(io.BytesIO(raw)) as image:
                if image.format != {"image/png": "PNG", "image/webp": "WEBP"}[match.group(1)] or image.width * image.height > 16000000:
                    return False
                image.verify()
            return True
        text = raw.decode("utf-8")
        if re.search(r"<!doctype|<!entity|<\?xml-stylesheet|@import|url\s*\(", text, re.I):
            return False
        root = ElementTree.fromstring(text)
        if root.tag.split("}")[-1] != "svg":
            return False
        for element in root.iter():
            tag = element.tag.split("}")[-1]
            if tag not in _SVG_TAGS:
                return False
            if tag == "style" and not re.fullmatch(r"(?:\s*\.[a-zA-Z0-9_-]+\s*\{\s*fill\s*:\s*#[0-9a-fA-F]{3,8}\s*;?\s*\}\s*)*", element.text or ""):
                return False
            if any(k.lower().startswith("on") or k.lower().endswith("href") or re.search(r"url\s*\(|javascript:|data:", v, re.I)
                   for k, v in element.attrib.items()):
                return False
        return True
    except (ValueError, TypeError, UnicodeError, ElementTree.ParseError, binascii.Error, OSError, Image.DecompressionBombError):
        return False


def valid_stroke(s: dict) -> bool:
    points = s.get("points")
    if not isinstance(points, list) or not 1 <= len(points) <= 2000 or any(
            not isinstance(p, list) or len(p) != 2 or not all(_num(v) and abs(v) <= 5000 for v in p) for p in points):
        return False
    return (isinstance(s.get("anchor"), str) and len(s["anchor"]) <= 200
            and isinstance(s.get("group"), str) and len(s["group"]) <= 80
            and ("groupId" not in s or (isinstance(s["groupId"], str) and _ID.fullmatch(s["groupId"]) is not None))
            and _hash(s.get("textHash"))
            and isinstance(s.get("color"), str) and _HEX.fullmatch(s["color"]) is not None
            and _num(s.get("width")) and 1 <= s["width"] <= 12
            and _ref(s.get("ref")))


def valid_sticker(s: dict) -> bool:
    numeric = ("x", "y", "width", "height", "rotation", "opacity", "z")
    asset = s.get("assetId")
    if not (isinstance(asset, str) and re.fullmatch(r"[a-z0-9-]{1,100}", asset)
            and isinstance(s.get("anchor"), str) and 1 <= len(s["anchor"]) <= 200
            and _hash(s.get("textHash")) and _ref(s.get("ref"))
            and all(_num(s.get(k)) for k in numeric)):
        return False
    return (all(abs(s[k]) <= 5000 for k in ("x", "y"))
            and all(1 <= s[k] <= 5000 for k in ("width", "height"))
            and abs(s["rotation"]) <= 36000 and 0 <= s["opacity"] <= 1 and abs(s["z"]) <= 1000000
            and isinstance(s.get("locked"), bool)
            and ("strokeColor" not in s or (isinstance(s["strokeColor"], str) and _HEX.fullmatch(s["strokeColor"]) is not None))
            and ("strokeWidth" not in s or (_num(s["strokeWidth"]) and 1 <= s["strokeWidth"] <= 4))
            and ("href" not in s or valid_link(s["href"]))
            and ("textColor" not in s or (isinstance(s["textColor"], str) and _HEX.fullmatch(s["textColor"]) is not None))
            and ("textSize" not in s or (_num(s["textSize"]) and 10 <= s["textSize"] <= 72))
            and ("textBold" not in s or isinstance(s["textBold"], bool))
            and ("groupId" not in s or (isinstance(s["groupId"], str) and _ID.fullmatch(s["groupId"]) is not None))
            and (asset != TEXT_BOX or (isinstance(s.get("text"), str) and len(s["text"]) <= 2000))
            and ("customData" not in s or valid_image(s["customData"]))
            and (not asset.startswith("custom-") or "customData" in s))


def apply(reader: dict, op: dict, kind: str, at: str) -> str | None:
    """应用一条手写或贴纸操作，返回记进 applied 的名字；旧的、没 id 的跳过。格式不对抛 ValueError（整批不写）。"""
    ink = kind in ("ink", "ink_del")
    table = reader.setdefault("ink" if ink else "stickers", {})
    item = dict(op.get("stroke" if ink else "sticker") or {}) if kind in ("ink", "sticker") else {"id": str(op.get("id") or "")}
    sid = str(item.get("id") or "")
    if not sid or len(sid) > 80:
        return None
    cur = table.get(sid) or {}
    if not _newer(at, cur.get("updated")):
        return None
    if kind == "ink":
        if not valid_stroke(item):
            raise ValueError("Invalid ink stroke")
        table[sid] = {**item, "updated": at}
    elif kind == "sticker":
        if not valid_sticker(item):
            raise ValueError("Invalid sticker")
        table[sid] = {**item, "updated": at}
    else:
        table[sid] = {**cur, "id": sid, "deleted": True, "updated": at}
    return f"{'ink' if ink else 'sticker'}:{sid}"


def offline_assets(reader: dict, web: Path) -> dict:
    """离线版 HTML 不能去 /web/stickers 取图：把论文里用到的贴纸图转成 data URI 一起放进页面数据，附上素材授权。"""
    root = (Path(web) / "stickers").resolve()
    try:
        catalog = json.loads((root / "sticker-manifest.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"stickerAssets": []}
    used = {s.get("assetId") for s in (reader.get("stickers") or {}).values() if isinstance(s, dict) and not s.get("deleted")}
    out = []
    for asset in catalog.get("assets") or []:
        if asset.get("id") not in used:
            continue
        file = (root / str(asset.get("path", "")).removeprefix("/public/stickers/")).resolve()
        mime = {".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp"}.get(file.suffix.lower())
        if mime and file.is_relative_to(root) and file.is_file():
            out.append({**asset, "offlineData": f"data:{mime};base64," + base64.b64encode(file.read_bytes()).decode()})
    data = {"stickerAssets": out}
    if out:
        data["stickerLicenses"] = {name: (root / name).read_text(encoding="utf-8") for name in ("LICENSE-LUCIDE.txt", "LICENSE-CC-BY-SA-4.0.txt")}
    return data
