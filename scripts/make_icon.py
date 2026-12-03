"""生成研墨的图标：宣纸底、行楷“墨”、右下角“研”字朱印。

输出 electron/assets/icon.png（1024，打包时转 icns）、icon.ico，easyread/web/favicon.svg、icon.ico，
并把 easyread/web/js/common/util.js 里 PR.logo 的 SVG 换成同款小图标。
字形取自 macOS 自带的行楷、楷体（只在本机自用；要公开发布时换成开源字体，如霞鹜文楷）。
用法：.venv/bin/python scripts/make_icon.py（需要 pillow、fonttools）
"""
from __future__ import annotations

import glob
import re
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTCollection
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = "/System/Library/AssetsV2/com_apple_MobileAsset_Font8/*/AssetData/"
INK, PAPER, PAPER2, SEAL, SEAL_TEXT = "#1d2427", "#f5efe1", "#e8dcc3", "#b23a2c", "#f7eedd"


def font_file(name: str) -> str:
    hits = glob.glob(ASSETS + name)
    if not hits:
        raise SystemExit(f"找不到字体 {name}：在“字体册”里下载“行楷-简”和“楷体-简”后重试")
    return hits[0]


XINGKAI, KAITI = font_file("Xingkai.ttc"), font_file("Kaiti.ttc")
XINGKAI_BOLD, KAITI_BLACK = 0, 5


def glyph_svg(path: str, index: int, char: str, x: float, y: float, w: float, h: float) -> str:
    """字形 → 放进 (x, y, w, h) 方框里、居中的 SVG path d。"""
    font = TTCollection(path).fonts[index]
    gs = font.getGlyphSet()
    glyph = gs[font.getBestCmap()[ord(char)]]
    bp = BoundsPen(gs)
    glyph.draw(bp)
    x0, y0, x1, y1 = bp.bounds
    s = min(w / (x1 - x0), h / (y1 - y0))
    dx = x + (w - (x1 - x0) * s) / 2 - x0 * s
    dy = y + (h - (y1 - y0) * s) / 2 + y1 * s
    pen = SVGPathPen(gs, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip("."))
    glyph.draw(TransformPen(pen, (s, 0, 0, -s, dx, dy)))
    return pen.getCommands()


def small_svg() -> str:
    """32×32 小图标（favicon、页面里的 logo）：墨色圆角方块上一个宣纸色“墨”，右下一粒朱印。"""
    mo = glyph_svg(XINGKAI, XINGKAI_BOLD, "墨", 5, 4.6, 22, 22.4)
    return ('<rect x="1" y="1" width="30" height="30" rx="8" fill="%s"/><path d="%s" fill="%s"/>'
            '<rect x="22.2" y="22.2" width="5.6" height="5.6" rx="1.2" fill="%s"/>' % (INK, mo, PAPER, SEAL))


def big_png(size: int = 1024) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    box = (100, 100, 924, 924)
    shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle((box[0], box[1] + 14, box[2], box[3] + 14), 185, fill=(0, 0, 0, 90))
    img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(22)))
    paper = Image.new("RGBA", img.size)
    top, bottom = Image.new("RGBA", img.size, PAPER), Image.new("RGBA", img.size, PAPER2)
    mask = Image.linear_gradient("L").resize(img.size)
    paper = Image.composite(bottom, top, mask)
    body = Image.new("L", img.size, 0)
    ImageDraw.Draw(body).rounded_rectangle(box, 185, fill=255)
    img.paste(paper, (0, 0), body)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(box, 185, outline=(120, 100, 70, 60), width=3)
    mo = ImageFont.truetype(XINGKAI, 600, index=XINGKAI_BOLD)
    d.text((500, 488), "墨", font=mo, fill=INK, anchor="mm")
    seal = (676, 676, 836, 836)
    d.rounded_rectangle(seal, 22, fill=SEAL)
    d.rounded_rectangle((seal[0] + 12, seal[1] + 12, seal[2] - 12, seal[3] - 12), 12, outline=SEAL_TEXT, width=5)
    yan = ImageFont.truetype(KAITI, 104, index=KAITI_BLACK)
    d.text(((seal[0] + seal[2]) / 2, (seal[1] + seal[3]) / 2 + 2), "研", font=yan, fill=SEAL_TEXT, anchor="mm")
    return img


def main() -> None:
    inner = small_svg()
    (ROOT / "easyread/web/favicon.svg").write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">{inner}</svg>\n', encoding="utf-8")
    util = ROOT / "easyread/web/js/common/util.js"
    js = util.read_text(encoding="utf-8")
    head = '''PR.logo = (cls) => '<svg class="' + (cls || "mark") + '" viewBox="0 0 32 32" aria-hidden="true">'''
    js, n = re.subn(re.escape(head) + r".*?</svg>';", lambda m: head + inner + "</svg>';", js, count=1)
    if n != 1:
        raise SystemExit("util.js 里没找到 PR.logo")
    util.write_text(js, encoding="utf-8")
    lib = ROOT / "easyread/web/library.html"
    html, n = re.subn(r'(<a class="brand" href="/"><svg class="mark" aria-hidden="true" viewBox="0 0 32 32">).*?(</svg>)',
                      lambda m: m.group(1) + inner + m.group(2), lib.read_text(encoding="utf-8"), count=1)
    if n != 1:
        raise SystemExit("library.html 里没找到顶栏 logo")
    lib.write_text(html, encoding="utf-8")
    png = big_png()
    png.save(ROOT / "electron/assets/icon.png")
    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    for ico in (ROOT / "electron/assets/icon.ico", ROOT / "easyread/web/icon.ico"):
        png.save(ico, sizes=sizes)
    print("图标已生成")


if __name__ == "__main__":
    main()
