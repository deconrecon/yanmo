"""研墨：额度用完按备用顺序换模型。  python -m unittest tests.yanmo.test_fallback"""
import copy
import time
import unittest
from pathlib import Path
from unittest import mock

from easyread.app import config
from easyread.engines import engines
from easyread.yanmo import agy_models, fallback


def cfg_with(fallbacks=None, engine="agy", model="gemini-4-neon-high"):
    cfg = copy.deepcopy(config.DEFAULTS)
    cfg["chat"]["models"] = [
        {"id": "neon", "name": "Neon", "engine": "agy", "model": "gemini-4-neon-high"},
        {"id": "neon-low", "name": "Neon low", "engine": "agy", "model": "gemini-4-neon-low"},
        {"id": "opus", "name": "Opus", "engine": "agy", "model": "claude-opus-5-5-high"},
        {"id": "gpt", "name": "GPT", "engine": "codex", "model": ""},
    ]
    cfg["chat"]["default"] = "neon"
    cfg["engine"] = engine
    cfg[engine]["model"] = model
    if fallbacks is not None:
        cfg["chat"]["fallbacks"] = fallbacks
    return cfg


class FallbackTest(unittest.TestCase):
    def setUp(self):
        fallback._exhausted.clear()
        agy_models._usage_cache.clear()
        self.addCleanup(fallback._exhausted.clear)
        self.addCleanup(agy_models._usage_cache.clear)
        patcher = mock.patch.object(fallback.threading, "Thread")  # 出错时刷新额度的后台线程不真去跑 agy
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_quota_messages(self):
        for msg in ("You've hit your session limit", "RESOURCE_EXHAUSTED: Quota exceeded", "接口返回 429",
                    "Claude Code 出错（用量到上限了，等额度恢复后点“重试”，或在设置里换个引擎）", "余额不足"):
            self.assertTrue(fallback.is_quota(msg), msg)
        for msg in ("第 429 页没有译出来", "找不到 agy 命令", "接口返回 404"):
            self.assertFalse(fallback.is_quota(msg), msg)

    def test_no_fallbacks_calls_once_and_raises(self):
        calls = []

        def fn(c):
            calls.append(c["agy"]["model"])
            raise engines.EngineError("usage limit")
        with self.assertRaises(engines.EngineError):
            fallback.call(cfg_with(), None, fn)
        self.assertEqual(calls, ["gemini-4-neon-high"])

    def test_quota_error_moves_to_next_pool(self):
        calls = []

        def fn(c):
            calls.append((c["engine"], c[c["engine"]].get("model")))
            if c["engine"] == "agy" and c["agy"]["model"].startswith("gemini"):
                raise engines.EngineError("RESOURCE_EXHAUSTED")
            return "ok"
        # neon-low 和原模型同一个 Gemini 额度池，不放进备用链
        out = fallback.call(cfg_with(["neon-low", "opus", "gpt"]), None, fn)
        self.assertEqual(out, "ok")
        self.assertEqual(calls, [("agy", "gemini-4-neon-high"), ("agy", "claude-opus-5-5-high")])
        # 记住了 Gemini 池用完：下一次直接用备用的
        calls.clear()
        fallback.call(cfg_with(["opus"]), None, fn)
        self.assertEqual(calls, [("agy", "claude-opus-5-5-high")])

    def test_other_errors_do_not_switch(self):
        def fn(c):
            raise engines.EngineError("找不到 agy 命令")
        with self.assertRaisesRegex(engines.EngineError, "找不到"):
            fallback.call(cfg_with(["opus"]), None, fn)
        self.assertFalse(fallback._exhausted)

    def test_low_cached_quota_skips_without_calling(self):
        agy_models._usage_cache.update({"pools": [{"pool": "Gemini Models", "window": "5h", "remaining": 2, "reset": ""}],
                                        "checked": time.time()})
        calls = []
        fallback.call(cfg_with(["opus"]), None, lambda c: calls.append(c["agy"]["model"]) or "ok")
        self.assertEqual(calls, ["claude-opus-5-5-high"])

    def test_everything_blocked_still_tries_the_original(self):
        agy_models._usage_cache.update({"pools": [{"pool": "Gemini Models", "window": "5h", "remaining": 0, "reset": ""},
                                                  {"pool": "Claude and GPT models", "window": "5h", "remaining": 0, "reset": ""}],
                                        "checked": time.time()})
        calls = []
        fallback.call(cfg_with(["opus"]), None, lambda c: calls.append(c["agy"]["model"]) or "ok")
        self.assertEqual(calls, ["gemini-4-neon-high"])

    def test_images_only_switch_to_same_image_mode(self):
        cfg = cfg_with(["gpt", "opus"])
        options = fallback.chain(cfg, [Path("p1.png")])
        self.assertEqual([c["engine"] for c in options], ["agy", "agy"])  # codex 收图方式不同，跳过
        self.assertEqual(len(fallback.chain(cfg, None)), 3)

    def test_engines_run_goes_through_fallback(self):
        cfg = cfg_with(["opus"])
        seen = []

        def fake(c, *a, **k):
            seen.append(c["agy"]["model"])
            if len(seen) == 1:
                raise engines.EngineError("usage limit")
            return "done"
        with mock.patch.object(engines, "_run_checked", side_effect=fake):
            self.assertEqual(engines.run(cfg, "hi", Path(".")), "done")
        self.assertEqual(seen, ["gemini-4-neon-high", "claude-opus-5-5-high"])

    def test_sanitize(self):
        models = cfg_with()["chat"]["models"]
        self.assertEqual(fallback.sanitize(["opus", "gone", "opus", "gpt", "neon", "neon-low"], models), ["opus", "gpt", "neon"])
        self.assertEqual(fallback.sanitize("opus", models), [])


if __name__ == "__main__":
    unittest.main()
