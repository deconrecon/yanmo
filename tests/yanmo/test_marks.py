"""研墨：智能划线（阶段 4c）。  python -m unittest tests.yanmo.test_marks"""
import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from easyread.engines import engines
from easyread.library.library import Library
from easyread.library.store import read_json, write_json_atomic
from easyread.yanmo import local_only, marks, tasks
from tests.yanmo.test_local_only import LOCAL, cfg_with
from tests.yanmo.test_paths import SyncThread

INTRO = "Transformers replace recurrence with attention entirely. This makes training far more parallel than before."
METHOD = "We stack six identical layers in the encoder. Each layer has a multi-head attention sublayer and a feed-forward sublayer."
RESULT = "Our model reaches 28.4 BLEU on WMT 2014 English-to-German, beating the best previous result by over 2 BLEU."
LIMIT = "Attention cost grows quadratically with sequence length, which limits very long inputs."


def blocks():
    return [{"id": "h0", "type": "heading", "level": 1, "en": "Abstract", "page": 1},
            {"id": "a1", "type": "para", "role": "abstract", "en": INTRO, "zh": "Transformer 完全用注意力取代了循环结构。这让训练比以前更容易并行。", "page": 1},
            {"id": "h1", "type": "heading", "level": 1, "num": "1", "en": "Method", "page": 2},
            {"id": "m1", "type": "para", "en": METHOD, "page": 2},
            {"id": "eq", "type": "math", "tex": "a=softmax(QK^T)", "page": 2},
            {"id": "h11", "type": "heading", "level": 2, "num": "1.1", "en": "Details", "page": 2},
            {"id": "l1", "type": "list", "items": [{"en": "Dropout of 0.1 is applied to every sublayer output."}, {"en": "x"}], "page": 2},
            {"id": "h2", "type": "heading", "level": 1, "num": "2", "en": "Results", "page": 3},
            {"id": "r1", "type": "para", "en": RESULT + " See [Table 2](#tab:2) and the [**bold**] text.", "page": 3},
            {"id": "t1", "type": "table", "caption_en": "Table 2: BLEU scores of all systems on newstest2014.", "page": 3},
            {"id": "h3", "type": "heading", "level": 1, "num": "3", "en": "Limitations", "page": 4},
            {"id": "x1", "type": "para", "en": LIMIT + " We use $O(n^2)$ memory here as a rule.", "page": 4},
            {"id": "ref", "type": "references", "page": 5},
            {"id": "z1", "type": "para", "en": "SECRET REFERENCE TEXT that must never be sent.", "page": 5}]


def answer(*marks_):
    return json.dumps({"marks": [dict(zip(("b", "quote", "type", "why"), m)) for m in marks_]})


class TextTest(unittest.TestCase):
    def test_plain_drops_markdown_but_keeps_math(self):
        self.assertEqual(marks.plain("见 [图 2](#fig:2) 和 [[12]](#r12)，**粗体**、*视觉智能体*将 `code` ‖ 下一句 $a*b*c$"),
                         "见 图 2 和 [12]，粗体、视觉智能体将 code 下一句 $a*b*c$")

    def test_sources_follow_what_the_reader_sees(self):
        paper = {"blocks": blocks()}
        reader = {"edits": {"m1": {"zh": "我改过的方法段落，比原来的译文更清楚一些。", "at": "x"}, "r1": {"reverted": True, "prev": "旧", "at": "y"}}}
        srcs = marks.sources(paper, reader)
        keys = [s["key"] for s in srcs]
        self.assertEqual(keys, ["a1", "m1", "l1#0", "r1", "t1#caption", "x1"], "math, short items and references are skipped")
        by = {s["key"]: s for s in srcs}
        self.assertTrue(by["a1"]["text"].startswith("Transformer 完全"), "the translation is what the reader sees")
        self.assertEqual(by["m1"]["text"], "我改过的方法段落，比原来的译文更清楚一些。", "the reader's own edit wins")
        self.assertIn("See Table 2 and the [bold] text.", by["r1"]["text"], "a reverted edit falls back to the paper text")
        self.assertEqual((by["l1#0"]["anchor"], by["l1#0"]["section"]), ("l1", "1.1 Details"))
        self.assertNotIn("SECRET", json.dumps(srcs))

    def test_sections_and_plan(self):
        paper = {"blocks": blocks()}
        secs = {s["id"]: s for s in marks.sections(paper)}
        self.assertEqual(secs["h1"]["ids"], {"m1", "eq", "h11", "l1"}, "a level-1 section includes its subsections")
        self.assertEqual(secs["h11"]["ids"], {"l1"})
        self.assertNotIn("ref", secs)
        plan = marks.plan(paper, {})
        self.assertEqual({k: plan["all"][k] for k in marks.LEVELS}, {"concise": 1, "standard": 1, "detailed": 1})
        self.assertEqual([s["id"] for s in plan["sections"]], ["h0", "h1", "h11", "h2", "h3"])
        long = [{"id": f"p{i}", "type": "para", "en": "word " * 1000, "page": 1} for i in range(20)]
        counts = {k: len(marks.chunks(marks.sources({"blocks": long}), k)) for k in marks.LEVELS}
        self.assertLess(counts["concise"], counts["standard"])
        self.assertLess(counts["standard"], counts["detailed"])

    def test_find_tolerates_spaces_and_punctuation(self):
        text = "注意力 机制，让训练更容易并行。这是下一句话。"
        self.assertEqual(marks.find(text, "下一句话"), (18, 22))
        a, b = marks.find(text, "注意力机制让训练更容易并行")
        self.assertEqual(text[a:b], "注意力 机制，让训练更容易并行")
        self.assertIsNone(marks.find(text, "完全不在这里"))
        self.assertIsNone(marks.find(text, "注"), "too short to trust")

    def test_candidates_are_checked_against_the_text(self):
        chunk = marks.sources({"blocks": blocks()})
        taken = {"x1": ["grows quadratically with sequence length, which"]}  # 读者已经划过，和下面一条部分重叠
        raw = json.loads(answer(
            ("b1", "完全用注意力取代了循环结构", "key", "核心主张"),
            ("b1", RESULT[:60], "method", "found in another passage"),
            ("b4", "Our model reaches 28.4 BLEU on WMT 2014 English-to-German", "method", "duplicate of the one above"),
            ("b6", "which limits very long inputs", "limit", "overlaps the reader's highlight"),
            ("b6", "We use $O(n^2)$ memory", "limit", "has math"),
            ("b2", "We stack six … layers", "method", "ellipsis"),
            ("b2", "not in the paper at all", "method", "made up"),
            ("b2", "We stack six identical layers in the encoder", "opinion", "unknown type"),
        ))
        out = marks.candidates(raw, chunk, taken, "Neon")
        self.assertEqual([(c["key"], c["type"]) for c in out], [("a1", "key"), ("r1", "method")])
        first = out[0]
        self.assertEqual(first["quote"], "完全用注意力取代了循环结构")
        self.assertEqual(first["prefix"], "Transformer ")
        self.assertTrue(first["suffix"].startswith("。这让训练"))
        self.assertEqual((first["status"], first["model"], first["why"], first["section"]), ("pending", "Neon", "核心主张", "Abstract"))
        self.assertEqual(out[1]["quote"], RESULT[:60], "a quote is looked up in the other passages when the label is wrong")
        self.assertEqual(marks.candidates(raw, chunk, taken, "Neon"), [], "the same marks are not suggested twice")

    def test_prompt(self):
        chunk = marks.sources({"blocks": blocks()})
        text = marks.prompt({"title_en": "Attention"}, chunk, "concise", "简体中文", "Abstract: x", {"a1": ["已划过的一句话"]})
        self.assertIn("[b1] (p.1, Abstract)", text)
        self.assertIn('already highlighted by the reader (do not mark these again): "已划过的一句话"', text)
        self.assertIn("why: one short sentence in 简体中文", text)
        self.assertIn("at most about one mark per paragraph", text)
        self.assertIn("Propose at most 2 marks", text)
        self.assertNotIn("SECRET", text)


class RunTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.lib = Library(Path(tmp.name) / "library")
        self.paper("attn0001", "Attention Is All You Need")
        self.paper("secret01", "Secret device measurements", tags=["保密项目/器件"])
        self.paper("web00001", "A blog post", source_type="web")
        local_only.set_category(self.lib.root, "保密项目", True)
        self.prompts, self.answers, self.during = [], [], None
        for p in (mock.patch.object(marks, "threading", SimpleNamespace(Thread=SyncThread, Event=threading.Event)),
                  mock.patch.object(engines, "run", self.fake_run),
                  mock.patch("easyread.app.i18n.lang", lambda: "zh")):
            p.start()
            self.addCleanup(p.stop)
        self.cfg = cfg_with(LOCAL)
        p = mock.patch.object(marks.config, "load", lambda: self.cfg)
        p.start()
        self.addCleanup(p.stop)
        for d in (marks._running, marks._info, marks._recent):
            self.addCleanup(d.clear)

    def paper(self, pid, title, source_type="", **item):
        folder = self.lib.root / pid
        folder.mkdir(parents=True)
        meta = {"title_en": title, **({"source_type": source_type} if source_type else {})}
        write_json_atomic(folder / "paper.json", {"meta": meta, "blocks": blocks()})
        write_json_atomic(folder / "item.json", item)

    def fake_run(self, cfg, prompt, cwd, images=None, cancel=None, meter=None):
        self.prompts.append((cfg, prompt, cwd))
        if self.during:
            self.during()
        out = self.answers.pop(0) if self.answers else answer(("b1", "完全用注意力取代了循环结构", "key", "核心主张"))
        if isinstance(out, Exception):
            raise out
        return out

    def saved(self, pid="attn0001"):
        return read_json(self.lib.root / pid / marks.FILE, {})

    def test_run_saves_pending_marks_and_shows_in_the_task_monitor(self):
        view = marks.start(self.lib, "attn0001", {"level": "standard", "model": "neon"})
        cfg, prompt, cwd = self.prompts[-1]
        self.assertEqual((Path(cwd), cfg["engine"]), (self.lib.root / "attn0001", "agy"))
        self.assertIn("Paper: Attention Is All You Need", prompt)
        self.assertEqual([i["quote"] for i in view["items"]], ["完全用注意力取代了循环结构"])
        run = self.saved()["run"]
        self.assertEqual((run["state"], run["done"], run["total"], run["found"], run["model"], run["level"]), ("done", 1, 1, 1, "Neon", "standard"))
        row = [t for t in tasks.overview(self.lib)["tasks"] if t["kind"] == "marks"][0]
        self.assertEqual((row["state"], row["count"], row["url"]), ("done", 1, "/read/attn0001?panel=analysis&view=marks"))

    def test_progress_is_saved_after_each_part(self):
        long = [{"id": f"p{i}", "type": "para", "en": f"Sentence number {i} is long enough to keep. " * 60, "page": 1} for i in range(6)]
        write_json_atomic(self.lib.root / "attn0001" / "paper.json", {"meta": {"title_en": "Long"}, "blocks": long})
        seen = []

        def during():
            run = (self.saved().get("run") or {})
            seen.append((run.get("done"), len(self.saved().get("items") or [])))
            mine = len(self.prompts)
            self.answers.append(answer(("b1", f"Sentence number {(mine - 1) * 2 if mine > 1 else 0} is long enough", "key", "")))
        self.during = during
        marks.start(self.lib, "attn0001", {"level": "detailed"})
        total = self.saved()["run"]["total"]
        self.assertGreater(total, 1)
        self.assertEqual([d for d, _ in seen], list(range(total)), "the run records how many parts are done")
        self.assertEqual(seen[-1][1], total - 1, "marks found so far are saved before the next call")

    def test_a_new_run_replaces_pending_marks_but_remembers_decisions(self):
        marks.start(self.lib, "attn0001", {})
        first = self.saved()["items"][0]["id"]
        view = marks.mark(self.lib, "attn0001", {"ids": [first], "status": "accepted", "notes": {first: "n123"}})
        self.assertEqual((view["items"], view["counts"]["accepted"]), ([], 1))
        self.assertEqual(self.saved()["items"][0]["note"], "n123")
        self.answers += [answer(("b1", "完全用注意力取代了循环结构", "key", "again"), ("b2", "We stack six identical layers in the encoder", "method", "new"))]
        view = marks.start(self.lib, "attn0001", {})
        self.assertEqual([i["key"] for i in view["items"]], ["m1"], "an accepted mark is not suggested again")
        marks.mark(self.lib, "attn0001", {"ids": [view["items"][0]["id"]], "status": "rejected"})
        self.answers += [answer(("b2", "We stack six identical layers in the encoder", "method", "same"), ("b3", "Dropout of 0.1 is applied", "method", "new"))]
        view = marks.start(self.lib, "attn0001", {"section": "h1"})
        self.assertEqual([i["key"] for i in view["items"]], ["l1#0"])
        passages = self.prompts[-1][1].split("<passages>")[1]
        self.assertTrue(passages.startswith("\n[b1] (p.2, 1 Method)"), "a section run only sends that section")
        self.assertEqual(self.saved()["run"]["section_label"], "1 Method")
        back = marks.mark(self.lib, "attn0001", {"ids": [first], "status": "pending"})
        self.assertEqual(len(back["items"]), 2)
        self.assertNotIn("note", [i for i in self.saved()["items"] if i["id"] == first][0])

    def test_existing_highlights_go_into_the_prompt_and_are_not_repeated(self):
        write_json_atomic(self.lib.root / "attn0001" / "reader.json", {"notes": {
            "n1": {"id": "n1", "kind": "highlight", "key": "a1", "quote": "完全用注意力取代了循环结构"},
            "n2": {"id": "n2", "kind": "highlight", "key": "m1", "quote": "deleted one", "deleted": True}}})
        view = marks.start(self.lib, "attn0001", {})
        self.assertIn("do not mark these again): \"完全用注意力取代了循环结构\"", self.prompts[-1][1])
        self.assertNotIn("deleted one", self.prompts[-1][1])
        self.assertEqual(view["items"], [])

    def test_errors_cancel_and_refusals(self):
        self.answers += ["not json", "still not json"]
        marks.start(self.lib, "attn0001", {})
        run = self.saved()["run"]
        self.assertEqual(run["state"], "error")
        self.assertIn("第 1/1 段出错", run["error"])
        self.assertIn("不是 JSON", run["error"])
        self.answers += [engines.EngineError("额度用完了")]
        marks.start(self.lib, "attn0001", {})
        self.assertIn("额度用完了", self.saved()["run"]["error"])

        def cancel_now():
            marks.cancel(self.lib, "attn0001")
        self.during = cancel_now
        marks.start(self.lib, "attn0001", {})
        self.assertEqual(self.saved()["run"]["state"], "cancelled")
        self.during = None

        with self.assertRaisesRegex(ValueError, "网页文章"):
            marks.start(self.lib, "web00001", {})
        with self.assertRaises(ValueError):
            marks.start(self.lib, "attn0001", {"level": "huge"})
        with self.assertRaisesRegex(ValueError, "找不到这一章"):
            marks.start(self.lib, "attn0001", {"section": "nope"})
        marks._running["attn0001"] = threading.Event()
        with self.assertRaisesRegex(ValueError, "已经在划线"):
            marks.start(self.lib, "attn0001", {})
        marks._running.clear()
        with self.assertRaises(ValueError):
            marks.mark(self.lib, "attn0001", {"ids": "all", "status": "accepted"})

    def test_a_run_left_running_by_a_closed_app_shows_as_interrupted(self):
        write_json_atomic(self.lib.root / "attn0001" / marks.FILE, {"run": {"state": "running"}, "items": []})
        self.assertEqual(marks.view(self.lib.ws("attn0001"))["run"]["state"], "error")

    def test_local_only_paper_only_reaches_a_local_model(self):
        panel = marks.panel(self.lib.ws("secret01"), self.cfg)
        self.assertTrue(panel["local_only"])
        self.assertEqual([m["id"] for m in panel["models"]], ["ollama"])
        marks.start(self.lib, "secret01", {"model": "neon"})
        self.assertTrue(local_only.is_local(self.prompts[-1][0]), "a cloud pick is swapped for the local model")

    def test_panel(self):
        self.cfg["chat"]["tasks"] = {"smart_marks": "neon"}
        panel = marks.panel(self.lib.ws("attn0001"), self.cfg)
        self.assertEqual(panel["default"], "neon")
        self.assertEqual(panel["levels"], ["concise", "standard", "detailed"])
        self.assertFalse(panel["web"])
        self.assertEqual(panel["plan"]["all"]["standard"], 1)
        self.assertTrue(marks.panel(self.lib.ws("web00001"), self.cfg)["web"])


if __name__ == "__main__":
    unittest.main()
