"""研墨：MinerU 解析输出转换与研墨块构建。

负责把 MinerU 的三种结果格式（structured_content.json、middle_json.json、content_list.json）
统一成条目列表，完成表格 HTML/Markdown 展开、浮动体题注对齐、参考文献条目切分和块构建。
"""
from __future__ import annotations

import html as html_lib
import io
import itertools
import json
import math
import re
import unicodedata
import zipfile
from html.parser import HTMLParser

from ..app.i18n import tr
from ..app.log import log
from ..library.store import Workspace
from ..pdf import xrefs
from ..pdf.figures import figure_box, normalize_figure

_NUM_HEAD_RE = re.compile(r"^\s*((?:[A-Z]\.)?\d+(?:\.\d+)*|[IVXLC]+\.)\s+(.+)$")
_CAP_NUM_RE = re.compile(r"^\s*(?:\*{0,2})(?:(?:Table|Figure|Fig\.?|Tab\.?)\s+|(?:表|图|圖)\s*)([A-Za-z]?\d+(?:\.[A-Za-z0-9]+)?)\b", re.I)  # i18n-ok
_FIG_CAP_RE = re.compile(r"^\s*(?:\*{0,2})(?:Fig\.?|Figure|图|圖)\s*(?:[A-Za-z]?\d+(?:\.\d+)*)(?:\s*[.:：]|$)", re.I)  # i18n-ok
_TAB_CAP_RE = re.compile(r"^\s*(?:\*{0,2})(?:Tab\.?|Table|表)\s*(?:[A-Za-z]?\d+(?:\.\d+)*)(?:\s*[.:：]|$)", re.I)  # i18n-ok
_FOOT_NUM_RE = re.compile(r"^\s*(?:\[(\d{1,3})\]|\^?(\d{1,3}|[*†‡§¶])(?:[.)\s]+|$))(.*)$")
_EQ_TAG_RE = re.compile(r"(?:\\tag\{([^}]+)\}|\((\d+(?:\.\d+)?)\))\s*$")
_LIST_ORDERED_RE = re.compile(r"^\s*(?:\d+[.)]|\(\d+\)|[a-zA-Z]\))\s+")
_LIST_BULLET_RE = re.compile(r"^\s*(?:[•·▪◦\-–—*]|\d+[.)]|\(\d+\))\s+")
_CODE_ROLE_RE = re.compile(r"\b(Algorithm|Listing)\s+([A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?)\b", re.I)

_REF_HEADING_RE = re.compile(r"^\s*(?:\d+(?:\.\d+)*\.?\s+)?(?:references|bibliography|works\s+cited|参考文献|參考文獻)\s*$", re.I)  # i18n-ok
_APPENDIX_HEADING_RE = re.compile(r"^\s*(?:appendix(?:\s+[A-Z0-9]+(?:\.\d+)*)?(?:\s*[:.\-–—]\s*.*)?|附录(?:\s*[A-Z0-9一二三四五六七八九十]+)?(?:\s*[：:.\-–—]\s*.*)?|附錄(?:\s*[A-Z0-9一二三四五六七八九十]+)?(?:\s*[：:.\-–—]\s*.*)?|[A-Z](?:\.\d+)*\.?\s+[A-Z].+)$", re.I)  # i18n-ok
_REF_BRACKET_RE = re.compile(r"^\s*\[(\d+[a-z]?|[A-Za-z][A-Za-z0-9+\-]{1,14}\d{2,4}[a-z]?)\]\s*(.+)$")
_REF_NUM_RE = re.compile(r"^\s*(?:\((\d{1,4})\)|(\d{1,4})[.)])\s+(.+)$")

_SUP_MAP = str.maketrans("0123456789+-=()", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾")
_SUB_MAP = str.maketrans("0123456789+-=()", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎")
_SIMPLE_SUP_RE = re.compile(r"^[0-9+\-=()*†‡§¶]+$")
_SIMPLE_SUB_RE = re.compile(r"^[0-9+\-=()]+$")
_SUP_TAG_RE = re.compile(r"<sup\b[^>]*>(.*?)</sup>", re.I | re.S)
_SUB_TAG_RE = re.compile(r"<sub\b[^>]*>(.*?)</sub>", re.I | re.S)
_BOLD_TAG_RE = re.compile(r"<(?:b|strong)\b[^>]*>(.*?)</(?:b|strong)>", re.I | re.S)
_ITALIC_TAG_RE = re.compile(r"<(?:i|em)\b[^>]*>(.*?)</(?:i|em)>", re.I | re.S)
_UNDERLINE_TAG_RE = re.compile(r"<u\b[^>]*>(.*?)</u>", re.I | re.S)
_BR_TAG_RE = re.compile(r"<br\s*/?>", re.I)
_LEAD_FOOT_SUP_RE = re.compile(r"^\s*<sup\b[^>]*>([^<]{1,16})</sup>\s*(.*)$", re.S | re.I)

_DISCARD_TYPES = ("header", "footer", "page_number", "aside_text", "discarded")

_EMAIL_RE = re.compile(r"(?:[A-Za-z0-9._%+\-]+|\{[^}\n]{1,200}\})@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
_CAP_START_RE = re.compile(r"^\s*(?:\*{0,2})(?:(?:Figure|Fig\.?|Table|Tab\.?)\s+|(?:图|圖|表)\s*)[A-Za-z]?\d+(?:\.[A-Za-z0-9]+)*\b", re.I)  # i18n-ok
_CAP_MID_RE = re.compile(r"(?:^|\s)((?:\*{0,2})(?:(?:Figure|Fig\.?|Table|Tab\.?)\s+|(?:图|圖|表)\s*)[A-Za-z]?\d+(?:\.[A-Za-z0-9]+)*(?:\*{0,2})(?:\s*[.:：—–]|$))", re.I)  # i18n-ok
_BULLET_PARA_RE = re.compile(r"^\s*(?:[•·▪◦]\s*|–\s+)(.+)$", re.S)
_TRAIL_FOOT_RE = re.compile(r"(?:\[\^[^\]\s]{1,8}\]|[*⁰¹²³⁴⁵⁶⁷⁸⁹∗†‡§¶]+)\s*$")
_TRAIL_WRAP_RE = re.compile(r"[\"'”’»」』)\]\}]+\s*$")
_AUTHOR_SPLIT_RE = re.compile(r"(?:[,;，；、\n]|\s+and\s+|\s*&\s*)", re.I)
_AUTHOR_SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "v", "phd", "md"}
_FOOT_SYM_RE = re.compile(r"[∗†‡§¶⁰¹²³⁴⁵⁶⁷⁸⁹]+")


class ParseFormatError(RuntimeError):
    """MinerU 返回的结构或压缩包格式不合预期。"""


# ---------- 行内文本清理 ----------

def clean_inline_html(text: str) -> str:
    """把 MinerU 输出里的行内 HTML 标签转成研墨支持的 Markdown/Unicode。"""
    s = text
    if "<" in s:
        s = _BR_TAG_RE.sub("\n", s)
        s = _UNDERLINE_TAG_RE.sub(lambda m: m.group(1), s)
        s = _BOLD_TAG_RE.sub(lambda m: f"**{m.group(1).strip()}**" if m.group(1).strip() else "", s)
        s = _ITALIC_TAG_RE.sub(lambda m: f"*{m.group(1).strip()}*" if m.group(1).strip() else "", s)

        def _rep_sup(m: re.Match) -> str:
            inner = " ".join(m.group(1).split()).strip()
            if not inner:
                return ""
            if _SIMPLE_SUP_RE.match(inner):
                return inner.translate(_SUP_MAP)
            tex_inner = re.sub(r"[A-Za-z]+", lambda wm: rf"\mathrm{{{wm.group(0)}}}", inner)
            return f"$^{{{tex_inner}}}$"

        def _rep_sub(m: re.Match) -> str:
            inner = " ".join(m.group(1).split()).strip()
            if not inner:
                return ""
            if _SIMPLE_SUB_RE.match(inner):
                return inner.translate(_SUB_MAP)
            tex_inner = re.sub(r"[A-Za-z]+", lambda wm: rf"\mathrm{{{wm.group(0)}}}", inner)
            return f"$_{{{tex_inner}}}$"

        s = _SUP_TAG_RE.sub(_rep_sup, s)
        s = _SUB_TAG_RE.sub(_rep_sub, s)
    if "&" in s:
        s = html_lib.unescape(s)
    return s


def _flatten_text_list(val) -> str:
    """把 MinerU 的题注/脚注值（字符串或 {"bbox", "content"} 列表）拼成字符串。"""
    if isinstance(val, list):
        parts: list[str] = []
        for x in val:
            if isinstance(x, dict):
                s = str(x.get("content") or x.get("text") or "").strip()
            else:
                s = str(x or "").strip()
            if s:
                parts.append(s)
        return " ".join(parts).strip()
    if isinstance(val, dict):
        return str(val.get("content") or val.get("text") or "").strip()
    return str(val or "").strip()


# ---------- 表格解析（HTML 与 Markdown） ----------

class _TableParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.head_rows: list[list[tuple[str, int, int]]] = []
        self.body_rows: list[list[tuple[str, int, int]]] = []
        self._in_thead = False
        self._in_tr = False
        self._in_cell = False
        self._cell_is_th = False
        self._cur_row: list[tuple[str, int, int, bool]] = []
        self._colspan = 1
        self._rowspan = 1
        self._buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t == "thead":
            self._in_thead = True
        elif t == "tbody":
            self._in_thead = False
        elif t == "tr":
            self._in_tr = True
            self._cur_row = []
        elif t in ("th", "td") and self._in_tr:
            self._in_cell = True
            self._cell_is_th = (t == "th")
            attr_map = {k.lower(): (v or "") for k, v in attrs}
            self._colspan = self._parse_span(attr_map.get("colspan"))
            self._rowspan = self._parse_span(attr_map.get("rowspan"))
            self._buf = []
        elif self._in_cell:
            if t == "br":
                self._buf.append("\n")
            elif t == "sup":
                self._buf.append("$^{")
            elif t == "sub":
                self._buf.append("$_{")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "thead":
            self._in_thead = False
        elif t in ("th", "td") and self._in_cell:
            text = _clean_cell_text("".join(self._buf))
            self._cur_row.append((text, self._colspan, self._rowspan, self._cell_is_th))
            self._in_cell = False
            self._buf = []
        elif t == "tr" and self._in_tr:
            self._in_tr = False
            if self._cur_row:
                cells = [(txt, cs, rs) for txt, cs, rs, _ in self._cur_row]
                if self._in_thead or (not self.body_rows and all(is_th for _, _, _, is_th in self._cur_row)):
                    self.head_rows.append(cells)
                else:
                    self.body_rows.append(cells)
            self._cur_row = []
        elif self._in_cell and t in ("sup", "sub"):
            self._buf.append("}$")

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._buf.append(data)

    @staticmethod
    def _parse_span(val: str | None) -> int:
        try:
            return max(1, min(64, int(val or 1)))
        except (TypeError, ValueError):
            return 1


def _clean_cell_text(raw: str) -> str:
    lines = [" ".join(part.split()) for part in raw.splitlines()]
    return "\n".join(part for part in lines if part).strip()


def _expand_section_grid(raw_rows: list[list[tuple[str, int, int]]]) -> list[list[str]]:
    """按 colspan/rowspan 展开单元格为规则二维数组。"""
    if not raw_rows:
        return []
    occupied: dict[tuple[int, int], str] = {}
    max_row = len(raw_rows) - 1
    max_col = 0
    for r, row in enumerate(raw_rows):
        c = 0
        for text, colspan, rowspan in row:
            while (r, c) in occupied:
                c += 1
            for dr in range(rowspan):
                for dc in range(colspan):
                    occupied[(r + dr, c + dc)] = text if (dr == 0 and dc == 0) else ""
            max_row = max(max_row, r + rowspan - 1)
            max_col = max(max_col, c + colspan)
            c += colspan
    return [[occupied.get((r, c), "") for c in range(max_col)] for r in range(max_row + 1)]


def _infer_align(rows: list[list[str]], col_count: int) -> str:
    if col_count <= 0:
        return ""
    align = ["l"]
    num_re = re.compile(r"^[\s+\-±~<>≤≥$%.,()0-9/\\*†‡]+$")
    for c in range(1, col_count):
        vals = [r[c].strip() for r in rows if c < len(r) and r[c].strip()]
        if vals and sum(1 for v in vals if num_re.match(v)) >= len(vals) / 2:
            align.append("r")
        else:
            align.append("l")
    return "".join(align)


def _infer_header_row_count(body_rows: list[list[tuple[str, int, int]]]) -> int:
    """没有 <thead>/<th> 时，按首行跨列/跨行推断表头行数。"""
    if len(body_rows) < 2:
        return 0
    hdr = 1
    if len(body_rows) >= 3:
        max_reach = 0
        r = 0
        while r < hdr and r < len(body_rows) - 1:
            has_colspan = False
            for _, cs, rs in body_rows[r]:
                if cs > 1:
                    has_colspan = True
                if rs > 1:
                    max_reach = max(max_reach, r + rs - 1)
            next_hdr = hdr
            if max_reach >= hdr:
                next_hdr = max(next_hdr, max_reach + 1)
            elif r == 0 and has_colspan:
                next_hdr = max(next_hdr, 2)
            hdr = min(len(body_rows) - 1, next_hdr)
            r += 1
    return hdr


def parse_html_table(html_str: str) -> tuple[list[list[str]], list[list[str]], str]:
    """解析 MinerU 输出的 HTML 表格，返回 (head, rows, align)。"""
    parser = _TableParser()
    parser.feed(html_str or "")
    parser.close()

    if parser.head_rows:
        head = _expand_section_grid(parser.head_rows)
        rows = _expand_section_grid(parser.body_rows)
    else:
        hdr_n = _infer_header_row_count(parser.body_rows)
        head = _expand_section_grid(parser.body_rows[:hdr_n])
        rows = _expand_section_grid(parser.body_rows[hdr_n:])
    col_count = max([len(r) for r in head] + [len(r) for r in rows] + [0])
    if col_count:
        head = [r + [""] * (col_count - len(r)) for r in head]
        rows = [r + [""] * (col_count - len(r)) for r in rows]
    return head, rows, _infer_align(rows, col_count)


def parse_markdown_table(md_str: str) -> tuple[list[list[str]], list[list[str]], str]:
    """解析 MinerU 4.x structured_content 里的 Markdown 表格，返回 (head, rows, align)。"""
    lines = [ln.strip() for ln in (md_str or "").splitlines() if "|" in ln]
    if len(lines) < 2:
        return [], [], ""

    def split_row(ln: str) -> list[str]:
        s = ln.strip()
        if s.startswith("|"):
            s = s[1:]
        if s.endswith("|"):
            s = s[:-1]
        return [clean_inline_html(c.strip()) for c in s.split("|")]

    sep_re = re.compile(r"^\s*:?-{2,}:?\s*$")
    sep_idx = next(
        (i for i, ln in enumerate(lines)
         if all(sep_re.match(c) for c in split_row(ln) if c or len(split_row(ln)) == 1)),
        -1,
    )
    if sep_idx > 0:
        head_raw = [split_row(ln) for ln in lines[:sep_idx]]
        body_raw = [split_row(ln) for ln in lines[sep_idx + 1:]]
    else:
        head_raw = [split_row(lines[0])]
        body_raw = [split_row(ln) for ln in lines[1:]]
    col_count = max([len(r) for r in head_raw] + [len(r) for r in body_raw] + [0])
    if not col_count:
        return [], [], ""
    head = [r + [""] * (col_count - len(r)) for r in head_raw]
    rows = [r + [""] * (col_count - len(r)) for r in body_raw]
    return head, rows, _infer_align(rows, col_count)


def _parse_table_body(body_str: str) -> tuple[list[list[str]], list[list[str]], str]:
    low = (body_str or "").lower()
    if "<table" in low or "<tr" in low:
        return parse_html_table(body_str)
    if "|" in (body_str or "") and "---" in (body_str or ""):
        return parse_markdown_table(body_str)
    return [], [], ""


# ---------- 三种 MinerU 输出转统一 content_list ----------

def structured_content_to_content_list(doc: dict) -> list[dict]:
    """把 MinerU 4.x structured_content.json (pages[] -> blocks[]) 转成统一条目列表。"""
    out: list[dict] = []
    for pg in doc.get("pages") or []:
        if not isinstance(pg, dict):
            continue
        p_idx = int(pg.get("page_idx", 0))
        for b in pg.get("blocks") or []:
            if not isinstance(b, dict):
                continue
            btype = str(b.get("type") or "").lower()
            bbox = b.get("bbox")
            content = b.get("content")
            if btype in _DISCARD_TYPES:
                continue
            if btype in ("doc_title", "paragraph_title", "title", "section_title"):
                lvl = int(b.get("level") or (1 if btype == "doc_title" else 2))
                txt = str(content or "").strip()
                if txt:
                    out.append({"type": "text", "text_level": lvl, "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype == "ref_text":
                txt = str(content or "").strip()
                if txt:
                    out.append({"type": "ref_text", "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype in ("text", "abstract", "list_item"):
                if isinstance(content, list):
                    txt = " ".join(
                        str(x.get("content") or x) if isinstance(x, dict) else str(x)
                        for x in content
                    ).strip()
                else:
                    txt = str(content or "").strip()
                if txt:
                    if (
                        b.get("continues_prev")
                        and out
                        and out[-1].get("page_idx") == p_idx
                        and out[-1].get("type") == "text"
                        and out[-1].get("text_level", 0) == 0
                    ):
                        prev_txt = out[-1]["text"]
                        out[-1]["text"] = (
                            (prev_txt[:-1] + txt)
                            if (prev_txt.endswith("-") and not prev_txt.endswith("--"))
                            else (prev_txt.rstrip() + " " + txt.lstrip())
                        )
                        continue
                    # 紧跟在无题注图表后面的独立 "Table N." / "Figure N." 段落合并为题注
                    if out and out[-1].get("page_idx") == p_idx and _CAP_NUM_RE.match(txt):
                        prev = out[-1]
                        if prev.get("type") == "table" and not _flatten_text_list(prev.get("table_caption")):
                            prev["table_caption"] = [txt]
                            continue
                        if prev.get("type") == "image" and not _flatten_text_list(prev.get("image_caption")):
                            prev["image_caption"] = [txt]
                            continue
                    item_out: dict = {"type": "text", "text_level": 0, "text": txt, "page_idx": p_idx, "bbox": bbox}
                    if b.get("continues_prev"):
                        item_out["continues_prev"] = True
                    out.append(item_out)
            elif btype in ("image", "figure", "chart"):
                out.append({
                    "type": "image",
                    "image_caption": b.get("captions") or [],
                    "image_footnote": b.get("footnotes") or [],
                    "page_idx": p_idx,
                    "bbox": bbox,
                })
            elif btype == "table":
                out.append({
                    "type": "table",
                    "table_caption": b.get("captions") or [],
                    "table_footnote": b.get("footnotes") or [],
                    "table_body": str(content or ""),
                    "page_idx": p_idx,
                    "bbox": bbox,
                })
            elif btype in ("equation", "interline_equation", "formula", "display_formula"):
                txt = str(content or "").strip()
                if txt:
                    out.append({"type": "interline_equation", "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype == "page_footnote":
                txt = str(content or "").strip()
                if txt:
                    out.append({"type": "page_footnote", "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype == "list":
                items = content if isinstance(content, list) else (b.get("items") or [])
                out.append({
                    "type": "list",
                    "list_items": items,
                    "sub_type": b.get("sub_type", ""),
                    "page_idx": p_idx,
                    "bbox": bbox,
                })
            elif btype in ("code", "algorithm"):
                out.append({
                    "type": "code",
                    "code_body": str(content or ""),
                    "code_caption": b.get("captions") or [],
                    "page_idx": p_idx,
                    "bbox": bbox,
                })
    return out


def _middle_lines_text(block: dict) -> str:
    parts: list[str] = []
    for line in block.get("lines") or []:
        if not isinstance(line, dict):
            continue
        segs: list[str] = []
        for span in line.get("spans") or []:
            if not isinstance(span, dict):
                continue
            st = str(span.get("type") or "").lower()
            txt = str(span.get("content") or "")
            if not txt:
                continue
            segs.append(f"${txt}$" if st == "inline_equation" else txt)
        line_str = " ".join(segs).strip()
        if line_str:
            parts.append(line_str)
    return " ".join(parts).strip()


def _middle_bbox(bbox, page_size) -> list[float] | None:
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return None
    if isinstance(page_size, (list, tuple)) and len(page_size) == 2 and page_size[0] and page_size[1]:
        pw, ph = float(page_size[0]), float(page_size[1])
        return [
            round(float(bbox[0]) * 1000.0 / pw, 2),
            round(float(bbox[1]) * 1000.0 / ph, 2),
            round(float(bbox[2]) * 1000.0 / pw, 2),
            round(float(bbox[3]) * 1000.0 / ph, 2),
        ]
    return [float(v) for v in bbox]


def middle_json_to_content_list(data: dict) -> list[dict]:
    """把旧版 MinerU Middle JSON (pdf_info) 转成统一条目列表。"""
    out: list[dict] = []
    for pg in data.get("pdf_info") or []:
        if not isinstance(pg, dict):
            continue
        p_idx = int(pg.get("page_idx", 0))
        psize = pg.get("page_size")
        blocks = pg.get("para_blocks") or pg.get("preproc_blocks") or []
        for b in blocks:
            if not isinstance(b, dict):
                continue
            btype = str(b.get("type") or "").lower()
            bbox = _middle_bbox(b.get("bbox"), psize)
            if btype in _DISCARD_TYPES:
                continue
            if btype == "title":
                txt = _middle_lines_text(b)
                if txt:
                    out.append({"type": "text", "text_level": int(b.get("level") or 1), "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype == "ref_text":
                txt = _middle_lines_text(b)
                if txt:
                    out.append({"type": "ref_text", "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype in ("text", "list_item"):
                txt = _middle_lines_text(b)
                if txt:
                    out.append({"type": "text", "text_level": 0, "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype == "list":
                sub_items = [_middle_lines_text(sub) for sub in (b.get("blocks") or []) if isinstance(sub, dict)]
                sub_items = [s for s in sub_items if s]
                if not sub_items:
                    txt = _middle_lines_text(b)
                    if txt:
                        sub_items = [txt]
                if sub_items:
                    out.append({"type": "list", "list_items": sub_items, "sub_type": b.get("sub_type", ""), "page_idx": p_idx, "bbox": bbox})
            elif btype == "interline_equation":
                txt = _middle_lines_text(b)
                if not txt:
                    spans = [str(sp.get("content") or "") for ln in (b.get("lines") or []) for sp in (ln.get("spans") or [])]
                    txt = " ".join(s for s in spans if s).strip()
                if txt:
                    out.append({"type": "interline_equation", "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype == "table":
                sub_blocks = b.get("blocks") or []
                cap, foot, body_html = [], [], ""
                body_bbox = bbox
                for sb in sub_blocks:
                    if not isinstance(sb, dict):
                        continue
                    sbt = str(sb.get("type") or "").lower()
                    if sbt == "table_caption":
                        t = _middle_lines_text(sb)
                        if t:
                            cap.append(t)
                    elif sbt == "table_footnote":
                        t = _middle_lines_text(sb)
                        if t:
                            foot.append(t)
                    elif sbt == "table_body":
                        body_bbox = _middle_bbox(sb.get("bbox"), psize) or body_bbox
                        for ln in sb.get("lines") or []:
                            for sp in ln.get("spans") or []:
                                if sp.get("html"):
                                    body_html = str(sp["html"])
                out.append({
                    "type": "table",
                    "table_caption": cap,
                    "table_footnote": foot,
                    "table_body": body_html,
                    "page_idx": p_idx,
                    "bbox": body_bbox,
                })
            elif btype == "image":
                sub_blocks = b.get("blocks") or []
                cap, foot = [], []
                body_bbox = bbox
                for sb in sub_blocks:
                    if not isinstance(sb, dict):
                        continue
                    sbt = str(sb.get("type") or "").lower()
                    if sbt == "image_caption":
                        t = _middle_lines_text(sb)
                        if t:
                            cap.append(t)
                    elif sbt == "image_footnote":
                        t = _middle_lines_text(sb)
                        if t:
                            foot.append(t)
                    elif sbt == "image_body":
                        body_bbox = _middle_bbox(sb.get("bbox"), psize) or body_bbox
                out.append({"type": "image", "image_caption": cap, "image_footnote": foot, "page_idx": p_idx, "bbox": body_bbox})
            elif btype == "page_footnote":
                txt = _middle_lines_text(b)
                if txt:
                    out.append({"type": "page_footnote", "text": txt, "page_idx": p_idx, "bbox": bbox})
            elif btype == "code":
                sub_blocks = b.get("blocks") or []
                cap, body = [], ""
                for sb in sub_blocks:
                    if not isinstance(sb, dict):
                        continue
                    sbt = str(sb.get("type") or "").lower()
                    if sbt == "code_caption":
                        t = _middle_lines_text(sb)
                        if t:
                            cap.append(t)
                    elif sbt == "code_body":
                        body = "\n".join(str(sp.get("content") or "") for ln in (sb.get("lines") or []) for sp in (ln.get("spans") or []))
                if not body:
                    body = _middle_lines_text(b)
                if body:
                    out.append({"type": "code", "code_caption": cap, "code_body": body, "page_idx": p_idx, "bbox": bbox})
    return out


def extract_zip_content_list(zip_bytes: bytes) -> list[dict]:
    """从 MinerU 返回的 zip 中提取统一条目列表；4.x 以 structured_content.json 为准。"""
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        znames = zf.namelist()
        # MinerU 4.x 结果 zip 里优先读 structured_content.json
        sc_hit = next((n for n in znames if n.endswith("structured_content.json")), None)
        if sc_hit:
            payload = json.loads(zf.read(sc_hit).decode("utf-8", errors="replace"))
            if isinstance(payload, dict) and isinstance(payload.get("pages"), list):
                return structured_content_to_content_list(payload)
        # 2.x/3.x zip 里的 content_list.json
        names = [n for n in znames if n.endswith("_content_list.json") and not n.endswith("_content_list_v2.json")]
        if not names:
            names = [n for n in znames if n.endswith("content_list.json")]
        if names:
            data = json.loads(zf.read(names[0]).decode("utf-8", errors="replace"))
            if not isinstance(data, list):
                raise ParseFormatError(tr("MinerU content_list.json 格式异常"))
            return data
        # 兜底尝试旧版 middle_json.json (pdf_info)
        mj_hit = next((n for n in znames if n.endswith("middle_json.json")), None)
        if mj_hit:
            payload = json.loads(zf.read(mj_hit).decode("utf-8", errors="replace"))
            if isinstance(payload, dict) and isinstance(payload.get("pdf_info"), list):
                return middle_json_to_content_list(payload)
            if isinstance(payload, dict) and isinstance(payload.get("pages"), list):
                return structured_content_to_content_list(payload)
        raise ParseFormatError(tr("MinerU 压缩包内找不到解析结果"))


def extract_json_content_list(resp: object) -> list[dict]:
    """从 MinerU 返回的 JSON 对象（/file_parse 或直返 JSON）提取统一条目列表。"""
    if isinstance(resp, list):
        return resp
    if not isinstance(resp, dict):
        raise ParseFormatError(tr("MinerU 返回格式异常"))
    if isinstance(resp.get("pages"), list):
        return structured_content_to_content_list(resp)
    if isinstance(resp.get("pdf_info"), list):
        return middle_json_to_content_list(resp)
    cl = resp.get("content_list")
    if isinstance(cl, str):
        cl = json.loads(cl)
    if isinstance(cl, list):
        return cl
    results = resp.get("results")
    if isinstance(results, dict):
        for val in results.values():
            if not isinstance(val, dict):
                continue
            item_cl = val.get("content_list")
            if isinstance(item_cl, str):
                item_cl = json.loads(item_cl)
            if isinstance(item_cl, list):
                return item_cl
            mj = val.get("middle_json")
            if isinstance(mj, str):
                try:
                    mj = json.loads(mj)
                except ValueError:
                    mj = None
            if isinstance(mj, dict) and isinstance(mj.get("pdf_info"), list):
                return middle_json_to_content_list(mj)
    raise ParseFormatError(tr("MinerU 返回中找不到解析条目"))


# ---------- 坐标、题注与浮动体对齐 ----------

def _normalize_bbox(bbox, page_w: float | None = None, page_h: float | None = None) -> list[float] | None:
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return None
    try:
        x0, y0, x1, y1 = [float(v) for v in bbox]
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(v) for v in (x0, y0, x1, y1)):
        return None
    hi = max(abs(x0), abs(y0), abs(x1), abs(y1))
    if hi <= 1.05:
        coords = [x0, y0, x1, y1]
    elif hi <= 1000.5:
        coords = [x0 / 1000.0, y0 / 1000.0, x1 / 1000.0, y1 / 1000.0]
    elif page_w and page_h and page_w > 0 and page_h > 0:
        coords = [x0 / page_w, y0 / page_h, x1 / page_w, y1 / page_h]
    else:
        coords = [x0 / 1000.0, y0 / 1000.0, x1 / 1000.0, y1 / 1000.0]
    return figure_box(coords)


def _strip_tex_delimiters(tex: str) -> tuple[str, str]:
    s = tex.strip()
    if s.startswith("$$") and s.endswith("$$") and len(s) >= 4:
        s = s[2:-2].strip()
    elif s.startswith("\\[") and s.endswith("\\]") and len(s) >= 4:
        s = s[2:-2].strip()
    elif s.startswith("$") and s.endswith("$") and len(s) >= 2:
        s = s[1:-1].strip()
    tag = ""
    m = _EQ_TAG_RE.search(s)
    if m:
        tag = (m.group(1) or m.group(2) or "").strip()
        s = s[:m.start()].strip()
    return s, tag


def _split_heading_num(text: str) -> tuple[str, str]:
    m = _NUM_HEAD_RE.match(text)
    if not m:
        return "", text.strip()
    return m.group(1).rstrip("."), m.group(2).strip()


def _cap_num(caption: str) -> str:
    m = _CAP_NUM_RE.match(caption or "")
    return m.group(1) if m else ""


def _unique_id(prefix: str, taken: set[str]) -> str:
    if prefix not in taken:
        taken.add(prefix)
        return prefix
    i = 2
    while f"{prefix}-{i}" in taken:
        i += 1
    ident = f"{prefix}-{i}"
    taken.add(ident)
    return ident


def _has_text_to_lose(ws: Workspace, page_n: int) -> bool:
    txt_file = ws.root / "extract" / f"page-{page_n:03d}.txt"
    if not txt_file.is_file():
        return False
    letters = re.sub(r"[^A-Za-z0-9]", "", txt_file.read_text(encoding="utf-8", errors="replace"))
    return len(letters) >= 40


def _caption_kind(text: str) -> str | None:
    if _FIG_CAP_RE.match(text or ""):
        return "figure"
    if _TAB_CAP_RE.match(text or ""):
        return "table"
    return None


def _overlap_1d(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def reconcile_page_floats(items: list[dict], pw: float | None, ph: float | None) -> list[dict]:
    """修正 MinerU 跨类型/打包题注、合并拆开的子图，并按坐标框重配对。"""
    work = [dict(it) if isinstance(it, dict) else it for it in items]

    def _norm(raw_box):
        return _normalize_bbox(raw_box, pw, ph)

    def _cap_entries(val) -> list[tuple[str | None, list[float] | None, str]]:
        out: list[tuple[str | None, list[float] | None, str]] = []
        seq = val if isinstance(val, list) else ([val] if val else [])
        for x in seq:
            if isinstance(x, dict):
                txt = str(x.get("content") or x.get("text") or "").strip()
                cbox = _norm(x.get("bbox"))
            else:
                txt = str(x or "").strip()
                cbox = None
            if txt:
                out.append((_caption_kind(txt), cbox, txt))
        return out

    # 1. 合并相邻被拆成两块的子图（并排或同栏上下紧邻）
    merged: list[dict] = []
    for it in work:
        if not isinstance(it, dict):
            merged.append(it)
            continue
        itype = str(it.get("type") or "").lower()
        if itype in ("image", "figure") and merged and str(merged[-1].get("type") or "").lower() in ("image", "figure"):
            prev = merged[-1]
            p_caps = _cap_entries(prev.get("image_caption") or prev.get("img_caption") or prev.get("caption"))
            c_caps = _cap_entries(it.get("image_caption") or it.get("img_caption") or it.get("caption"))
            p_has_num = any(k == "figure" for k, _, _ in p_caps)
            c_has_num = any(k == "figure" for k, _, _ in c_caps)
            pb, cb = _norm(prev.get("bbox")), _norm(it.get("bbox"))
            if not p_has_num and c_has_num and pb and cb:
                y_ov = _overlap_1d(pb[1], pb[3], cb[1], cb[3])
                x_ov = _overlap_1d(pb[0], pb[2], cb[0], cb[2])
                min_h = max(1e-4, min(pb[3] - pb[1], cb[3] - cb[1]))
                min_w = max(1e-4, min(pb[2] - pb[0], cb[2] - cb[0]))
                h_gap = max(cb[0] - pb[2], pb[0] - cb[2], 0.0)
                v_gap = cb[1] - pb[3]
                side_by_side = y_ov >= 0.4 * min_h and h_gap <= 0.12
                stacked = x_ov >= 0.5 * min_w and -0.02 <= v_gap <= 0.12
                if side_by_side or stacked:
                    prev["bbox"] = [min(pb[0], cb[0]), min(pb[1], cb[1]), max(pb[2], cb[2]), max(pb[3], cb[3])]
                    numbered_only = [{"bbox": box, "content": txt} if box else txt for k, box, txt in c_caps if k == "figure"]
                    prev["image_caption"] = numbered_only or (it.get("image_caption") or it.get("img_caption") or it.get("caption") or [])
                    prev.pop("img_caption", None)
                    prev["image_footnote"] = (prev.get("image_footnote") or []) + (it.get("image_footnote") or it.get("img_footnote") or [])
                    continue
        merged.append(it)

    # 2. 拆出挂错类型、多条打包或散落为正文的带编号题注，按图/表各自最优匹配
    float_idxs: dict[str, list[int]] = {"figure": [], "table": []}
    pool: dict[str, list[tuple[int, list[float] | None, str]]] = {"figure": [], "table": []}
    drop_text_idxs: set[int] = set()

    for idx, it in enumerate(merged):
        if not isinstance(it, dict):
            continue
        itype = str(it.get("type") or "").lower()
        if itype in ("image", "figure"):
            fkind = "figure"
            raw_caps = it.get("image_caption") or it.get("img_caption") or it.get("caption")
        elif itype == "table":
            fkind = "table"
            raw_caps = it.get("table_caption") or it.get("caption")
        elif itype == "text" and int(it.get("text_level") or 0) == 0:
            txt = clean_inline_html(" ".join(str(it.get("text") or "").split()).strip())
            ck = _caption_kind(txt)
            if ck:
                pool[ck].append((idx, _norm(it.get("bbox")), txt))
                drop_text_idxs.add(idx)
            continue
        else:
            continue

        float_idxs[fkind].append(idx)
        entries = _cap_entries(raw_caps)
        num_same = [e for e in entries if e[0] == fkind]
        wrong = [e for e in entries if e[0] and e[0] != fkind]
        if wrong or num_same:
            kept_unnumbered = [{"bbox": box, "content": txt} if box else txt for k, box, txt in entries if k is None]
            for k, box, txt in entries:
                if k in pool:
                    pool[k].append((idx, box, txt))
            if fkind == "figure":
                it["image_caption"] = kept_unnumbered
                it.pop("img_caption", None)
            else:
                it["table_caption"] = kept_unnumbered

    for fkind in ("figure", "table"):
        f_list = float_idxs[fkind]
        c_list = pool[fkind]
        if not f_list or not c_list:
            for src_idx, _, _ in c_list:
                drop_text_idxs.discard(src_idx)
            continue

        def _cost(fi: int, ci: int) -> float:
            fbox = _norm(merged[fi].get("bbox"))
            csrc_idx, cbox, _ = c_list[ci]
            if fbox and cbox:
                x_ov = _overlap_1d(fbox[0], fbox[2], cbox[0], cbox[2])
                min_w = max(1e-4, min(fbox[2] - fbox[0], cbox[2] - cbox[0]))
                col_pen = 0.0 if x_ov >= 0.25 * min_w else 1.5
                dy = max(cbox[1] - fbox[3], fbox[1] - cbox[3], 0.0)
                return col_pen + dy
            return 0.05 * abs(fi - csrc_idx)

        n_f, n_c = len(f_list), len(c_list)
        best_pairs: list[tuple[int, int]] = []
        if n_f <= 7 and n_c <= 7:
            best_score = float("inf")
            k = min(n_f, n_c)
            for f_sub in itertools.combinations(range(n_f), k):
                for c_perm in itertools.permutations(range(n_c), k):
                    sc = sum(_cost(f_list[fi], ci) for fi, ci in zip(f_sub, c_perm))
                    if sc < best_score:
                        best_score = sc
                        best_pairs = list(zip(f_sub, c_perm))
        else:
            edges = sorted((_cost(f_list[fi], ci), fi, ci) for fi in range(n_f) for ci in range(n_c))
            used_f, used_c = set(), set()
            for _, fi, ci in edges:
                if fi not in used_f and ci not in used_c:
                    used_f.add(fi)
                    used_c.add(ci)
                    best_pairs.append((fi, ci))

        for fi, ci in best_pairs:
            target_it = merged[f_list[fi]]
            _, cbox, ctxt = c_list[ci]
            fbox = _norm(target_it.get("bbox"))
            if fbox and cbox and cbox[3] <= fbox[1] + 0.01:
                target_it["_caption_pos"] = "above"
            cap_val = {"bbox": cbox, "content": ctxt} if cbox else ctxt
            if fkind == "figure":
                target_it["image_caption"] = list(target_it.get("image_caption") or []) + [cap_val]
            else:
                target_it["table_caption"] = list(target_it.get("table_caption") or []) + [cap_val]

        matched_c = {ci for _, ci in best_pairs}
        for ci, (src_idx, _, _) in enumerate(c_list):
            if ci not in matched_c:
                drop_text_idxs.discard(src_idx)

    return [it for i, it in enumerate(merged) if i not in drop_text_idxs]


# ---------- 参考文献条目解析 ----------

def parse_reference_entry(raw: str, page_n: int, require_prefix: bool = False) -> dict | None:
    """从单条参考文献文本拆出 {id, text, page}。require_prefix=True 时只收明确带编号前缀的条目。"""
    text = xrefs.plain(clean_inline_html(" ".join(str(raw or "").split()).strip())).strip()
    if not text:
        return None
    m = _REF_BRACKET_RE.match(text)
    if m:
        ref_id, body = m.group(1).strip(), m.group(2).strip()
        if body:
            return {"id": ref_id, "text": body, "page": page_n}
    m = _REF_NUM_RE.match(text)
    if m:
        ref_id = (m.group(1) or m.group(2) or "").strip()
        body = m.group(3).strip()
        if body and (not require_prefix or len(body) >= 15):
            return {"id": ref_id, "text": body, "page": page_n}
    if require_prefix:
        return None
    return {"id": "", "text": text, "page": page_n}


def _is_appendix_heading(text: str) -> bool:
    s = text.strip()
    if not s or len(s) > 140:
        return False
    return bool(_APPENDIX_HEADING_RE.match(s))


# ---------- 统一条目 -> 研墨块 ----------

def _fold_diacritics(text: str) -> str:
    """去掉拉丁字母重音并折叠 Ł/ł，便于标题和作者名比对。"""
    s = unicodedata.normalize("NFD", text)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return s.replace("Ł", "L").replace("ł", "l")


def _norm_compact(text: str) -> str:
    """只保留小写字母和十进制数字，忽略大小写、空白、标点与上标符号。"""
    plain = _fold_diacritics(xrefs.plain(str(text or "")))
    out: list[str] = []
    for ch in plain:
        cat = unicodedata.category(ch)
        if cat.startswith("L") or cat == "Nd":
            out.append(ch.lower())
    return "".join(out)


def _norm_words(text: str) -> str:
    """只保留小写字母和十进制数字，其余分隔成单空格。"""
    plain = _fold_diacritics(xrefs.plain(str(text or "")))
    out: list[str] = []
    prev_space = True
    for ch in plain:
        cat = unicodedata.category(ch)
        if cat.startswith("L") or cat == "Nd":
            out.append(ch.lower())
            prev_space = False
        elif not prev_space:
            out.append(" ")
            prev_space = True
    return "".join(out).strip()


def _word_count(text: str) -> int:
    """统计含字母或数字的词数，忽略孤立标点符号。"""
    return sum(1 for tok in str(text or "").split() if any(ch.isalnum() for ch in tok))


def _author_match_terms(authors_raw: object) -> list[str]:
    """从 meta.authors 提取用于第 1 页过滤的作者全名与 3 个字母以上的姓。"""
    if not authors_raw:
        return []
    raw_list: list[str] = []
    if isinstance(authors_raw, list):
        for x in authors_raw:
            s = str(x or "").strip()
            if s:
                raw_list.extend(_AUTHOR_SPLIT_RE.split(s))
    else:
        raw_list = _AUTHOR_SPLIT_RE.split(str(authors_raw))

    terms: list[str] = []
    seen: set[str] = set()
    for part in raw_list:
        name = re.sub(r"\bet\s+al\.?", "", part, flags=re.I)
        name = _FOOT_SYM_RE.sub(" ", name)
        name = " ".join(name.replace("*", " ").split()).strip(" .,:;()")
        if not name:
            continue
        folded_full = " ".join(_fold_diacritics(name).lower().split())
        if sum(1 for ch in folded_full if unicodedata.category(ch).startswith("L")) >= 2 and folded_full not in seen:
            seen.add(folded_full)
            terms.append(folded_full)
        tokens = [t.strip(".,:;()\"'") for t in name.split() if t.strip(".,:;()\"'")]
        while len(tokens) > 1 and _fold_diacritics(tokens[-1]).lower().rstrip(".") in _AUTHOR_SUFFIXES:
            tokens.pop()
        if len(tokens) >= 2:
            surname = _fold_diacritics(tokens[-1]).lower()
            if sum(1 for ch in surname if unicodedata.category(ch).startswith("L")) >= 3 and surname not in seen:
                seen.add(surname)
                terms.append(surname)
    return terms


def _matches_author(text: str, terms: list[str]) -> bool:
    """判断段落文本是否包含任一作者全名或姓氏。"""
    if not terms:
        return False
    plain = _fold_diacritics(xrefs.plain(text))
    plain = _FOOT_SYM_RE.sub(" ", plain)
    plain = " ".join(plain.replace("*", " ").split()).lower()
    if not plain:
        return False
    for term in terms:
        if any("a" <= ch <= "z" for ch in term):
            if re.search(r"(?<![a-z])" + re.escape(term) + r"(?![a-z])", plain):
                return True
        elif term in plain:
            return True
    return False


def _strip_page1_frontmatter(
    page_blocks: list[dict],
    paper_title: str,
    authors_raw: object,
) -> list[dict]:
    """去掉第 1 页首个非标题章节之前的论文标题块以及作者、邮箱段落。"""
    norm_title = _norm_compact(paper_title)
    author_terms = _author_match_terms(authors_raw)
    out: list[dict] = []
    in_front = True

    for blk in page_blocks:
        if not in_front:
            out.append(blk)
            continue
        btype = blk.get("type")
        if btype == "references":
            in_front = False
            out.append(blk)
            continue
        if btype == "heading":
            en = str(blk.get("en") or "")
            num = str(blk.get("num") or "")
            full = f"{num} {en}".strip()
            if norm_title and (_norm_compact(en) == norm_title or _norm_compact(full) == norm_title):
                continue
            in_front = False
            out.append(blk)
            continue
        if btype == "para" and not blk.get("role"):
            en = str(blk.get("en") or "")
            if _EMAIL_RE.search(en):
                continue
            if len(en) <= 300 and _matches_author(en, author_terms):
                continue
        out.append(blk)
    return out


def _split_caption_prefix(raw_caps) -> tuple[str, str]:
    """从图、表题注里切出 Figure/Fig./Table N 之前的前缀和真正的题注正文。"""
    if isinstance(raw_caps, list):
        seq = raw_caps
    elif raw_caps:
        seq = [raw_caps]
    else:
        return "", ""

    parts: list[str] = []
    for x in seq:
        if isinstance(x, dict):
            s = str(x.get("content") or x.get("text") or "").strip()
        else:
            s = str(x or "").strip()
        s = clean_inline_html(" ".join(s.split()).strip())
        if s:
            parts.append(s)
    if not parts:
        return "", ""
    if _CAP_START_RE.match(parts[0]):
        return "", " ".join(parts).strip()

    for idx in range(1, len(parts)):
        if _CAP_START_RE.match(parts[idx]):
            return " ".join(parts[:idx]).strip(), " ".join(parts[idx:]).strip()

    full = " ".join(parts).strip()
    m = _CAP_MID_RE.search(full)
    if m and m.start(1) > 0:
        return full[:m.start(1)].strip(), full[m.start(1):].strip()
    return "", full


def _find_text_layer_heading(ws: Workspace, page_n: int, prefix: str) -> str | None:
    """在 extract/page-NNN.txt 中找规范化后是题注前缀开头的标题行。"""
    txt_file = ws.root / "extract" / f"page-{page_n:03d}.txt"
    if not txt_file.is_file():
        return None
    norm_prefix = _norm_words(prefix)
    compact_prefix = _norm_compact(prefix)
    if not norm_prefix:
        return None

    best_word: tuple[int, str] | None = None
    best_compact: tuple[int, str] | None = None
    for raw_line in txt_file.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw_line.strip()
        if not line or len(line) > 80 or _word_count(line) < 2:
            continue
        norm_line = _norm_words(line)
        if norm_line and norm_prefix.startswith(norm_line):
            rest = norm_prefix[len(norm_line):]
            last_word = norm_line.rsplit(" ", 1)[-1]
            if not rest or rest.startswith(" ") or len(last_word) >= 3:
                if best_word is None or len(norm_line) > best_word[0]:
                    best_word = (len(norm_line), line)
        compact_line = _norm_compact(line)
        if len(compact_line) >= 8 and compact_prefix.startswith(compact_line):
            if best_compact is None or len(compact_line) > best_compact[0]:
                best_compact = (len(compact_line), line)
    if best_word is not None:
        return best_word[1]
    if best_compact is not None:
        return best_compact[1]
    return None


def _page_has_heading(page_blocks: list[dict], items: list[dict], title: str) -> bool:
    """判断当前页是否已有同样文字的标题块或标题条目。"""
    target = _norm_compact(title)
    if not target:
        return False
    for b in page_blocks:
        if b.get("type") != "heading":
            continue
        en = str(b.get("en") or "")
        full = f"{b.get('num') or ''} {en}".strip()
        if _norm_compact(en) == target or _norm_compact(full) == target:
            return True
    for it in items:
        if not isinstance(it, dict) or str(it.get("type") or "").lower() != "text":
            continue
        try:
            lvl = int(it.get("text_level") or 0)
        except (TypeError, ValueError):
            lvl = 0
        if lvl <= 0:
            continue
        raw = clean_inline_html(" ".join(str(it.get("text") or "").split()).strip())
        _, cleaned = _split_heading_num(raw)
        if _norm_compact(raw) == target or _norm_compact(cleaned) == target:
            return True
    return False


def _emit_caption_prefix(
    ws: Workspace,
    page_n: int,
    prefix: str,
    page_blocks: list[dict],
    items: list[dict],
    seq: dict[str, int],
    taken: set[str],
) -> None:
    """把图、表题注前切出的前缀按文字层匹配结果插成标题块、普通段落或丢弃。"""
    matched = _find_text_layer_heading(ws, page_n, prefix)
    if matched:
        if not _page_has_heading(page_blocks, items, matched):
            seq["heading"] += 1
            bid = _unique_id(f"s-p{page_n}-{seq['heading']}", taken)
            page_blocks.append({"id": bid, "type": "heading", "page": page_n, "level": 1, "num": "", "en": matched})
        return
    if _word_count(prefix) >= 4:
        seq["para"] += 1
        bid = _unique_id(f"p{page_n}-{seq['para']}", taken)
        page_blocks.append({"id": bid, "type": "para", "page": page_n, "en": prefix})


def _merge_bullet_paras(
    page_blocks: list[dict],
    page_n: int,
    seq: dict[str, int],
    taken: set[str],
) -> list[dict]:
    """把同页连续多条以项目符号开头的普通段落合成一个无序列表块；只有一条时不合。"""
    out: list[dict] = []
    run: list[tuple[dict, str]] = []

    def _flush() -> None:
        if not run:
            return
        if len(run) >= 2:
            seq["list"] += 1
            bid = _unique_id(f"p{page_n}-l{seq['list']}", taken)
            out.append({
                "id": bid,
                "type": "list",
                "page": page_n,
                "ordered": False,
                "items": [{"en": body} for _, body in run],
            })
        else:
            out.append(run[0][0])
        run.clear()

    for blk in page_blocks:
        if blk.get("type") == "para" and not blk.get("role"):
            en = str(blk.get("en") or "")
            m = _BULLET_PARA_RE.match(en)
            if m and m.group(1).strip():
                run.append((blk, m.group(1).strip()))
                continue
        _flush()
        out.append(blk)
    _flush()
    return out


def _is_float_or_note(blk: dict) -> bool:
    """判断块是否为图、表或脚注、表注（跨页段落拼接时跳过）。"""
    btype = blk.get("type")
    if btype in ("figure", "table"):
        return True
    return btype == "para" and blk.get("role") in ("footnote", "table_note")


def _ends_sentence(text: str) -> bool:
    """判断英文段尾去掉引号、括号、脚注标记后是否以句末标点结束。"""
    s = text.rstrip()
    while s:
        nxt = _TRAIL_FOOT_RE.sub("", s).rstrip()
        nxt = _TRAIL_WRAP_RE.sub("", nxt).rstrip()
        if nxt == s:
            break
        s = nxt
    if not s:
        return True
    return s[-1] in ".?!:。！？："


def _starts_lowercase(text: str) -> bool:
    """判断文本是否以小写字母开头。"""
    s = text.lstrip()
    return bool(s and s[0].islower())


def _is_hyphen_break(text: str) -> bool:
    """判断段尾是否为英文连字符断词。"""
    return len(text) >= 2 and text[-1] in ("-", "\u00ad") and not text.endswith("--") and text[-2].isalpha()


def _join_cross_page_paras(blocks: list[dict], ok_pages: list[int]) -> list[dict]:
    """把本次处理的相邻页之间被分页、图或脚注隔断的续写段落拼回一段。"""
    ok_set = set(ok_pages)
    if len(ok_set) < 2:
        return blocks
    work = list(blocks)
    for page_n in sorted(ok_set, reverse=True):
        if (page_n + 1) not in ok_set:
            continue
        p_idx: int | None = None
        for i in range(len(work) - 1, -1, -1):
            if work[i].get("page") != page_n:
                continue
            if _is_float_or_note(work[i]):
                continue
            p_idx = i
            break
        c_idx: int | None = None
        for i, blk in enumerate(work):
            if blk.get("page") != page_n + 1:
                continue
            if _is_float_or_note(blk):
                continue
            c_idx = i
            break
        if p_idx is None or c_idx is None:
            continue
        p_blk, c_blk = work[p_idx], work[c_idx]
        if p_blk.get("type") != "para" or c_blk.get("type") != "para":
            continue
        p_role = p_blk.get("role") or ""
        c_role = c_blk.get("role") or ""
        if p_role not in ("", "abstract") or p_role != c_role:
            continue
        p_en = str(p_blk.get("en") or "").rstrip()
        c_en = str(c_blk.get("en") or "").lstrip()
        if not p_en or not c_en:
            continue
        if p_en.endswith("```") or c_en.startswith("```"):
            continue
        if _ends_sentence(p_en) and not _starts_lowercase(c_en):
            continue
        if _is_hyphen_break(p_en) and _starts_lowercase(c_en):
            p_blk["en"] = p_en[:-1] + c_en
        else:
            p_blk["en"] = p_en + " " + c_en
        del work[c_idx]
    return work


def build_blocks(
    ws: Workspace,
    by_page: dict[int, list[dict]],
    pages: list[int],
) -> tuple[list[int], dict]:
    """把按页分好的 MinerU 条目转换成研墨的 en_only 块和参考文献，返回 (ok_pages, data)。"""
    paper = ws.load("paper") or {}
    dims = {
        p.get("n"): (p.get("w"), p.get("h"))
        for p in (paper.get("meta") or {}).get("pages", [])
        if isinstance(p, dict)
    }
    taken = {
        b.get("id")
        for b in paper.get("blocks", [])
        if b.get("id") and b.get("page") not in set(pages)
    }
    has_existing_refs_block = any(
        b.get("type") == "references" and b.get("page") not in set(pages)
        for b in paper.get("blocks", [])
    )

    blocks: list[dict] = []
    references: list[dict] = []
    meta_out: dict[str, str] = {}
    ok_pages: list[int] = []
    emitted_refs_block = has_existing_refs_block
    in_refs = False

    for page_n in pages:
        items = by_page.get(page_n) or []
        if not items:
            continue
        pw, ph = dims.get(page_n, (None, None))
        items = reconcile_page_floats(items, pw, ph)
        page_blocks: list[dict] = []
        page_refs: list[dict] = []
        seq = {"para": 0, "heading": 0, "math": 0, "table": 0, "figure": 0, "list": 0}
        in_abstract = False
        first_l1_title = ""
        has_ref_text = any(isinstance(it, dict) and str(it.get("type") or "").lower() == "ref_text" for it in items)

        for item in items:
            if not isinstance(item, dict):
                continue
            itype = str(item.get("type") or "").lower()
            if itype in _DISCARD_TYPES:
                continue

            if itype == "ref_text":
                entry = parse_reference_entry(item.get("text") or "", page_n, require_prefix=False)
                if entry:
                    if not emitted_refs_block:
                        bid = _unique_id("refs", taken)
                        page_blocks.append({"id": bid, "type": "references", "page": page_n, "en": "References"})
                        emitted_refs_block = True
                    page_refs.append(entry)
                continue

            if itype == "text":
                raw_txt = clean_inline_html(" ".join(str(item.get("text") or "").split()).strip())
                if not raw_txt:
                    continue
                level_raw = item.get("text_level")
                try:
                    text_level = int(level_raw) if level_raw is not None else 0
                except (TypeError, ValueError):
                    text_level = 0

                if _REF_HEADING_RE.match(raw_txt):
                    in_abstract = False
                    in_refs = True
                    bid = _unique_id("refs", taken)
                    page_blocks.append({"id": bid, "type": "references", "page": page_n, "en": raw_txt})
                    emitted_refs_block = True
                    continue

                if text_level > 0:
                    if _is_appendix_heading(raw_txt):
                        in_refs = False
                    num, title_clean = _split_heading_num(raw_txt)
                    if title_clean.lower() == "abstract":
                        in_abstract = True
                        in_refs = False
                        seq["heading"] += 1
                        bid = _unique_id(f"s-p{page_n}-{seq['heading']}", taken)
                        page_blocks.append({"id": bid, "type": "heading", "page": page_n, "level": 1, "num": "", "en": "Abstract"})
                        continue
                    in_abstract = False
                    if page_n == 1 and text_level == 1 and not num:
                        if not first_l1_title:
                            first_l1_title = xrefs.plain(title_clean)
                        if not meta_out.get("title_en") and len(title_clean) >= 8:
                            meta_out["title_en"] = xrefs.plain(title_clean)
                    is_app = _is_appendix_heading(raw_txt)
                    lvl = 1 if (text_level == 1 or is_app) else 2
                    seq["heading"] += 1
                    base = f"s{num.replace('.', '-')}" if num else f"s-p{page_n}-{seq['heading']}"
                    bid = _unique_id(base, taken)
                    blk: dict = {"id": bid, "type": "heading", "page": page_n, "level": lvl, "num": num, "en": title_clean}
                    if is_app:
                        blk["appendix"] = True
                    page_blocks.append(blk)
                else:
                    # 旧版 MinerU 没有 ref_text 时，References 后带编号前缀的段落作为参考文献，拿不准的保守保留为普通段落
                    if in_refs and not has_ref_text:
                        entry = parse_reference_entry(raw_txt, page_n, require_prefix=True)
                        if entry:
                            page_refs.append(entry)
                            continue
                    seq["para"] += 1
                    bid = _unique_id(f"p{page_n}-{seq['para']}", taken)
                    blk = {"id": bid, "type": "para", "page": page_n, "en": raw_txt}
                    if in_abstract:
                        blk["role"] = "abstract"
                    elif item.get("continues_prev"):
                        blk["cont"] = True
                    page_blocks.append(blk)

            elif itype == "list":
                raw_items = item.get("list_items") or []
                if isinstance(raw_items, str):
                    raw_items = [ln.strip() for ln in raw_items.splitlines() if ln.strip()]
                if not isinstance(raw_items, list) or not raw_items:
                    txt = str(item.get("text") or "").strip()
                    raw_items = [ln.strip() for ln in txt.splitlines() if ln.strip()] if txt else []
                sub_type = str(item.get("sub_type") or "").lower()
                if sub_type == "ref_list" or (in_refs and not has_ref_text):
                    parsed_refs = [
                        e for raw_entry in raw_items
                        if (e := parse_reference_entry(str(raw_entry or ""), page_n, require_prefix=(sub_type != "ref_list")))
                    ]
                    if parsed_refs:
                        if not emitted_refs_block:
                            bid = _unique_id("refs", taken)
                            page_blocks.append({"id": bid, "type": "references", "page": page_n, "en": "References"})
                            emitted_refs_block = True
                        page_refs.extend(parsed_refs)
                        continue
                cleaned_items = []
                ordered = False
                for idx_it, entry in enumerate(raw_items):
                    s = " ".join(str(entry or "").split()).strip()
                    if not s:
                        continue
                    if idx_it == 0 and _LIST_ORDERED_RE.match(s):
                        ordered = True
                    s = clean_inline_html(_LIST_BULLET_RE.sub("", s, count=1).strip())
                    if s:
                        cleaned_items.append({"en": s})
                if not cleaned_items:
                    continue
                seq["list"] += 1
                bid = _unique_id(f"p{page_n}-l{seq['list']}", taken)
                page_blocks.append({"id": bid, "type": "list", "page": page_n, "ordered": ordered, "items": cleaned_items})

            elif itype in ("equation", "interline_equation"):
                tex, tag = _strip_tex_delimiters(str(item.get("text") or item.get("latex") or ""))
                if not tex:
                    continue
                seq["math"] += 1
                base = f"eq{tag}" if tag and re.match(r"^[A-Za-z0-9.]+$", tag) else f"eq-p{page_n}-{seq['math']}"
                bid = _unique_id(base, taken)
                blk = {"id": bid, "type": "math", "page": page_n, "tex": tex}
                if tag:
                    blk["tag"] = tag
                page_blocks.append(blk)

            elif itype == "table":
                seq["table"] += 1
                prefix, cap_en = _split_caption_prefix(item.get("table_caption") or item.get("caption") or [])
                num = _cap_num(cap_en)
                body_str = str(item.get("table_body") or item.get("html") or "")
                head, rows, align = _parse_table_body(body_str)
                box = _normalize_bbox(item.get("bbox"), pw, ph)
                if prefix and (head or rows or box):
                    _emit_caption_prefix(ws, page_n, prefix, page_blocks, items, seq, taken)
                if head or rows:
                    base = f"tab{num.replace('.', '-')}" if num else f"tab-p{page_n}-{seq['table']}"
                    bid = _unique_id(base, taken)
                    tab_blk: dict = {
                        "id": bid,
                        "type": "table",
                        "page": page_n,
                        "num": num,
                        "head": head,
                        "rows": rows,
                        "align": align,
                        "caption_en": cap_en,
                    }
                    if item.get("_caption_pos") == "above":
                        tab_blk["caption_pos"] = "above"
                    page_blocks.append(tab_blk)
                elif box:
                    # 表格没解析出行时保留截图块，避免丢内容
                    seq["figure"] += 1
                    bid = _unique_id(f"fig-p{page_n}-{seq['figure']}", taken)
                    fig_blk: dict = {
                        "id": bid,
                        "type": "figure",
                        "page": page_n,
                        "num": num,
                        "src": "",
                        "box": box,
                        "box_source": "mineru",
                        "caption_en": cap_en,
                    }
                    normalize_figure(fig_blk)
                    page_blocks.append(fig_blk)

                foot_txt = clean_inline_html(_flatten_text_list(item.get("table_footnote") or []))
                if foot_txt:
                    seq["para"] += 1
                    bid = _unique_id(f"p{page_n}-{seq['para']}", taken)
                    page_blocks.append({"id": bid, "type": "para", "page": page_n, "role": "table_note", "en": foot_txt})

            elif itype in ("image", "figure"):
                seq["figure"] += 1
                prefix, cap_en = _split_caption_prefix(
                    item.get("image_caption") or item.get("img_caption") or item.get("caption") or []
                )
                if prefix:
                    _emit_caption_prefix(ws, page_n, prefix, page_blocks, items, seq, taken)
                num = _cap_num(cap_en)
                box = _normalize_bbox(item.get("bbox"), pw, ph)
                base = f"fig{num.replace('.', '-')}" if num else f"fig-p{page_n}-{seq['figure']}"
                bid = _unique_id(base, taken)
                fig_blk = {"id": bid, "type": "figure", "page": page_n, "num": num, "src": "", "caption_en": cap_en}
                if item.get("_caption_pos") == "above":
                    fig_blk["caption_pos"] = "above"
                if box:
                    fig_blk["box"] = box
                    fig_blk["box_source"] = "mineru"
                normalize_figure(fig_blk)
                page_blocks.append(fig_blk)

                foot_txt = clean_inline_html(_flatten_text_list(item.get("image_footnote") or item.get("img_footnote") or []))
                if foot_txt:
                    seq["para"] += 1
                    fid = _unique_id(f"p{page_n}-{seq['para']}", taken)
                    page_blocks.append({"id": fid, "type": "para", "page": page_n, "role": "footnote", "en": foot_txt})

            elif itype == "page_footnote":
                raw_fn = " ".join(str(item.get("text") or "").split()).strip()
                if not raw_fn:
                    continue
                sup_m = _LEAD_FOOT_SUP_RE.match(raw_fn)
                if sup_m:
                    fnum = sup_m.group(1).strip()
                    body = clean_inline_html(sup_m.group(2).strip()) or raw_fn
                else:
                    clean_fn = clean_inline_html(raw_fn)
                    m = _FOOT_NUM_RE.match(clean_fn)
                    fnum = (m.group(1) or m.group(2) or "") if m else ""
                    body = (m.group(3) or clean_fn).strip() if m else clean_fn
                seq["para"] += 1
                bid = _unique_id(f"p{page_n}-{seq['para']}", taken)
                blk = {"id": bid, "type": "para", "page": page_n, "role": "footnote", "en": body or raw_fn}
                if fnum:
                    blk["num"] = fnum
                page_blocks.append(blk)

            elif itype == "code":
                raw_code = str(item.get("code_body") or item.get("text") or "").rstrip()
                if not raw_code:
                    continue
                if "&" in raw_code:
                    raw_code = html_lib.unescape(raw_code)
                code_lang = str(item.get("code_lang") or "").strip()
                m_fence = re.match(r"^(`{3,})([^\n`]*)\n([\s\S]*?)\n\1\s*$", raw_code.strip())
                if m_fence:
                    if not code_lang:
                        code_lang = m_fence.group(2).strip()
                    inner_body = m_fence.group(3).rstrip()
                else:
                    inner_body = raw_code
                fence = "````" if "```" in inner_body else "```"
                fenced = f"{fence}{code_lang}\n{inner_body}\n{fence}"
                cap_str = clean_inline_html(_flatten_text_list(item.get("code_caption") or []))
                en_code = f"{cap_str}\n\n{fenced}" if cap_str else fenced
                seq["para"] += 1
                bid = _unique_id(f"p{page_n}-{seq['para']}", taken)
                blk = {"id": bid, "type": "para", "page": page_n, "en": en_code}
                rm = _CODE_ROLE_RE.search(cap_str)
                if rm:
                    blk["role"] = "algorithm" if rm.group(1).lower() == "algorithm" else "listing"
                    blk["num"] = rm.group(2)
                page_blocks.append(blk)

        if page_n == 1:
            paper_meta = paper.get("meta") or {}
            paper_title = str(paper_meta.get("title_en") or "").strip() or meta_out.get("title_en") or first_l1_title
            page_blocks = _strip_page1_frontmatter(page_blocks, paper_title, paper_meta.get("authors"))
        page_blocks = _merge_bullet_paras(page_blocks, page_n, seq, taken)

        if not page_blocks and not page_refs and _has_text_to_lose(ws, page_n):
            log.warning("MinerU 第 %s 页未产出有效块，留给内置流程处理", page_n)
            continue

        blocks.extend(page_blocks)
        references.extend(page_refs)
        ok_pages.append(page_n)

    blocks = _join_cross_page_paras(blocks, ok_pages)

    out: dict = {"blocks": blocks, "references": references}
    if meta_out:
        out["meta"] = meta_out
    return ok_pages, out
