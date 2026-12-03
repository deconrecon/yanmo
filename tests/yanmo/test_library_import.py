"""研墨：从 EasyRead / PaperRead 导入文献库。  python -m unittest tests.yanmo.test_library_import"""
import json
import os
import tempfile
import time
import unittest
from pathlib import Path

from easyread.yanmo import library_import as li


def paper(lib: Path, pid: str, reader: dict, age: float = 0) -> Path:
    d = lib / pid
    d.mkdir(parents=True)
    (d / "item.json").write_text(json.dumps({"tags": ["t"], "status": "reading"}), encoding="utf-8")
    (d / "reader.json").write_text(json.dumps(reader), encoding="utf-8")
    (d / ".write.lock").write_text("", encoding="utf-8")
    t = time.time() - age
    for f in ("item.json", "reader.json"):
        os.utime(d / f, (t, t))
    return d


class LibraryImportTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.er, self.pr = self.root / "EasyRead", self.root / "PaperRead"
        self.dest_home = self.root / "YanMo"
        self.dest = self.dest_home / "library"

    def test_newest_duplicate_wins_and_others_kept_in_history(self):
        paper(self.er / "library", "aaa", {"notes": {"1": {"id": "1"}}}, age=3600)
        paper(self.pr / "library", "aaa", {"notes": {}, "ink": {"p1": [1]}, "stickers": {"s": 1}})
        paper(self.pr / "library", "bbb", {"ai_annotations": {"x": 1}})
        p = li.plan([self.er, self.pr], self.dest, self.dest_home)
        self.assertEqual([c.name for c, _ in p.copy], ["aaa", "bbb"])
        log = li.run(p, self.dest, self.dest_home)
        reader = json.loads((self.dest / "aaa" / "reader.json").read_text(encoding="utf-8"))
        self.assertEqual(reader["ink"], {"p1": [1]})  # PaperRead 的较新，手写原样带过来
        backups = list((self.dest / "aaa" / "history").glob("reader-from-EasyRead-*.json"))
        self.assertEqual(len(backups), 1)
        self.assertIn("1", json.loads(backups[0].read_text(encoding="utf-8"))["notes"])
        self.assertFalse((self.dest / "aaa" / ".write.lock").exists())
        self.assertIn("ai_annotations", json.loads((self.dest / "bbb" / "reader.json").read_text(encoding="utf-8")))
        self.assertEqual(len(log), 2)
        self.assertFalse(list(self.dest.glob("*.importing")))

    def test_existing_papers_are_never_overwritten(self):
        paper(self.er / "library", "aaa", {"notes": {"new": {}}})
        paper(self.dest, "aaa", {"notes": {"mine": {}}})
        p = li.plan([self.er], self.dest)
        self.assertEqual(p.copy, [])
        self.assertEqual(p.existing, ["aaa"])
        li.run(p, self.dest)
        self.assertIn("mine", json.loads((self.dest / "aaa" / "reader.json").read_text(encoding="utf-8"))["notes"])

    def test_planning_db_and_easyread_settings(self):
        paper(self.pr / "library", "aaa", {})
        (self.pr / "library" / li.PLANNING_DB).write_bytes(b"sqlite")
        self.er.mkdir()
        (self.er / "config.json").write_text(json.dumps({"engine": "agy", "library_dir": str(self.er / "library"),
                                                         "agy": {"model": "gemini-4-neon-low"}}), encoding="utf-8")
        p = li.plan([self.er, self.pr], self.dest, self.dest_home)
        li.run(p, self.dest, self.dest_home)
        self.assertEqual((self.dest / li.PLANNING_DB).read_bytes(), b"sqlite")
        cfg = json.loads((self.dest_home / "config.json").read_text(encoding="utf-8"))
        self.assertEqual(cfg["engine"], "agy")
        self.assertEqual(cfg["library_dir"], str(self.dest))
        # 已经有设置时不再覆盖
        self.assertIsNone(li.plan([self.er], self.dest, self.dest_home).config_from)

    def test_library_dir_from_source_config(self):
        custom = self.root / "elsewhere"
        paper(custom, "ccc", {})
        self.er.mkdir()
        (self.er / "config.json").write_text(json.dumps({"library_dir": str(custom)}), encoding="utf-8")
        self.assertEqual(li.library_of(self.er), custom)
        self.assertEqual(li.library_of(custom), custom)


if __name__ == "__main__":
    unittest.main()
