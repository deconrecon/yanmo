"""研墨：仅本地模型。  python -m unittest tests.yanmo.test_local_only"""
import copy
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from easyread.app import config
from easyread.chat import category_suggestions, chat, chat_models
from easyread.engines import engines
from easyread.library.library import Library
from easyread.library.store import write_json_atomic
from easyread.yanmo import fallback, local_only

LOCAL = {"id": "ollama", "name": "Qwen 本地", "engine": "openai", "preset": "ollama", "model": "qwen3.5:9b", "local": True}
LAN = {"id": "lanbox", "name": "LAN llama.cpp", "engine": "openai", "base_url": "http://lanbox.local:8080/v1", "model": "qwen", "local": True}
CLOUD_API = {"id": "deepseek", "name": "DeepSeek", "engine": "openai", "preset": "deepseek", "model": "deepseek-chat"}


def cfg_with(*cards, local_model=None, fallbacks=None):
    cfg = copy.deepcopy(config.DEFAULTS)
    cfg["chat"]["models"] = [{"id": "opus", "name": "Opus", "engine": "claude", "model": "opus"},
                             {"id": "neon", "name": "Neon", "engine": "agy", "model": "gemini-4-neon-high"}, *cards]
    cfg["engine"] = "agy"
    cfg["agy"]["model"] = "gemini-4-neon-high"
    if local_model:
        cfg["chat"]["local_model"] = local_model
    if fallbacks:
        cfg["chat"]["fallbacks"] = fallbacks
    return cfg


class LocalOnlyTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.lib = Library(Path(tmp.name) / "library")
        self.secret = self.paper("secret01", tags=["保密项目/器件"])
        self.marked = self.paper("marked01", local_only=True)
        self.public = self.paper("public01", tags=["保密项目2"])
        fallback._exhausted.clear()
        self.addCleanup(fallback._exhausted.clear)
        local_only.set_category(self.lib.root, "保密项目", True)

    def paper(self, pid, **item):
        folder = self.lib.root / pid
        folder.mkdir(parents=True)
        write_json_atomic(folder / "paper.json", {"meta": {"title_en": pid}, "blocks": []})
        write_json_atomic(folder / "item.json", item)
        return self.lib.ws(pid)

    # ---------- 标记 ----------
    def test_paper_flag_and_category_with_children(self):
        self.assertTrue(local_only.paper_local(self.secret))  # 子分类里的论文
        self.assertTrue(local_only.paper_local(self.marked))
        self.assertFalse(local_only.paper_local(self.public))  # “保密项目2”不是“保密项目”的子分类
        cats = local_only.categories(self.lib.root)
        self.assertEqual(local_only.reason({"tags": ["保密项目/器件"]}, cats), "保密项目")
        self.assertEqual(local_only.reason({"local_only": True}, cats), "paper")

    def test_unreadable_item_counts_as_local(self):
        (self.public.root / "item.json").write_text("{broken", encoding="utf-8")
        self.assertTrue(local_only.paper_local(self.public))

    def test_rename_moves_the_mark_with_children(self):
        local_only.set_category(self.lib.root, "保密项目/器件/TFT", True)
        local_only.rename_category(self.lib.root, "保密项目", "项目/LAB")
        self.assertEqual(local_only.categories(self.lib.root), ["项目/LAB", "项目/LAB/器件/TFT"])
        local_only.rename_category(self.lib.root, "没有这个", "别的")
        self.assertEqual(len(local_only.categories(self.lib.root)), 2)

    def test_change_and_status(self):
        cfg = cfg_with(LOCAL)
        out = local_only.change(self.lib, cfg, {"paper": "public01", "on": True})
        self.assertEqual(sorted(out["papers"]), ["marked01", "public01"])
        self.assertEqual(out["model"], "Qwen 本地")
        out = local_only.change(self.lib, cfg, {"paper": "public01", "on": False})
        self.assertNotIn("local_only", self.public.load("item"))
        out = local_only.change(self.lib, cfg, {"category": "综述", "on": True})
        self.assertEqual(out["categories"], ["保密项目", "综述"])
        out = local_only.change(self.lib, cfg, {"rename": ["综述", "综述/2026"]})
        self.assertIn("综述/2026", out["categories"])
        for bad in ({"paper": "nope", "on": True}, {"paper": "public01", "on": "yes"}, {"category": "", "on": True}, {}):
            with self.assertRaises(ValueError):
                local_only.change(self.lib, cfg, bad)
        self.assertEqual(local_only.status(self.lib, cfg_with())["model"], "")

    def test_library_summary_carries_the_paper_flag(self):
        self.assertTrue(self.lib.summary(self.marked)["local_only"])
        self.assertFalse(self.lib.summary(self.secret)["local_only"])  # 分类上的标记由页面按分类算

    # ---------- 模型卡片 ----------
    def test_cards_keep_local_flag_only_for_api(self):
        kept = chat_models.sanitize([LOCAL, {**LOCAL, "id": "x", "engine": "codex"}, CLOUD_API])
        self.assertTrue(kept[0]["local"])
        self.assertNotIn("local", kept[1])
        self.assertNotIn("local", kept[2])
        cfg = cfg_with(LOCAL, CLOUD_API)
        self.assertTrue(local_only.is_local(chat_models.engine_cfg(cfg, "ollama")[0]))
        self.assertFalse(local_only.is_local(chat_models.engine_cfg(cfg, "deepseek")[0]))
        self.assertFalse(local_only.is_local(cfg))

    def test_route_picks_the_chosen_local_card(self):
        out, card = local_only.route(cfg_with(LOCAL, LAN, local_model="lanbox"))
        self.assertEqual((out["engine"], out["openai"]["base_url"], card["id"]), ("openai", "http://lanbox.local:8080/v1", "lanbox"))
        self.assertTrue(out[local_only.MARK])
        _, card = local_only.route(cfg_with(LOCAL, LAN, local_model="deepseek"))
        self.assertEqual(card["id"], "ollama", "a cloud card chosen by mistake falls back to the first local card")
        with self.assertRaisesRegex(engines.EngineError, "还没有本地模型"):
            local_only.route(cfg_with(CLOUD_API))

    def test_for_paper_leaves_other_papers_alone(self):
        cfg = cfg_with(LOCAL)
        self.assertIs(local_only.for_paper(cfg, self.public)[0], cfg)
        self.assertEqual(local_only.for_paper(cfg, self.secret)[0]["engine"], "openai")
        with self.assertRaises(ValueError):
            local_only.for_request(cfg_with(), self.secret)

    def test_reader_chat_lists_only_local_models_for_local_papers(self):
        cfg = cfg_with(LOCAL, LAN, CLOUD_API, local_model="lanbox")
        listing = chat_models.listing(cfg)
        self.assertIs(local_only.chat_listing(self.public, listing, cfg), listing)
        out = local_only.chat_listing(self.secret, listing, cfg)
        self.assertEqual([m["id"] for m in out["models"]], ["ollama", "lanbox"])
        self.assertEqual(out["default"], "lanbox")
        self.assertTrue(out["models"][0]["source"].startswith("这篇论文仅用本地模型"))
        none = local_only.chat_listing(self.marked, chat_models.listing(cfg_with(CLOUD_API)), cfg_with(CLOUD_API))
        self.assertEqual((none["models"], none["default"]), ([], ""), "no cloud model is offered when there is no local one")

    # ---------- 最后一道关 ----------
    def test_engines_run_swaps_to_local_by_working_dir(self):
        seen = []
        with mock.patch.object(engines, "_run_checked", side_effect=lambda c, *a: seen.append(c) or "ok"):
            engines.run(cfg_with(LOCAL), "translate", self.secret.root / "babeldoc")
            engines.run(cfg_with(LOCAL), "translate", self.public.root)
        self.assertEqual([c["engine"] for c in seen], ["openai", "agy"])
        self.assertEqual(seen[0]["openai"]["model"], "qwen3.5:9b")

    def test_engines_run_refuses_without_local_model(self):
        with mock.patch.object(engines, "_run_checked") as run:
            with self.assertRaisesRegex(engines.EngineError, "还没有本地模型"):
                engines.run(cfg_with(CLOUD_API), "translate", self.marked.root)
        run.assert_not_called()

    def test_page_images_are_not_sent_to_a_text_only_local_model(self):
        with mock.patch.object(engines, "_run_checked") as run:
            with self.assertRaisesRegex(engines.EngineError, "不看图"):
                engines.run(cfg_with(LOCAL), "read", self.secret.root, [self.secret.root / "pages" / "page-001.webp"])
        run.assert_not_called()

    def test_quota_fallback_stays_local(self):
        cfg, _ = local_only.route(cfg_with(LOCAL, LAN, CLOUD_API, local_model="ollama", fallbacks=["deepseek", "neon", "lanbox"]))
        self.assertEqual([c["openai"]["base_url"] for c in fallback.chain(cfg)][1:], ["http://lanbox.local:8080/v1"])
        self.assertEqual(len(fallback.chain(chat_models.engine_cfg(cfg_with(LOCAL, CLOUD_API, fallbacks=["deepseek"]), "ollama")[0])), 2,
                         "a local model picked for an ordinary paper may still fall back to the cloud")

    def test_errors_say_which_local_model_was_used(self):
        def down(c, *a):
            raise engines.EngineError("连不上 接口（127.0.0.1:11434）")
        with mock.patch.object(engines, "_run_checked", side_effect=down):
            with self.assertRaisesRegex(engines.EngineError, r"11434）（这篇论文仅用本地模型，用的是“Qwen 本地”）"):
                engines.run(cfg_with(LOCAL), "translate", self.secret.root)
            with self.assertRaises(engines.EngineError) as plain:
                engines.run(cfg_with(LOCAL), "translate", self.public.root)
        self.assertNotIn("仅用本地模型", str(plain.exception), "ordinary papers keep the original message")
        cfg, _ = local_only.route(cfg_with(LOCAL))
        with mock.patch("easyread.engines.netcheck.problem", return_value="连不上 接口（127.0.0.1:11434）"):
            with self.assertRaisesRegex(engines.EngineError, "用的是“Qwen 本地”"):
                local_only.check(cfg)
        with mock.patch("easyread.engines.netcheck.problem", side_effect=AssertionError("not called")):
            local_only.check(cfg_with(LOCAL))  # 没改用本地模型的任务不试连

    def test_marked_cloud_config_is_refused(self):
        cfg = {**cfg_with(), local_only.MARK: True}
        with self.assertRaisesRegex(engines.EngineError, "不能发给云端"):
            local_only.guard(cfg, None)

    def test_chat_stream_swaps_to_local(self):
        sent = []

        def fake_stream(o, text, cancel, meter, images=None):
            sent.append(o)
            yield "答"
        with mock.patch("easyread.chat.chat.netcheck.problem", return_value=None), \
                mock.patch("easyread.chat.chat.openai_api.stream", side_effect=fake_stream), \
                mock.patch("easyread.chat.chat._stream_claude") as claude:
            ecfg, _ = chat_models.engine_cfg(cfg_with(LOCAL), "opus")
            self.assertEqual(list(chat.stream(ecfg, "问", self.secret.root, threading.Event())), ["答"])
        claude.assert_not_called()
        self.assertEqual(sent[0]["model"], "qwen3.5:9b")

    # ---------- 几篇一起的任务 ----------
    def test_library_tasks_skip_local_papers_for_cloud_models(self):
        items = self.lib.list()
        cloud, local = cfg_with(LOCAL), chat_models.engine_cfg(cfg_with(LOCAL), "ollama")[0]
        self.assertEqual(sorted(i["id"] for i in local_only.keep(items, cloud, self.lib.root)), ["public01"])
        self.assertEqual(len(local_only.keep(items, local, self.lib.root)), 3)
        self.assertEqual(local_only.keep_ids(["secret01", "public01", "marked01"], cloud, self.lib.root), ["public01"])

    def test_category_suggestions_do_not_quote_local_titles(self):
        write_json_atomic(self.public.root / "item.json", {"tags": ["综述"]})
        write_json_atomic(self.secret.root / "item.json", {"tags": ["保密项目/器件", "综述"]})
        write_json_atomic(self.marked.root / "item.json", {})
        cloud = cfg_with(LOCAL)
        payload = category_suggestions._materials(self.lib, self.marked, cloud)
        titles = [t for c in payload["categories"] for t in c["examples"]]
        self.assertIn("public01", titles)
        self.assertNotIn("secret01", titles)


if __name__ == "__main__":
    unittest.main()
