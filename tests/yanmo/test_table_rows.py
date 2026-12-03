"""研墨：表格行少格的检查和修正。  python -m unittest tests.yanmo.test_table_rows"""
import copy
import json
import unittest

from easyread.translate import batch_repair, translate
from easyread.translate.repair_guard import retains_content
from easyread.yanmo import table_rows

HEAD = [["维度", "机制", "目标", "关键操作", "代表性工作"]]
# 第 5 页表 I 的样子：分组名只写在一行，其他行少一格
SHORT = {"id": "tab1", "type": "table", "page": 5, "head": HEAD, "rows": [
    ["自适应观察", "视觉输入", "裁剪 / 缩放", "[41]"],
    ["自适应感知", "再定位", "视觉对应关系", "细化匹配", "[42]"],
    ["再观察", "先前观察", "重访视角", "[43]"],
    ["反馈驱动规划"],                       # 只有一格：分组标题，不算
    ["注：表中只列代表性工作。"],
]}
FIXED_ROWS = [
    ["", "自适应观察", "视觉输入", "裁剪 / 缩放", "[41]"],
    ["自适应感知", "再定位", "视觉对应关系", "细化匹配", "[42]"],
    ["", "再观察", "先前观察", "重访视角", "[43]"],
    ["反馈驱动规划"],
    ["注：表中只列代表性工作。"],
]


class TableRowsTest(unittest.TestCase):
    def test_short_rows_are_reported_with_the_table_id(self):
        out = table_rows.problems([SHORT, {"id": "p5-1", "type": "para", "zh": "正文"}])
        self.assertEqual(len(out), 1)
        self.assertTrue(out[0].startswith("tab1："), "batch_repair picks the block by the id before the colon")
        self.assertIn("第 1、3 行", out[0])
        self.assertIn("应为 5 格", out[0])
        self.assertEqual(table_rows.problems([{**SHORT, "rows": FIXED_ROWS}]), [])
        self.assertEqual(table_rows.problems([{"id": "tab1#head", "type": "table", "head": HEAD}]), [], "fill keys carry only the head")
        many = {**SHORT, "rows": [["a", "b"]] * 12 + [["a", "b", "c"]]}
        self.assertIn("等 13 行", table_rows.problems([many])[0])  # 表头 5 格，13 行都少格

    def test_guard_accepts_padding_but_not_lost_cells(self):
        self.assertTrue(table_rows.padded(["自适应观察", "视觉输入"], ["", "自适应观察", "视觉输入"]))
        self.assertTrue(table_rows.padded(["  再观察", "先前观察"], ["自适应感知", "再观察", "先前观察"]), "repeating the group name is fine")
        self.assertFalse(table_rows.padded(["自适应观察", "视觉输入"], ["", "视觉输入", "自适应观察"]), "cells must keep their order")
        self.assertFalse(table_rows.padded(["自适应观察", "视觉输入"], ["", "", "视觉输入"]))
        self.assertFalse(table_rows.padded(["a", "b"], ["a", "b"]), "same length goes through the normal check")
        self.assertTrue(retains_content({"blocks": [SHORT]}, {"blocks": [{**SHORT, "rows": FIXED_ROWS}]}))
        dropped = [r[:] for r in FIXED_ROWS]
        dropped[1][0] = ""
        self.assertFalse(retains_content({"blocks": [SHORT]}, {"blocks": [{**SHORT, "rows": dropped}]}))

    def test_rows_one_cell_short_are_padded_at_the_start_without_the_model(self):
        data = {"blocks": [{"id": "p5-1", "type": "para", "page": 5, "en": "Text.", "zh": "正文。"}, copy.deepcopy(SHORT)]}
        self.assertEqual(translate._problems(data), [], "nothing left to send to the model")
        self.assertEqual(data["blocks"][1]["rows"], FIXED_ROWS)
        every_row_short = {"id": "tab2", "type": "table", "head": [["方法", "准确率", "F1", "备注"]],
                           "rows": [["A", "90", "0.8"], ["B", "91", "0.9"]]}
        self.assertEqual(table_rows.pad([every_row_short]), 0, "maybe an empty last column was dropped; leave it to the model")
        self.assertEqual(every_row_short["rows"][0], ["A", "90", "0.8"])
        self.assertEqual(len(table_rows.problems([every_row_short])), 1)

    def test_rows_short_by_more_cells_go_to_the_model(self):
        head = [["大类", "小类", "方法", "结果"]]
        table = {"id": "tab3", "type": "table", "page": 5, "head": head,
                 "rows": [["视觉", "检测", "A", "1"], ["B", "2"], ["分割", "C", "3"]]}
        fixed = [["视觉", "检测", "A", "1"], ["", "", "B", "2"], ["", "分割", "C", "3"]]
        data = {"blocks": [{"id": "p5-1", "type": "para", "page": 5, "en": "Text.", "zh": "正文。"}, table]}
        problems = translate._problems(data)
        self.assertEqual(table["rows"][2], ["", "分割", "C", "3"], "the row one cell short is padded by code")
        self.assertEqual(len(problems), 1)
        self.assertIn("第 2 行", problems[0])
        sent = []

        def run(prompt):
            sent.append(prompt)
            return json.dumps({"blocks": [{**table, "rows": fixed}]}, ensure_ascii=False)
        out = batch_repair.repair(data, "blocks", problems, run, translate._problems)
        self.assertIn("tab3", sent[0])
        self.assertNotIn("p5-1", sent[0], "only the table is sent for repair")
        self.assertEqual(out["blocks"][1]["rows"], fixed)
        self.assertEqual(out["blocks"][0], data["blocks"][0])
        still_short = batch_repair.repair(data, "blocks", problems, lambda p: json.dumps({"blocks": [table]}, ensure_ascii=False), translate._problems)
        self.assertIs(still_short, data, "an unchanged table keeps the first answer")


if __name__ == "__main__":
    unittest.main()
