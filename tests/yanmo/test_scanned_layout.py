"""研墨：扫描件（整页无文字层定位）不再在 layout.json 里生成错误的 between 框。

python -m unittest tests.yanmo.test_scanned_layout
"""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from easyread.library.store import write_json_atomic
from easyread.pdf import pdfwork


def _make_chars(lines: list[tuple[str, float, float]]) -> list[list]:
    """按 page-NNN.chars.json 真实格式生成字符坐标列表：[char, x0, y0, x1, y1]。"""
    chars = []
    for text, x, y in lines:
        for i, ch in enumerate(text):
            x0 = round(x + i * 0.008, 4)
            x1 = round(x0 + 0.007, 4)
            chars.append([ch, x0, round(y, 4), x1, round(y + 0.018, 4)])
    return chars


class ScannedLayoutTest(unittest.TestCase):
    def test_scanned_page_has_no_between_boxes_and_keeps_manual_figure(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "extract").mkdir()
            # 扫描页：chars.json 存在但为空列表
            (root / "extract" / "page-001.chars.json").write_text("[]", encoding="utf-8")
            fig_box = [0.15, 0.25, 0.85, 0.55]
            tab_box = [0.12, 0.60, 0.88, 0.78]
            write_json_atomic(root / "paper.json", {
                "blocks": [
                    {"id": "s1", "type": "heading", "page": 1, "num": "1", "en": "Introduction"},
                    {"id": "p1", "type": "para", "page": 1, "en": "Scanned first paragraph without embedded text layer."},
                    {"id": "eq1", "type": "math", "page": 1, "tex": "E = mc^2"},
                    {"id": "fig1", "type": "figure", "page": 1, "box": fig_box, "box_source": "mineru", "caption_en": "Figure 1: Overview."},
                    {"id": "tab1", "type": "table", "page": 1, "box": tab_box, "caption_en": "Table 1: Summary."},
                    {"id": "p2", "type": "para", "page": 1, "en": "Scanned second paragraph on the same page."},
                ],
            })

            layout = pdfwork.locate(root)

            for bid in ("s1", "p1", "eq1", "p2"):
                self.assertNotIn(bid, layout, f"扫描页的 {bid} 不应生成估框")
            self.assertEqual(layout["fig1"], {"page": 1, "box": fig_box, "src": "manual"})
            self.assertEqual(layout["tab1"], {"page": 1, "box": tab_box, "src": "manual"})
            self.assertEqual((root / "extract" / "locate.version").read_text(encoding="utf-8").strip(), pdfwork.LOCATE_VERSION)

    def test_text_layer_page_still_estimates_formula_box(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "extract").mkdir()
            p1_en = "First paragraph printed clearly in the upper part of the page with real text."
            p2_en = "Second paragraph printed clearly in the lower part of the page below the formula."
            chars = _make_chars([(p1_en, 0.10, 0.14), (p2_en, 0.10, 0.46)])
            (root / "extract" / "page-001.chars.json").write_text(json.dumps(chars), encoding="utf-8")
            write_json_atomic(root / "paper.json", {
                "blocks": [
                    {"id": "p1", "type": "para", "page": 1, "en": p1_en},
                    {"id": "eq1", "type": "math", "page": 1, "tex": r"\alpha + \beta = \gamma"},
                    {"id": "p2", "type": "para", "page": 1, "en": p2_en},
                ],
            })

            layout = pdfwork.locate(root)

            self.assertEqual(layout["p1"]["src"], "text")
            self.assertEqual(layout["p2"]["src"], "text")
            self.assertIn("eq1", layout)
            self.assertEqual(layout["eq1"]["src"], "between")
            self.assertEqual(layout["eq1"]["page"], 1)
            self.assertGreaterEqual(layout["eq1"]["box"][1], 0.15)
            self.assertLessEqual(layout["eq1"]["box"][3], 0.47)

    def test_mixed_pages_skip_scanned_page_and_estimate_anchored_page(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "extract").mkdir()
            (root / "extract" / "page-001.chars.json").write_text("[]", encoding="utf-8")
            p2_en = "Normal electronic page paragraph with full selectable text layer available."
            chars2 = _make_chars([("2 Method", 0.10, 0.10), (p2_en, 0.10, 0.42)])
            (root / "extract" / "page-002.chars.json").write_text(json.dumps(chars2), encoding="utf-8")
            write_json_atomic(root / "paper.json", {
                "blocks": [
                    {"id": "p1", "type": "para", "page": 1, "en": "Scanned page paragraph without text layer."},
                    {"id": "fig1", "type": "figure", "page": 1, "box": [0.2, 0.2, 0.8, 0.5], "box_source": "mineru", "caption_en": "Figure 1"},
                    {"id": "s2", "type": "heading", "page": 2, "num": "2", "en": "Method"},
                    {"id": "eq2", "type": "math", "page": 2, "tex": "x = y + 1"},
                    {"id": "p2", "type": "para", "page": 2, "en": p2_en},
                ],
            })

            layout = pdfwork.locate(root)

            self.assertNotIn("p1", layout)
            self.assertEqual(layout["fig1"]["src"], "manual")
            self.assertIn(layout["s2"]["src"], ("text", "head"))
            self.assertEqual(layout["p2"]["src"], "text")
            self.assertEqual(layout["eq2"]["src"], "between")
            self.assertEqual(layout["eq2"]["page"], 2)

    def test_fill_gaps_direct_accepts_head_and_ignores_manual_only_page(self):
        blocks = [
            {"id": "fig1", "type": "figure", "page": 1},
            {"id": "p1", "type": "para", "page": 1},
            {"id": "h2", "type": "heading", "page": 2},
            {"id": "eq2", "type": "math", "page": 2},
        ]
        layout = {
            "fig1": {"page": 1, "box": [0.1, 0.1, 0.9, 0.4], "src": "manual"},
            "h2": {"page": 2, "box": [0.1, 0.1, 0.5, 0.14], "src": "head"},
        }
        pdfwork._fill_gaps(blocks, layout)

        self.assertNotIn("p1", layout)
        self.assertEqual(layout["fig1"]["src"], "manual")
        self.assertEqual(layout["eq2"]["src"], "between")
        self.assertEqual(layout["eq2"]["page"], 2)

    def test_refresh_layout_recomputes_old_locate_version_scanned_paper(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "extract").mkdir()
            (root / "extract" / "page-001.chars.json").write_text("[]", encoding="utf-8")
            (root / "extract" / "locate.version").write_text("11", encoding="utf-8")
            write_json_atomic(root / "paper.json", {
                "blocks": [
                    {"id": "p1", "type": "para", "page": 1, "en": "Old scanned paragraph."},
                    {"id": "p2", "type": "para", "page": 1, "en": "Another old scanned paragraph."},
                ],
            })
            write_json_atomic(root / "layout.json", {
                "p1": {"page": 1, "box": [0.12, 0.08, 0.88, 0.92], "src": "between"},
                "p2": {"page": 1, "box": [0.12, 0.92, 0.88, 0.96], "src": "between"},
            })

            pdfwork.refresh_layout(root)

            recomputed = json.loads((root / "layout.json").read_text(encoding="utf-8"))
            self.assertEqual(recomputed, {})
            self.assertEqual((root / "extract" / "locate.version").read_text(encoding="utf-8").strip(), pdfwork.LOCATE_VERSION)

            with mock.patch.object(pdfwork, "locate") as locate_mock:
                pdfwork.refresh_layout(root)
            locate_mock.assert_not_called()


if __name__ == "__main__":
    unittest.main()
