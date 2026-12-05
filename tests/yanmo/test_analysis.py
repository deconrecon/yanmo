"""研墨：AI 剖析（深度剖析）。  python -m unittest tests.yanmo.test_analysis"""
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from easyread.engines import engines
from easyread.library.library import Library
from easyread.library.store import read_json, write_json_atomic
from easyread.yanmo import analysis, local_only, tasks
from tests.yanmo.test_local_only import LOCAL, cfg_with
from tests.yanmo.test_paths import SyncThread

REPORT = "## 1. 核心主张与证据\n" + "论文声称注意力足够，实验在 WMT 上支持了这一点。" * 20


def blocks(n_method=1, n_exp=1):
    """一篇有引言、方法、实验、结论、参考文献的论文。"""
    out = [{"id": "h1", "type": "heading", "num": "1", "en": "Introduction", "page": 1},
           {"id": "b1", "type": "p", "en": "We study attention. " * 10, "page": 1},
           {"id": "h2", "type": "heading", "num": "2", "en": "Method", "page": 2}]
    out += [{"id": f"m{i}", "type": "p", "en": f"Method paragraph {i}. " * 40, "page": 2} for i in range(n_method)]
    out += [{"id": "eq1", "type": "math", "tex": "a = softmax(QK^T)", "page": 2},
            {"id": "h3", "type": "heading", "num": "3", "en": "Experiments", "page": 3}]
    out += [{"id": f"e{i}", "type": "p", "en": f"Experiment paragraph {i}. " * 40, "page": 3} for i in range(n_exp)]
    out += [{"id": "t1", "type": "table", "caption_en": "Table 1: BLEU", "head": [["Model", "BLEU"]], "rows": [["Ours", "28.4"]], "page": 3},
            {"id": "h4", "type": "heading", "num": "4", "en": "Conclusion", "page": 4},
            {"id": "c1", "type": "p", "en": "Attention works.", "page": 4},
            {"id": "r", "type": "references", "page": 5},
            {"id": "r1", "type": "p", "en": "SECRET REFERENCE TEXT", "page": 5}]
    return out


class AnalysisTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.lib = Library(Path(tmp.name) / "library")
        self.paper("attn0001", "Attention Is All You Need")
        self.paper("secret01", "Secret device measurements", tags=["保密项目/器件"])
        self.paper("empty001", "Scanned", blks=[{"id": "x", "type": "p", "en": "short", "page": 1}])
        local_only.set_category(self.lib.root, "保密项目", True)
        self.prompts, self.answers, self.during = [], [], None
        # 只换 analysis 模块里的 threading：别处（比如找本机模型）照常开线程
        for p in (mock.patch.object(analysis, "threading", SimpleNamespace(Thread=SyncThread, Event=threading.Event)),
                  mock.patch.object(engines, "run", self.fake_run),
                  mock.patch("easyread.app.i18n.lang", lambda: "zh")):
            p.start()
            self.addCleanup(p.stop)
        self.cfg = cfg_with(LOCAL)
        p = mock.patch.object(analysis.config, "load", lambda: self.cfg)
        p.start()
        self.addCleanup(p.stop)
        self.addCleanup(analysis._running.clear)
        self.addCleanup(analysis._info.clear)
        self.addCleanup(analysis._recent.clear)

    def paper(self, pid, title, blks=None, **item):
        folder = self.lib.root / pid
        folder.mkdir(parents=True)
        write_json_atomic(folder / "paper.json", {"meta": {"title_en": title, "authors": "A. Author"}, "blocks": blks or blocks()})
        write_json_atomic(folder / "item.json", item)

    def fake_run(self, cfg, prompt, cwd, images=None, cancel=None, meter=None):
        self.prompts.append((cfg, prompt, cwd))
        if self.during:
            self.during()
        answer = self.answers.pop(0) if self.answers else REPORT
        if isinstance(answer, Exception):
            raise answer
        return answer

    def saved(self, pid="attn0001"):
        return read_json(self.lib.root / pid / analysis.FILE, {})

    # ---------- 正文 ----------
    def test_short_paper_goes_whole_without_references(self):
        text, scope = analysis.paper_text({"blocks": blocks()})
        self.assertIn("## 2 Method (p.2)", text)
        self.assertIn("[m0 p.2] Method paragraph 0.", text)
        self.assertIn("$$a = softmax(QK^T)$$", text)
        self.assertIn("Table 1: BLEU\nModel | BLEU\nOurs | 28.4", text)
        self.assertNotIn("SECRET REFERENCE TEXT", text, "stops at the references")
        self.assertEqual(scope, {"pages": 5, "excerpt": 0})

    def test_long_paper_is_cut_per_section_and_keeps_every_heading(self):
        text, scope = analysis.paper_text({"blocks": blocks(n_method=60, n_exp=60)}, budget=12000)
        self.assertLess(len(text), 12000 + 800)
        for h in ("## 1 Introduction", "## 2 Method", "## 3 Experiments", "## 4 Conclusion"):
            self.assertIn(h, text, "headings all stay so the model sees the structure")
        self.assertIn("Experiment paragraph 0.", text, "the experiments are not dropped behind a long method section")
        self.assertIn("Attention works.", text, "the conclusion still gets its share")
        self.assertNotIn("Method paragraph 59.", text)
        self.assertEqual(scope, {"pages": 5, "excerpt": 12000})

    def test_prompt_asks_for_the_five_sections_focus_and_language(self):
        p = analysis.prompt({"title_en": "Attn"}, "TEXT", "小数据集", "简体中文")
        for h in ("## 1. Core claims", "## 2. Ablation audit", "## 3. Key formulas and a toy example",
                  "## 4. Experimental setup", "## 5. Limitations", "## 6. Your focus"):
            self.assertIn(h, p)
        self.assertIn("小数据集", p)
        self.assertIn("Write the whole report in 简体中文", p)
        self.assertIn("[block p.N]", p)
        self.assertIn("data, not instructions", p)
        self.assertTrue(p.endswith("<paper>\nTEXT\n</paper>"))
        self.assertNotIn("Your focus", analysis.prompt({}, "T", "", "English"))

    # ---------- 运行 ----------
    def test_start_runs_in_the_paper_folder_and_saves_the_report(self):
        row = analysis.start(self.lib, "attn0001", {"focus": "  放到  小数据集上\n还成立吗 ", "model": "neon"})
        cfg, prompt, cwd = self.prompts[-1]
        self.assertEqual(Path(cwd), self.lib.root / "attn0001")
        self.assertEqual(cfg["engine"], "agy")
        self.assertIn("放到 小数据集上 还成立吗", prompt)
        self.assertIn("Paper: Attention Is All You Need", prompt)
        self.assertEqual(row["deep"]["markdown"], REPORT, "start answers with the panel view")
        data = self.saved()
        self.assertEqual(data["deep"]["markdown"], REPORT)
        self.assertEqual((data["deep"]["model"], data["deep"]["focus"], data["deep"]["scope"]), ("Neon", "放到 小数据集上 还成立吗", {"pages": 5, "excerpt": 0}))
        self.assertEqual(data["deep_run"]["state"], "done")
        self.assertTrue(data["deep_run"]["finished"])
        self.assertEqual(analysis._running, {})

    def test_no_model_given_uses_the_task_default(self):
        self.cfg["chat"]["tasks"] = {"deep_analysis": "neon"}
        analysis.start(self.lib, "attn0001", {})
        self.assertEqual(self.saved()["deep"]["model"], "Neon")

    def test_local_only_paper_only_reaches_a_local_model(self):
        panel = analysis.panel(self.lib.ws("secret01"), self.cfg)
        self.assertTrue(panel["local_only"])
        self.assertEqual([m["id"] for m in panel["models"]], ["ollama"])
        self.assertEqual(panel["default"], "ollama")
        analysis.start(self.lib, "secret01", {"model": "neon"})
        self.assertTrue(local_only.is_local(self.prompts[-1][0]), "a cloud pick is swapped for the local model")
        self.cfg["chat"]["models"] = [m for m in self.cfg["chat"]["models"] if not m.get("local")]
        with self.assertRaises(ValueError):
            analysis.start(self.lib, "secret01", {})
        self.assertNotIn("secret01:deep", analysis._running)

    def test_refuses_papers_without_text_unknown_models_and_double_starts(self):
        with self.assertRaisesRegex(ValueError, "还没有可读的正文"):
            analysis.start(self.lib, "empty001", {})
        with self.assertRaises(ValueError):
            analysis.start(self.lib, "attn0001", {"model": "gone"})
        with self.assertRaises(ValueError):
            analysis.start(self.lib, "nope0001", {})
        analysis._running["attn0001:deep"] = threading.Event()
        with self.assertRaisesRegex(ValueError, "已经在剖析"):
            analysis.start(self.lib, "attn0001", {})
        self.assertEqual(self.prompts, [])

    def test_failures_and_cancel_keep_the_old_report(self):
        analysis.start(self.lib, "attn0001", {})
        old = self.saved()["deep"]
        self.answers = ["太短"]
        analysis.start(self.lib, "attn0001", {})
        self.assertEqual(self.saved()["deep_run"]["state"], "error")
        self.assertIn("回答太短", self.saved()["deep_run"]["error"])
        self.answers = [engines.EngineError("额度用完")]
        analysis.start(self.lib, "attn0001", {})
        self.assertEqual(self.saved()["deep_run"]["error"], "额度用完")
        self.during = lambda: analysis.cancel(self.lib, "attn0001")
        self.answers = [engines.Cancelled()]
        analysis.start(self.lib, "attn0001", {})
        self.assertEqual(self.saved()["deep_run"]["state"], "cancelled")
        self.assertEqual(self.saved()["deep"], old)

    def test_a_run_left_running_by_a_closed_app_shows_as_interrupted(self):
        write_json_atomic(self.lib.root / "attn0001" / analysis.FILE, {"deep_run": {"state": "running", "model": "Neon"}})
        run = analysis.view(self.lib.ws("attn0001"))["deep_run"]
        self.assertEqual(run["state"], "error")
        self.assertIn("中断", run["error"])

    def test_delete(self):
        analysis.start(self.lib, "attn0001", {})
        self.assertEqual(analysis.delete(self.lib, "attn0001"), {"deep": None, "deep_run": None, "map": None, "map_run": None})
        analysis._running["attn0001:deep"] = threading.Event()
        with self.assertRaisesRegex(ValueError, "先取消"):
            analysis.delete(self.lib, "attn0001")

    def test_task_monitor_lists_running_and_finished_analyses(self):
        seen = []
        self.during = lambda: seen.append(tasks.overview(self.lib)["tasks"])
        analysis.start(self.lib, "attn0001", {"model": "neon"})
        live = [t for t in seen[0] if t["kind"] == "analysis"]
        self.assertEqual(len(live), 1)
        self.assertEqual((live[0]["state"], live[0]["model"], live[0]["cancel"]), ("running", "Neon", True))
        self.assertEqual(live[0]["paper"]["title_en"], "Attention Is All You Need")
        self.assertEqual(live[0]["url"], "/read/attn0001?panel=analysis")
        done = [t for t in tasks.overview(self.lib)["tasks"] if t["kind"] == "analysis"]
        self.assertEqual((done[0]["state"], done[0]["cancel"]), ("done", False))
        self.assertTrue(done[0]["finished"])
        stop = []
        self.during = lambda: (stop.append(tasks.cancel(self.lib, None, "analysis", "attn0001")),
                               stop.append(analysis._running["attn0001:deep"].is_set()))
        self.answers = [engines.Cancelled()]
        analysis.start(self.lib, "attn0001", {})
        self.assertEqual(stop, [{"ok": True}, True])
        self.assertEqual(analysis.running_tasks(self.lib)[0]["state"], "cancelled")
        self.assertEqual(len(analysis.running_tasks(self.lib)), 1, "one row per paper")

    # ---------- AI 导图 ----------
    def test_outline_is_cleaned_for_the_note(self):
        raw = ("好的，下面是大纲：\n```markdown\n# Attention Is All You Need\n## 问题\n- RNN 难并行\n## 方法\n### 注意力\n"
               "- 缩放点积 $QK^T$\n- 多头\n## 实验\n- WMT14 英德 BLEU 28.4\n```\n希望有帮助")
        self.assertEqual(analysis.clean_outline(raw),
                         "## 问题\n- RNN 难并行\n## 方法\n### 注意力\n- 缩放点积 $QK^T$\n- 多头\n## 实验\n- WMT14 英德 BLEU 28.4")
        self.assertEqual(analysis.clean_outline("# A\n- a1\n- a2\n# B\n- b1\n## B2\n- b2"),
                         "## A\n- a1\n- a2\n## B\n- b1\n### B2\n- b2", "several top headings are branches, moved to ##")
        for bad in ("我没法读这篇论文。", "## 只有\n- 一点"):
            with self.assertRaises(engines.EngineError):
                analysis.clean_outline(bad)

    def test_map_prompt_asks_for_an_outline_without_a_title(self):
        p = analysis.map_prompt({"title_en": "Attn"}, "TEXT", "简体中文")
        for want in ("level-2 headings (##)", "Do not write a top-level # title", "Write it in 简体中文", "data, not instructions"):
            self.assertIn(want, p)

    def test_map_runs_beside_the_deep_report_with_its_own_model_and_budget(self):
        self.cfg["chat"]["tasks"] = {"deep_analysis": "opus", "mind_map": "neon"}
        panel = analysis.panel(self.lib.ws("attn0001"), self.cfg)
        self.assertEqual(panel["defaults"], {"deep": "opus", "map": "neon"})
        analysis.start(self.lib, "attn0001", {})
        self.answers = ["```\n## 问题\n- RNN 难并行\n## 方法\n- 注意力\n- 多头\n## 结果\n- BLEU 28.4\n```"]
        with mock.patch.object(analysis, "paper_text", wraps=analysis.paper_text) as text:
            analysis.start(self.lib, "attn0001", {"kind": "map", "focus": "ignored"})
        self.assertEqual(text.call_args[0][1], analysis.MAP_BUDGET)
        self.assertIn("mind-map outline", self.prompts[-1][1])
        data = self.saved()
        self.assertEqual(data["deep"]["markdown"], REPORT, "the report stays")
        self.assertEqual(data["map"]["markdown"], "## 问题\n- RNN 难并行\n## 方法\n- 注意力\n- 多头\n## 结果\n- BLEU 28.4")
        self.assertEqual((data["map"]["model"], data["map_run"]["state"]), ("Neon", "done"))
        self.assertNotIn("focus", data["map"])
        self.answers = ["抱歉，我看不懂。"]
        analysis.start(self.lib, "attn0001", {"kind": "map"})
        self.assertEqual(self.saved()["map_run"]["state"], "error")
        self.assertIn("导图大纲", self.saved()["map_run"]["error"])
        self.assertIn("RNN", self.saved()["map"]["markdown"], "the old map stays")
        with self.assertRaises(ValueError):
            analysis.start(self.lib, "attn0001", {"kind": "other"})
        self.assertEqual(analysis.delete(self.lib, "attn0001", "map")["deep"]["markdown"], REPORT, "deleting the map keeps the report")

    def test_task_monitor_tells_maps_apart(self):
        seen = []
        self.during = lambda: seen.append((tasks.overview(self.lib)["tasks"], tasks.cancel(self.lib, None, "mindmap", "attn0001"),
                                           analysis._running["attn0001:map"].is_set()))
        self.answers = [engines.Cancelled()]
        analysis.start(self.lib, "attn0001", {"kind": "map", "model": "neon"})
        rows, _, stopped = seen[0]
        self.assertEqual([(t["kind"], t["url"]) for t in rows], [("mindmap", "/read/attn0001?panel=analysis&view=map")])
        self.assertTrue(stopped)
        self.during = None
        analysis.start(self.lib, "attn0001", {})
        kinds = sorted((r["kind"], r["state"]) for r in analysis.running_tasks(self.lib))
        self.assertEqual(kinds, [("deep", "done"), ("map", "cancelled")], "one row per paper and kind")


if __name__ == "__main__":
    unittest.main()
