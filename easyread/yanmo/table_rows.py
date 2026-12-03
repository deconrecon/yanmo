"""研墨：表格行少格的检查。

表格块没有合并单元格：原表跨行合并的格（几行共用的分组名之类）要在其余行用空字符串占位。
模型常把这些行少写一格，阅读页按顺序排格，这一行后面的格就整体往前挪了一列。
翻译后的检查（translate._problems）先自己补（pad）：别的行有满格、这一行只少一格的，
多半是最左边的分组列跨行合并，在行首补 ""。实测 Qwen3.8-27B 照提示补也常补错列，这种情况不再问模型。
剩下的（少两格以上、或没有一行是满格）交给模型补占位（batch_repair）；
修正结果过 repair_guard 时，只多出格、原有内容按顺序都在的行不算丢内容（padded）。
"""
from __future__ import annotations

SHOWN = 8  # 报给模型的行号最多列几个


def _short_rows(b: dict) -> tuple[list[int], int]:
    rows, head = b.get("rows"), b.get("head")
    if not isinstance(rows, list) or not rows or not all(isinstance(r, list) for r in rows):
        return [], 0
    last = head[-1] if isinstance(head, list) and head and isinstance(head[-1], list) else []
    width = max([len(last)] + [len(r) for r in rows])
    # 只有一格的行是分组标题或表注，本来就只占第一列，不算
    return [i + 1 for i, r in enumerate(rows) if 1 < len(r) < width], width


def pad(blocks) -> int:
    """只少一格、表里另有满格的行，在行首补一个空字符串（左边分组列跨行合并）。原地改，返回补了几行。
    每行都少格时不补：也可能是模型漏了整列空的最后一列，行首补反倒全错位。"""
    n = 0
    for b in blocks or []:
        if not isinstance(b, dict) or b.get("type") != "table":
            continue
        short, width = _short_rows(b)
        if not short or not any(len(r) == width for r in b["rows"]):
            continue
        for i in short:
            if len(b["rows"][i - 1]) == width - 1:
                b["rows"][i - 1] = [""] + b["rows"][i - 1]
                n += 1
    return n


def problems(blocks) -> list[str]:
    out = []
    for b in blocks or []:
        if not isinstance(b, dict) or b.get("type") != "table":
            continue
        short, width = _short_rows(b)
        if not short:
            continue
        shown = "、".join(map(str, short[:SHOWN])) + (f" 等 {len(short)} 行" if len(short) > SHOWN else " 行")
        out.append(f"{b.get('id')}：表格第 {shown}比别的行少格（应为 {width} 格），阅读页会错列。"  # i18n-ok 交给模型修正的问题清单
                   f"原表跨行合并的格（如几行共用的分组名）要在没写它的行的同一列用空字符串 \"\" 占位，让每行都是 {width} 格。"
                   "补之前先对照表头，看每一格的内容属于哪一列，\"\" 补在缺的那一列：多半是最左边的分组列跨行合并，这时在行首补。"
                   "已有的格不改内容、不换顺序")
    return out


def padded(original, repaired) -> bool:
    """修正时表格的一行只多出了格（补的占位或重复写的分组名），原来有字的格都还在、顺序不变。"""
    if not (isinstance(original, list) and isinstance(repaired, list) and len(repaired) > len(original)):
        return False
    if not all(isinstance(c, str) for c in original + repaired):
        return False
    left = iter([c.strip() for c in repaired if c.strip()])
    return all(any(c == r for r in left) for c in [c.strip() for c in original if c.strip()])
