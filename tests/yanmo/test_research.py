"""研墨：科研看板的列（阅读状态）。  python -m unittest tests.yanmo.test_research"""
import json
import tempfile
import unittest
from pathlib import Path

from easyread.library.library import Library
from easyread.library.store import write_json_atomic
from easyread.yanmo import research

IDS = ["unread", "reading", "organizing", "done", "paused"]


class ResearchStatusesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.lib = Library(Path(tmp.name) / "library")
        self.lib.root.mkdir(parents=True, exist_ok=True)

    def paper(self, pid, status):
        folder = self.lib.root / pid
        folder.mkdir(parents=True)
        write_json_atomic(folder / "paper.json", {"meta": {"title_en": pid}, "blocks": []})
        write_json_atomic(folder / "item.json", {"status": status, "tags": []})
        return self.lib.ws(pid)

    def stored(self):
        return json.loads((self.lib.root / ".yanmo" / "research.json").read_text(encoding="utf-8"))["statuses"]

    def test_defaults_are_the_five_paperread_columns(self):
        out = research.statuses(self.lib.root)
        self.assertEqual([s["id"] for s in out], IDS)
        self.assertEqual([s["label"] for s in out], ["未读", "在读", "待整理", "已读", "暂停"])
        self.assertTrue(all(s["builtin"] for s in out))

    def test_reorder_rename_recolor_and_add(self):
        cols = research.statuses(self.lib.root)
        cols[0], cols[1] = cols[1], cols[0]
        cols[2] = {**cols[2], "label": "要整理", "color": "#112233"}
        cols[3] = {**cols[3], "label": "已读"}  # 和默认一样：不存，换语言时跟着换
        cols.append({"label": "复现中", "color": "#5B8DEF"})
        out = research.save(self.lib, cols)
        self.assertEqual([s["id"] for s in out][:5], ["reading", "unread", "organizing", "done", "paused"])
        self.assertEqual((out[2]["label"], out[2]["color"]), ("要整理", "#112233"))
        self.assertRegex(out[5]["id"], r"^s-[0-9a-f]{8}$")
        self.assertEqual((out[5]["label"], out[5]["color"], out[5]["builtin"]), ("复现中", "#5b8def", False))
        stored = self.stored()
        self.assertEqual(stored[3], {"id": "done"})
        self.assertEqual(research.statuses(self.lib.root), out)

    def test_builtin_columns_cannot_be_removed_and_bad_input_is_refused(self):
        cols = research.statuses(self.lib.root)
        with self.assertRaisesRegex(ValueError, "内置的列不能删"):
            research.save(self.lib, cols[1:])
        with self.assertRaisesRegex(ValueError, "要有名字"):
            research.save(self.lib, cols + [{"label": "  "}])
        with self.assertRaises(ValueError):
            research.save(self.lib, cols + [{"label": "x", "color": "red"}])
        with self.assertRaises(ValueError):
            research.save(self.lib, cols + [{"id": "../etc", "label": "x"}])
        with self.assertRaisesRegex(ValueError, "30"):
            research.save(self.lib, cols + [{"label": "长" * 31}])
        self.assertFalse((self.lib.root / ".yanmo" / "research.json").exists(), "nothing saved after a refusal")

    def test_deleting_a_custom_column_moves_its_papers(self):
        out = research.save(self.lib, research.statuses(self.lib.root) + [{"label": "复现中"}, {"label": "要汇报"}])
        a, b = out[5]["id"], out[6]["id"]
        p1, p2, p3 = self.paper("paper001", a), self.paper("paper002", b), self.paper("paper003", "reading")
        research.save(self.lib, [s for s in out if s["id"] not in (a, b)], {a: "done"})
        self.assertEqual(p1.load("item")["status"], "done")
        self.assertEqual(p2.load("item")["status"], "unread", "no target given: back to unread")
        self.assertEqual(p3.load("item")["status"], "reading")

    def test_a_damaged_settings_file_falls_back_to_defaults(self):
        path = self.lib.root / ".yanmo" / "research.json"
        path.parent.mkdir(parents=True)
        path.write_text("{oops", encoding="utf-8")
        self.assertEqual([s["id"] for s in research.statuses(self.lib.root)], IDS)


if __name__ == "__main__":
    unittest.main()
