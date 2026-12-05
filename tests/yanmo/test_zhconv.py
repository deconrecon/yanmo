"""研墨：译文简体、繁体直接互转（OpenCC）。  python -m unittest tests.yanmo.test_zhconv"""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from easyread.library.store import Workspace, read_json, text_hash, write_json_atomic
from easyread.translate.sentences import u16
from easyread.yanmo import analysis, marks, zhconv

S1, S2 = "我们提出一种新的软件框架。", "它在视频数据集上取得了最好的结果。"


def paper(target="zh"):
    return {
        "schema": 2,
        "meta": {"title_zh": "软件框架的网络优化", "short_zh": "软件框架", "title_en": "Software", "target": target},
        "translation": {"done_pages": [1], "note": "参考文献保留原文"},
        "glossary": [{"en": "software", "zh": "软件"}],
        "blocks": [
            {"id": "h1", "type": "heading", "level": 1, "en": "Intro", "zh": "引言：软件", "page": 1},
            {"id": "p1", "type": "para", "en": "We propose a new software framework. It is best on video data.", "zh": S1 + S2,
             "sents": [[37, u16(S1)], [63, u16(S1 + S2)]], "page": 1},
            {"id": "l1", "type": "list", "items": [{"en": "network", "zh": "网络信息"}], "page": 1},
            {"id": "t1", "type": "table", "head": [["方法", "内存"]], "rows": [["软件 A", "12"]], "caption_zh": "表 1：内存占用", "caption_en": "Table 1", "page": 1},
            {"id": "f1", "type": "figure", "caption_zh": "图 1：网络结构", "caption_en": "Figure 1", "image_zh": "输入 → 网络", "image_en": "input", "page": 1,
             "translated_image": {"src": "figures/x.webp", "target": "zh", "image_zh": "输入 → 网络"}},
            {"id": "eq", "type": "math", "tex": "\\text{软件}=1", "page": 1},
            {"id": "ref", "type": "references", "en": "References", "zh": "参考文献", "page": 2},
            {"id": "p2", "type": "para", "en": "Only English here.", "page": 2},
        ],
        "references": [{"id": "1", "text": "张三. 软件工程. 2020."}],
    }


def reader():
    return {
        "rev": 3,
        "edits": {
            "h1": {"zh": "引言：软件与网络", "base": text_hash("引言：软件"), "at": "t"},
            "l1#0": {"zh": "网络的信息", "base": "deadbeef", "at": "t"},
        },
        "notes": {
            "n1": {"id": "n1", "anchor": "p1", "key": "p1", "start": 9, "quote": "软件框架", "prefix": "我们提出一种新的", "suffix": "。它在视频",
                   "kind": "highlight", "color": "yellow", "body": "我写的：软件很好"},
            "n2": {"id": "n2", "anchor": "p1", "key": "p1", "quote": "software", "prefix": "new ", "suffix": " frame", "side": "en", "kind": "highlight", "body": ""},
            "n3": {"id": "n3", "anchor": "eq", "quote": "软件", "kind": "highlight", "body": ""},
            "n4": {"id": "n4", "anchor": "p1", "quote": "视频数据集网络信息", "kind": "highlight", "body": "",
                   "parts": [{"anchor": "p1", "key": "p1", "quote": "视频数据集", "prefix": "它在", "suffix": "上"},
                             {"anchor": "l1", "key": "l1#0", "quote": "网络", "prefix": "", "suffix": "的信息"}]},
            "n5": {"id": "n5", "anchor": "p1", "quote": "软件", "deleted": True},
        },
        "ink": {"i1": {"id": "i1", "anchor": "p1", "textHash": "01234567"}, "i2": {"id": "i2", "anchor": "eq", "textHash": "01234567"},
                "i3": {"id": "i3", "anchor": "p1", "textHash": "01234567", "deleted": True}},
        "stickers": {"s1": {"id": "s1", "anchor": "t1", "textHash": "01234567"}},
    }


class ZhConvTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.ws = Workspace(Path(tmp.name) / "p0000001")
        self.ws.root.mkdir(parents=True)
        self.write("paper", paper())
        self.write("reader", reader())
        self.write("discussion", {"schema": 2, "entries": [{"id": "d1", "anchor": "p1", "quote": "视频数据集", "kind": "explain", "title": "关于数据", "body": "这里的数据集指网络视频。"}]})
        self.write("item", {"meta_override": {"title_zh": "我的软件标题", "authors": "张三"}})
        self.write("yanmo-analysis", {"deep": {"markdown": "## 软件\n- 网络", "focus": "我关心的软件"}, "map": None})
        self.write("yanmo-marks", {"items": [{"id": "m1", "key": "p1", "quote": "软件框架", "prefix": "新的", "suffix": "。", "section": "引言：软件", "why": "核心软件", "status": "pending"}]})

    def write(self, name, data):
        write_json_atomic(self.ws.root / f"{name}.json", data)

    def read(self, name):
        return read_json(self.ws.root / f"{name}.json")

    def test_simplified_to_traditional_converts_the_translation_and_keeps_the_rest(self):
        out = zhconv.convert(self.ws, {"target": "zh-Hant", "phrases": True})
        self.assertEqual((out["from"], out["target"]), ("zh", "zh-Hant"))
        p = self.read("paper")
        self.assertEqual(p["meta"]["target"], "zh-Hant")
        self.assertEqual(p["meta"]["title_zh"], "軟體框架的網路最佳化")
        self.assertEqual(p["meta"]["title_en"], "Software")
        self.assertEqual(p["glossary"], [{"en": "software", "zh": "軟體"}], "the glossary is converted, not cleared")
        b = {x["id"]: x for x in p["blocks"]}
        self.assertEqual(b["p1"]["zh"], "我們提出一種新的軟體框架。它在影片資料集上取得了最好的結果。")
        s1 = zhconv.converter("zh", "zh-Hant", True)(S1)
        self.assertEqual(b["p1"]["sents"], [[37, u16(s1)], [63, u16(b["p1"]["zh"])]], "sentence ends follow the new text")
        self.assertEqual(b["p1"]["en"], "We propose a new software framework. It is best on video data.")
        self.assertEqual(b["l1"]["items"][0]["zh"], "網路資訊")
        self.assertEqual(b["t1"]["head"], [["方法", "記憶體"]])
        self.assertEqual(b["t1"]["rows"], [["軟體 A", "12"]])
        self.assertEqual(b["f1"]["caption_zh"], "圖 1：網路結構")
        self.assertEqual(b["f1"]["translated_image"]["target"], "zh", "a picture with text can't be converted; it no longer matches")
        self.assertEqual(b["eq"]["tex"], "\\text{软件}=1")
        self.assertEqual(p["references"][0]["text"], "张三. 软件工程. 2020.")
        self.assertNotIn("zh", b["p2"])
        self.assertTrue((self.ws.root / out["backup"] / "paper.json").exists())
        self.assertEqual(read_json(self.ws.root / out["backup"] / "paper.json")["meta"]["title_zh"], "软件框架的网络优化")

    def test_edits_notes_and_drawings_follow_the_text(self):
        zhconv.convert(self.ws, {"target": "zh-Hant", "phrases": True})
        p, r = self.read("paper"), self.read("reader")
        b = {x["id"]: x for x in p["blocks"]}
        self.assertEqual(r["rev"], 4)
        h1 = r["edits"]["h1"]
        self.assertEqual(h1["zh"], "引言：軟體與網路")
        self.assertEqual(h1["base"], text_hash(b["h1"]["zh"]), "the edit was made on the current draft: still not stale")
        self.assertEqual(r["edits"]["l1#0"]["zh"], "網路的資訊")
        self.assertEqual(r["edits"]["l1#0"]["base"], "deadbeef", "an already stale edit stays stale")
        n = r["notes"]
        for note in (n["n1"], n["n4"]["parts"][0]):
            self.assertIn(note["prefix"] + note["quote"] + note["suffix"], b["p1"]["zh"])
        self.assertEqual(n["n1"]["quote"], "軟體框架")
        self.assertEqual(n["n1"]["body"], "我写的：软件很好", "what the reader wrote is theirs")
        self.assertEqual(n["n2"]["quote"], "software")
        self.assertEqual(n["n3"]["quote"], "软件", "math is not converted, nor what is marked in it")
        self.assertEqual(n["n4"]["parts"][1]["quote"] + n["n4"]["parts"][1]["suffix"], "網路的資訊")
        self.assertEqual(n["n5"]["quote"], "软件")
        self.assertTrue(r["ink"]["i1"]["rehash"])
        self.assertNotIn("rehash", r["ink"]["i2"])
        self.assertNotIn("rehash", r["ink"]["i3"])
        self.assertTrue(r["stickers"]["s1"]["rehash"])

    def test_ai_outputs_and_the_library_title_are_converted(self):
        out = zhconv.convert(self.ws, {"target": "zh-Hant", "phrases": True})
        d = self.read("discussion")["entries"][0]
        self.assertEqual((d["quote"], d["title"]), ("影片資料集", "關於資料"))
        a = self.read("yanmo-analysis")
        self.assertEqual(a["deep"]["markdown"], "## 軟體\n- 網路")
        self.assertEqual(a["deep"]["focus"], "我关心的软件")
        m = self.read("yanmo-marks")["items"][0]
        self.assertEqual((m["prefix"], m["quote"], m["suffix"], m["section"]), ("新的", "軟體框架", "。", "引言：軟體"))
        self.assertEqual(self.read("item")["meta_override"], {"title_zh": "我的軟體標題", "authors": "张三"})
        self.assertEqual(out["count"]["marks"], 1)
        self.assertEqual(out["count"]["notes"], 2)

    def test_glyphs_only_by_default_and_back_to_simplified(self):
        zhconv.convert(self.ws, {"target": "zh-Hant"})
        self.assertEqual(self.read("paper")["meta"]["title_zh"], "軟件框架的網絡優化", "only the glyphs: wording kept")
        p = paper("zh-TW")  # PaperRead 记的写法
        p["meta"]["title_zh"] = "軟體框架的網路最佳化"
        self.write("paper", p)
        out = zhconv.convert(self.ws, {"target": "zh", "phrases": True})
        self.assertEqual(out["from"], "zh-Hant")
        p = self.read("paper")
        self.assertEqual((p["meta"]["target"], p["meta"]["title_zh"]), ("zh", "软件框架的网络优化"))

    def test_text_already_in_the_target_script_is_left_alone(self):
        # PaperRead 带来的论文：记着繁体，有的块其实是简体；按繁体转会把“什么”转成“什幺”
        p = paper("zh-TW")
        p["meta"]["title_zh"] = "決定下一步做什麼"
        p["blocks"][1].update(zh="決定下一步做什麼。", sents=[[10, 9]])
        p["blocks"][0]["zh"] = "决定下一步做什么"
        self.write("paper", p)
        r = reader()
        r["edits"] = {}
        r["notes"] = {"a": {"id": "a", "anchor": "h1", "key": "h1", "quote": "什么", "prefix": "做", "suffix": "", "kind": "highlight"},
                      "b": {"id": "b", "anchor": "p1", "key": "p1", "quote": "什麼", "prefix": "做", "suffix": "。", "kind": "highlight"}}
        self.write("reader", r)
        out = zhconv.convert(self.ws, {"target": "zh"})
        b = {x["id"]: x for x in self.read("paper")["blocks"]}
        self.assertEqual(b["h1"]["zh"], "决定下一步做什么", "already simplified: not turned into 什幺")
        self.assertEqual((b["p1"]["zh"], b["p1"]["sents"]), ("决定下一步做什么。", [[10, 9]]))
        n = self.read("reader")["notes"]
        self.assertEqual((n["a"]["quote"], n["b"]["quote"]), ("什么", "什么"), "marks follow their paragraph")
        self.assertEqual(self.read("paper")["meta"]["title_zh"], "决定下一步做什么")
        self.assertEqual(out["count"]["blocks"], 1, "only the traditional paragraph changed")
        self.assertTrue(zhconv.already("决定下一步做什么", "zh"))
        self.assertFalse(zhconv.already("決定下一步做什麼", "zh"))
        self.assertTrue(zhconv.already("我們的軟體", "zh-Hant"))
        self.assertFalse(zhconv.already("图 1：2024", "zh-Hant"))
        self.assertFalse(zhconv.already("2024", "zh"), "nothing to tell by: convert")

    def test_phrase_conversion_that_changes_length_keeps_the_mark_on_its_text(self):
        conv = zhconv.converter("zh", "zh-Hant", True)
        item = {"quote": "程序员", "prefix": "我们的", "suffix": "很好"}
        zhconv.anchor(conv, item)
        self.assertEqual(item, {"quote": "程式設計師", "prefix": "我們的", "suffix": "很好"})
        self.assertIn("程式設計師很好", conv("我们的程序员很好"))

    def test_refusals(self):
        with self.assertRaisesRegex(ValueError, "只有简体和繁体"):
            zhconv.convert(self.ws, {"target": "en"})
        with self.assertRaisesRegex(ValueError, "已经是简体中文"):
            zhconv.convert(self.ws, {"target": "zh"})
        self.write("job", {"state": "running"})
        with self.assertRaisesRegex(ValueError, "任务在跑"):
            zhconv.convert(self.ws, {"target": "zh-Hant", "phrases": True})
        self.write("job", {"state": "done"})
        with mock.patch.dict(marks._running, {self.ws.id: object()}):
            with self.assertRaisesRegex(ValueError, "任务在跑"):
                zhconv.convert(self.ws, {"target": "zh-Hant", "phrases": True})
        self.assertEqual(self.read("paper")["meta"]["target"], "zh", "nothing changed")
        p = paper("en")
        self.write("paper", p)
        with self.assertRaisesRegex(ValueError, "只有简体和繁体"):
            zhconv.convert(self.ws, {"target": "zh"})
        self.assertFalse((self.ws.root / "history").exists(), "no backup when nothing is done")

    def test_missing_opencc_says_what_to_install(self):
        with mock.patch.object(zhconv, "_opencc", side_effect=ImportError("no opencc")):
            with self.assertRaisesRegex(ValueError, "opencc-python-reimplemented"):
                zhconv.convert(self.ws, {"target": "zh-Hant", "phrases": True})
            self.assertFalse(zhconv.available())
        self.assertTrue(zhconv.available())

    def test_restore_reverts_files_and_keeps_later_item_changes(self):
        self.assertIsNone(zhconv.latest_backup(self.ws))
        before = {name: (self.ws.root / f"{name}.json").read_bytes()
                  for name in ("paper", "discussion", "yanmo-analysis", "yanmo-marks")}
        before_reader = self.read("reader")
        before_reader_bytes = (self.ws.root / "reader.json").read_bytes()

        conv = zhconv.convert(self.ws, {"target": "zh-Hant", "phrases": True})
        backup_name = Path(conv["backup"]).name
        info = zhconv.latest_backup(self.ws)
        self.assertIsNotNone(info)
        self.assertEqual(info["name"], backup_name)
        self.assertRegex(info["at"], r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$")
        self.assertEqual((info["from"], info["to"]), ("zh", "zh-Hant"))
        self.assertFalse(info["later_edits"])

        # 转换后改过分类、阅读状态、星标，并新增一个备份里没有的 short_zh
        item = self.read("item")
        item.update(tags=["NLP/Transformer"], status="done", starred=True)
        item["meta_override"]["short_zh"] = "轉換後加的簡稱"
        item["meta_override"]["authors"] = "张三, 李四"
        self.write("item", item)
        pre_restore = {name: (self.ws.root / f"{name}.json").read_bytes() for name in zhconv.FILES}

        res = zhconv.restore(self.ws, {"backup": backup_name})
        self.assertEqual(res["restored"], backup_name)
        self.assertEqual(res["target"], "zh")
        self.assertTrue(res["undo"].startswith("history/zhconv-undo-"))

        for name, raw in before.items():
            self.assertEqual((self.ws.root / f"{name}.json").read_bytes(), raw, name)
        after_reader = self.read("reader")
        self.assertEqual(after_reader["rev"], 5)
        after_reader["rev"] = before_reader["rev"]
        self.assertEqual((json.dumps(after_reader, ensure_ascii=False, indent=1) + "\n").encode("utf-8"), before_reader_bytes)

        after_item = self.read("item")
        self.assertEqual(after_item["tags"], ["NLP/Transformer"])
        self.assertEqual(after_item["status"], "done")
        self.assertTrue(after_item["starred"])
        self.assertEqual(after_item["meta_override"], {"title_zh": "我的软件标题", "authors": "张三, 李四"})

        undo_dir = self.ws.root / res["undo"]
        self.assertTrue(undo_dir.is_dir())
        for name, raw in pre_restore.items():
            self.assertEqual((undo_dir / f"{name}.json").read_bytes(), raw, name)
        self.assertIsNone(zhconv.latest_backup(self.ws))

    def test_restore_leaves_files_missing_from_backup_untouched(self):
        (self.ws.root / "yanmo-analysis.json").unlink()
        (self.ws.root / "yanmo-marks.json").unlink()
        conv = zhconv.convert(self.ws, {"target": "zh-Hant"})
        self.write("yanmo-analysis", {"deep": {"markdown": "## 转换后做的剖析"}, "map": None})
        self.write("yanmo-marks", {"items": []})
        zhconv.restore(self.ws, {"backup": Path(conv["backup"]).name})
        self.assertEqual(self.read("yanmo-analysis"), {"deep": {"markdown": "## 转换后做的剖析"}, "map": None})
        self.assertEqual(self.read("yanmo-marks"), {"items": []})

    def test_later_edits_detects_reader_changes_after_conversion(self):
        conv = zhconv.convert(self.ws, {"target": "zh-Hant"})
        self.assertFalse(zhconv.latest_backup(self.ws)["later_edits"])
        self.ws.apply_reader_ops([{
            "op": "note",
            "note": {"id": "n9", "anchor": "p1", "key": "p1", "quote": "軟件", "kind": "highlight",
                     "color": "yellow", "body": "", "updated": "2026-12-05T10:00:00Z"},
        }])
        self.assertEqual(self.read("reader")["rev"], 5)
        self.assertTrue(zhconv.latest_backup(self.ws)["later_edits"])
        zhconv.restore(self.ws, {"backup": Path(conv["backup"]).name})
        self.assertEqual(self.read("reader")["rev"], 6)
        self.assertNotIn("n9", self.read("reader")["notes"])

    def test_reading_progress_alone_is_not_a_later_edit(self):
        zhconv.convert(self.ws, {"target": "zh-Hant"})
        self.ws.apply_reader_ops([{"op": "progress", "block": "p1", "ratio": 0.4}])
        self.ws.apply_reader_ops([{"op": "progress", "block": "p2", "ratio": 0.6}])
        self.assertGreater(self.read("reader")["rev"], 4)
        self.assertFalse(zhconv.latest_backup(self.ws)["later_edits"], "翻页、存进度不算转换之后的改动")
        self.ws.apply_reader_ops([{"op": "paper_note", "body": "转换之后写的"}])
        self.assertTrue(zhconv.latest_backup(self.ws)["later_edits"])

    def test_later_edits_when_reader_is_created_after_conversion(self):
        (self.ws.root / "reader.json").unlink()
        zhconv.convert(self.ws, {"target": "zh-Hant"})
        self.assertFalse(zhconv.latest_backup(self.ws)["later_edits"])
        self.ws.apply_reader_ops([{
            "op": "note",
            "note": {"id": "n10", "anchor": "p1", "key": "p1", "quote": "軟件", "kind": "highlight",
                     "color": "yellow", "body": "", "updated": "2026-12-05T10:05:00Z"},
        }])
        self.assertTrue(zhconv.latest_backup(self.ws)["later_edits"])

    def test_latest_backup_is_none_after_retranslating_to_english(self):
        conv = zhconv.convert(self.ws, {"target": "zh-Hant"})
        self.assertIsNotNone(zhconv.latest_backup(self.ws))
        p = self.read("paper")
        p["meta"]["target"] = "en"
        self.write("paper", p)
        self.assertIsNone(zhconv.latest_backup(self.ws))
        with self.assertRaisesRegex(ValueError, "没有可还原"):
            zhconv.restore(self.ws, {"backup": Path(conv["backup"]).name})

    def test_restore_refuses_bad_names_old_backups_and_running_jobs(self):
        conv = zhconv.convert(self.ws, {"target": "zh-Hant"})
        hist = self.ws.root / "history"
        latest = hist / "zhconv-20250102-093015"
        (self.ws.root / conv["backup"]).rename(latest)
        older = hist / "zhconv-20250101-080000"
        older.mkdir()
        (older / "paper.json").write_bytes((latest / "paper.json").read_bytes())
        (hist / "zhconv-20991231-235959").mkdir()  # 无 paper.json，忽略
        undo_fake = hist / "zhconv-undo-20991231-235959"
        undo_fake.mkdir()
        (undo_fake / "paper.json").write_bytes((latest / "paper.json").read_bytes())

        info = zhconv.latest_backup(self.ws)
        self.assertEqual((info["name"], info["at"]), ("zhconv-20250102-093015", "2025-01-02 09:30"))
        paper_before = (self.ws.root / "paper.json").read_bytes()

        for bad in ("../zhconv-20250102-093015", "../../etc/passwd", "zhconv-20250101-080000", "zhconv-undo-20991231-235959", "", None):
            with self.assertRaises(ValueError):
                zhconv.restore(self.ws, {"backup": bad})
        self.assertEqual((self.ws.root / "paper.json").read_bytes(), paper_before)

        for state in ("running", "queued"):
            self.write("job", {"state": state})
            with self.assertRaisesRegex(ValueError, "任务在跑"):
                zhconv.restore(self.ws, {"backup": "zhconv-20250102-093015"})
        self.write("job", {"state": "done"})
        with mock.patch.dict(marks._running, {self.ws.id: object()}):
            with self.assertRaisesRegex(ValueError, "任务在跑"):
                zhconv.restore(self.ws, {"backup": "zhconv-20250102-093015"})
        with mock.patch.dict(analysis._running, {f"{self.ws.id}:deep": object()}):
            with self.assertRaisesRegex(ValueError, "任务在跑"):
                zhconv.restore(self.ws, {"backup": "zhconv-20250102-093015"})
        self.assertEqual((self.ws.root / "paper.json").read_bytes(), paper_before)
        self.assertEqual([p.name for p in hist.iterdir() if p.name.startswith("zhconv-undo-")], ["zhconv-undo-20991231-235959"])


if __name__ == "__main__":
    unittest.main()
