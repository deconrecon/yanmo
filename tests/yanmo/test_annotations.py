"""研墨：手写笔迹、贴纸存进 reader.json。  python -m unittest tests.yanmo.test_annotations"""
import base64
import tempfile
import unittest
from pathlib import Path

from easyread.library.store import Workspace, write_json_atomic

STROKE = {"id": "s1", "anchor": "p1-1", "group": "", "textHash": "0a1b2c3d", "color": "#d94b4b", "width": 2,
          "ref": [600, 120], "points": [[10, 20], [30.5, 40]]}
STICKER = {"id": "k1", "assetId": "important-star", "anchor": "p1-1", "textHash": "0a1b2c3d", "ref": [600, 120],
           "x": 12, "y": -8, "width": 48, "height": 48, "rotation": 15, "opacity": 1, "z": 3, "locked": False}


def svg(body):
    return "data:image/svg+xml;base64," + base64.b64encode(body.encode()).decode()


class AnnotationsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "paper1"
        root.mkdir()
        write_json_atomic(root / "paper.json", {"meta": {}, "blocks": []})
        self.ws = Workspace(root)

    def ops(self, *ops):
        return self.ws.apply_reader_ops(list(ops))

    def test_strokes_are_saved_deleted_and_never_go_back_in_time(self):
        out = self.ops({"op": "ink", "stroke": STROKE, "at": "2026-12-03T10:00:00+08:00"})
        self.assertEqual(out["applied"], ["ink:s1"])
        self.ops({"op": "ink", "stroke": {**STROKE, "color": "#000000"}, "at": "2026-12-03T09:00:00+08:00"})  # 旧的重发
        self.assertEqual(self.ws.load("reader")["ink"]["s1"]["color"], "#d94b4b")
        self.ops({"op": "ink_del", "id": "s1", "at": "2026-12-03T11:00:00+08:00"})
        saved = self.ws.load("reader")["ink"]["s1"]
        self.assertTrue(saved["deleted"])
        self.assertEqual(saved["points"], STROKE["points"], "the tombstone keeps the stroke for undo")

    def test_bad_strokes_are_refused_and_nothing_is_written(self):
        for bad in ({"color": "red"}, {"width": 20}, {"points": []}, {"points": [[1, 2, 3]]}, {"ref": [0, 10]}, {"textHash": "xyz"}):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.ops({"op": "note", "note": {"id": "n1", "updated": "2026"}}, {"op": "ink", "stroke": {**STROKE, **bad}})
        self.assertNotIn("n1", self.ws.load("reader").get("notes", {}), "a bad op rejects the whole batch")
        self.assertEqual(self.ops({"op": "ink", "stroke": {**STROKE, "id": ""}})["applied"], [], "no id: skipped")

    def test_stickers_and_their_custom_images(self):
        self.assertEqual(self.ops({"op": "sticker", "sticker": STICKER})["applied"], ["sticker:k1"])
        box = {**STICKER, "id": "k2", "assetId": "paperread-text-box", "text": "要点", "textSize": 16, "textBold": True}
        self.assertEqual(self.ops({"op": "sticker", "sticker": box})["applied"], ["sticker:k2"])
        ok = svg('<svg xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="4"/></svg>')
        self.assertEqual(self.ops({"op": "sticker", "sticker": {**STICKER, "id": "k3", "assetId": "custom-dot", "customData": ok}})["applied"], ["sticker:k3"])
        for bad in ({"opacity": 2}, {"locked": "no"}, {"href": "javascript:alert(1)"}, {"assetId": "custom-x"},
                    {"assetId": "custom-x", "customData": svg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')},
                    {"assetId": "custom-x", "customData": svg('<svg xmlns="http://www.w3.org/2000/svg"><path onload="x" d="M0 0"/></svg>')}):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.ops({"op": "sticker", "sticker": {**STICKER, "id": "bad", **bad}})
        self.ops({"op": "sticker_del", "id": "k1"})
        self.assertTrue(self.ws.load("reader")["stickers"]["k1"]["deleted"])


if __name__ == "__main__":
    unittest.main()
