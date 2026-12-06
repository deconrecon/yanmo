"""补译文时表格正文（#rows）的筛选、提示词、校验与写回测试。  python -m unittest tests.translate.test_fill_table_rows"""
import json
import shutil
import unittest
from unittest import mock

from easyread.library import paperdata
from easyread.translate import prompts_en, translate
from tests.translate.test_translate import make_ws


class FillTableRowsTest(unittest.TestCase):
    def setUp(self):
        self.ws = make_ws(1)

    def tearDown(self):
        shutil.rmtree(self.ws.root, ignore_errors=True)

    def _seed_table(self, rows):
        self.ws.update("paper", lambda p: p.update({
            "blocks": [{
                "id": "tab1",
                "type": "table",
                "page": 1,
                "head": [["Layer Type", "Complexity"]],
                "rows": rows,
                "caption_en": "Table 1: Complexity per layer.",
            }],
            "translation": {"done_pages": [1], "en_pages": [1]},
        }))

    # ---------- prompts_en.todo() ----------

    def test_todo_includes_rows_with_text_cells(self):
        tab = {
            "id": "tab1",
            "type": "table",
            "page": 1,
            "head": [["Layer Type", "Complexity"]],
            "rows": [
                ["Self-Attention", r"$O(n^2 \cdot d)$"],
                ["Recurrent", r"$O(n \cdot d^2)$"],
            ],
            "caption_en": "Table 1: Complexity.",
        }
        tab_json_rows = {
            "id": "tab4",
            "type": "table",
            "page": 1,
            "head": [["Parser", "Training", "F1"]],
            "rows": json.dumps([["Transformer", "WSJ only, discriminative", "91.3 [12]"]]),
            "caption_en": "Table 4: Parsing results.",
        }
        items = prompts_en.todo([tab, tab_json_rows])
        self.assertEqual(items["tab1#rows"], tab["rows"])
        self.assertEqual(items["tab4#rows"], [["Transformer", "WSJ only, discriminative", "91.3 [12]"]])

    def test_todo_skips_numeric_and_formula_only_rows(self):
        tab = {
            "id": "tab2",
            "type": "table",
            "page": 1,
            "head": [["$d$", "Score", "Ref"]],
            "rows": [
                [r"$O(n^2 \cdot d)$", "28.4", "[12]"],
                [r"$10^6$", "65.5%\n(0.7%)", "1.2e-5"],
                ["10¹²", "N/A", "A"],
                [r"$\mathcal{O}(n)$", "±0.2", "—"],
                ["[^1]", "a+b", ""],
            ],
            "caption_en": "Table 2: Numbers only.",
        }
        items = prompts_en.todo([tab])
        self.assertIn("tab2#caption", items)
        self.assertIn("tab2#head", items)
        self.assertNotIn("tab2#rows", items)

    def test_todo_skips_table_with_translated_caption(self):
        tab = {
            "id": "tab1",
            "type": "table",
            "page": 1,
            "head": [["Layer Type", "Complexity"]],
            "rows": [["Self-Attention", r"$O(n^2 \cdot d)$"]],
            "caption_en": "Table 1: Complexity.",
            "caption_zh": "表 1：复杂度。",
        }
        self.assertEqual(prompts_en.todo([tab]), {})

    # ---------- prompts_en.fill() ----------

    def test_fill_prompt_includes_rows_rule_only_when_rows_present(self):
        with_rows = prompts_en.fill(self.ws, [1], {
            "p1-1": "Hello.",
            "tab1#head": [["Layer Type", "Complexity"]],
            "tab1#rows": [["Self-Attention", r"$O(n^2)$"]],
        })
        without_rows = prompts_en.fill(self.ws, [1], {
            "p1-1": "Hello.",
            "tab1#head": [["Layer Type", "Complexity"]],
        })
        self.assertIn("#rows", with_rows)
        self.assertIn("表格正文", with_rows)
        self.assertNotIn("#rows", without_rows)
        self.assertNotIn("表格正文", without_rows)

    # ---------- paperdata.fill_zh() ----------

    def test_fill_zh_replaces_rows_when_shape_matches(self):
        orig = [["Self-Attention", r"$O(n^2)$"], ["Recurrent", r"$O(n)$"]]
        translated = [["自注意力", r"$O(n^2)$"], ["循环", r"$O(n)$"]]
        self._seed_table(orig)
        missing = paperdata.fill_zh(
            self.ws,
            {"zh": {
                "tab1#caption": "表 1：每层复杂度。",
                "tab1#head": [["层类型", "复杂度"]],
                "tab1#rows": translated,
            }},
            [1],
            {"tab1#caption", "tab1#head", "tab1#rows"},
        )
        self.assertEqual(missing, [])
        paper = self.ws.load("paper")
        self.assertEqual(paper["blocks"][0]["rows"], translated)
        self.assertEqual(paper["translation"]["en_pages"], [])

    def test_fill_zh_keeps_original_rows_when_shape_mismatches(self):
        orig = [["Self-Attention", r"$O(n^2)$"], ["Recurrent", r"$O(n)$"]]
        bad_cases = [
            [["自注意力", r"$O(n^2)$"]],                      # 行数不对
            [["自注意力"], ["循环", r"$O(n)$"]],               # 格数不对
            ["自注意力", r"$O(n^2)$"],                         # 非二维数组
        ]
        for bad_rows in bad_cases:
            with self.subTest(bad_rows=bad_rows):
                self._seed_table(orig)
                with self.assertLogs("easyread", level="WARNING"):
                    missing = paperdata.fill_zh(
                        self.ws,
                        {"zh": {"tab1#caption": "表 1：复杂度。", "tab1#rows": bad_rows}},
                        [1],
                        {"tab1#caption", "tab1#rows"},
                    )
                self.assertEqual(missing, [])
                paper = self.ws.load("paper")
                self.assertEqual(paper["blocks"][0]["rows"], orig)
                self.assertEqual(paper["translation"]["en_pages"], [])

    def test_fill_zh_missing_rows_does_not_block_completion(self):
        orig = [["Self-Attention", r"$O(n^2)$"], ["Recurrent", r"$O(n)$"]]
        self._seed_table(orig)
        missing = paperdata.fill_zh(
            self.ws,
            {"zh": {"tab1#caption": "表 1：复杂度。"}},
            [1],
            {"tab1#caption", "tab1#head", "tab1#rows"},
        )
        self.assertEqual(missing, [])
        paper = self.ws.load("paper")
        self.assertEqual(paper["blocks"][0]["rows"], orig)
        self.assertEqual(paper["translation"]["en_pages"], [])

    # ---------- translate._fill_problems() ----------

    def test_fill_problems_reports_shape_changes_without_mutating_rows(self):
        source = {
            "tab1#rows": [
                ["Self-Attention", r"$O(n^2)$", "1"],
                ["Recurrent", r"$O(n)$", "2"],
            ]
        }
        with mock.patch.object(translate, "tex_problems", lambda tex: []):
            # 行数变了
            row_errs = translate._fill_problems(
                {"tab1#rows": [["自注意力", r"$O(n^2)$", "1"]]},
                source,
            )
            self.assertEqual(len(row_errs), 1)
            self.assertTrue(row_errs[0].startswith("tab1#rows："), row_errs)
            self.assertIn("行数", row_errs[0])

            # 某一行格数变了，且不会被 table_rows.pad 原地改动
            short_rows = [["自注意力", r"$O(n^2)$"], ["循环", r"$O(n)$", "2"]]
            cell_errs = translate._fill_problems({"tab1#rows": short_rows}, source)
            self.assertEqual(len(cell_errs), 1)
            self.assertTrue(cell_errs[0].startswith("tab1#rows："), cell_errs)
            self.assertIn("第 1 行", cell_errs[0])
            self.assertEqual(short_rows[0], ["自注意力", r"$O(n^2)$"])

            # 原文行长不一致但译文保持一致时，不误报、不改动
            ragged_src = {"tab1#rows": [["Group", "A", "1"], ["Sub", "2"]]}
            ragged_zh = [["分组", "A", "1"], ["子项", "2"]]
            self.assertEqual(translate._fill_problems({"tab1#rows": ragged_zh}, ragged_src), [])
            self.assertEqual(ragged_zh, [["分组", "A", "1"], ["子项", "2"]])

            # 非二维数组
            flat_errs = translate._fill_problems({"tab1#rows": ["自注意力", "1"]}, source)
            self.assertTrue(any(e.startswith("tab1#rows：") and "二维数组" in e for e in flat_errs), flat_errs)

    def test_fill_problems_reports_broken_formula_in_rows(self):
        source = {"tab1#rows": [["Self-Attention", r"$O(n^2)$"]]}
        with mock.patch.object(translate, "tex_problems", lambda tex: []):
            unpaired = translate._fill_problems({"tab1#rows": [["自注意力", r"$O(n^2"]]}, source)
            self.assertTrue(any(e.startswith("tab1#rows：") and "$ 不成对" in e for e in unpaired), unpaired)

            bare = translate._fill_problems({"tab1#rows": [["自注意力", r"\frac{1}{2}"]]}, source)
            self.assertTrue(any(e.startswith("tab1#rows：") and "TeX" in e for e in bare), bare)

        seen_tex = []

        def fake_tex_problems(items):
            seen_tex.extend(items)
            return ["tab1#rows：公式渲染失败"] if items else []

        with mock.patch.object(translate, "tex_problems", fake_tex_problems):
            tex_errs = translate._fill_problems({"tab1#rows": [["自注意力", r"$\badcmd{x}$"]]}, source)
        self.assertEqual(seen_tex, [("tab1#rows", r"\badcmd{x}", False)])
        self.assertEqual(tex_errs, ["tab1#rows：公式渲染失败"])


if __name__ == "__main__":
    unittest.main()
