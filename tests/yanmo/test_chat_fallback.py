"""研墨：问 AI 逐字回答额度用完时按备用链切换模型。  python -m unittest tests.yanmo.test_chat_fallback"""
import copy
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from easyread.app import config
from easyread.chat import chat, chat_models
from easyread.engines import engines
from easyread.yanmo import agy_models, fallback


def cfg_with(fallbacks=None, card_id="opus"):
    cfg = copy.deepcopy(config.DEFAULTS)
    cfg["chat"]["models"] = [
        {"id": "opus", "name": "Claude Opus", "engine": "claude", "model": "opus"},
        {"id": "ds", "name": "DeepSeek", "engine": "openai", "preset": "deepseek", "base_url": "https://api.deepseek.com/v1", "model": "deepseek-chat"},
        {"id": "gpt", "name": "GPT", "engine": "codex", "model": "gpt-5.4"},
        {"id": "neon", "name": "Neon", "engine": "agy", "model": "gemini-4-neon-high"},
    ]
    cfg["chat"]["default"] = card_id
    if fallbacks is not None:
        cfg["chat"]["fallbacks"] = list(fallbacks)
    ecfg, _ = chat_models.engine_cfg(cfg, card_id)
    return ecfg



class _Seen(list):
    """记下 on_model 报的（模型名, 是否备用模型）：备用模型报名时要带 fallback=True，免得记成原卡片别名的实际模型。"""

    def __call__(self, name, fallback=False):
        self.append((name, fallback))

    def __bool__(self):  # 空列表也要算“传了回调”，代码里是 if on_model
        return True

class ChatFallbackTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cwd = Path(tmp.name)
        fallback._exhausted.clear()
        agy_models._usage_cache.clear()
        self.addCleanup(fallback._exhausted.clear)
        self.addCleanup(agy_models._usage_cache.clear)
        for p in (mock.patch.object(fallback.threading, "Thread"),
                  mock.patch("easyread.chat.chat.netcheck.problem", return_value=None)):
            p.start()
            self.addCleanup(p.stop)

    def test_429_switches_to_fallback_and_yields_only_second(self):
        seen_models = _Seen()
        calls = []

        def fake_claude(c, text, cwd, cancel, on_model=None, meter=None):
            calls.append(("claude", c.get("model")))
            raise engines.EngineError("接口返回 429：rate limit")
            yield  # pragma: no cover

        def fake_openai(o, text, cancel, meter=None, images=None):
            calls.append(("openai", o.get("model")))
            yield "第二"
            yield "回答"

        ecfg = cfg_with(["ds"])
        with mock.patch("easyread.chat.chat._stream_claude", side_effect=fake_claude), \
                mock.patch("easyread.chat.chat.openai_api.stream", side_effect=fake_openai):
            out = list(chat.stream(ecfg, "问", self.cwd, threading.Event(), on_model=seen_models))
        self.assertEqual(out, ["第二", "回答"])
        self.assertEqual(calls, [("claude", "opus"), ("openai", "deepseek-chat")])
        self.assertEqual(seen_models, [("deepseek-chat", True)])
        self.assertTrue(fallback.blocked(ecfg))
        self.assertEqual(ecfg["chat"]["fallbacks"], ["ds"], "original config is not mutated")

        # 第一个已被记成用完：下一次直接走第二个
        calls.clear()
        seen_models.clear()
        with mock.patch("easyread.chat.chat._stream_claude", side_effect=fake_claude), \
                mock.patch("easyread.chat.chat.openai_api.stream", side_effect=fake_openai):
            out2 = list(chat.stream(cfg_with(["ds"]), "再问", self.cwd, threading.Event(), on_model=seen_models))
        self.assertEqual(out2, ["第二", "回答"])
        self.assertEqual(calls, [("openai", "deepseek-chat")])
        self.assertEqual(seen_models, [("deepseek-chat", True)])

    def test_quota_error_after_partial_output_raises_as_is(self):
        def fake_claude(c, text, cwd, cancel, on_model=None, meter=None):
            yield "前半段"
            raise engines.EngineError("usage limit")

        ecfg = cfg_with(["ds"])
        got = []
        with mock.patch("easyread.chat.chat._stream_claude", side_effect=fake_claude), \
                mock.patch("easyread.chat.chat.openai_api.stream") as openai_stream:
            with self.assertRaisesRegex(engines.EngineError, "usage limit"):
                for piece in chat.stream(ecfg, "问", self.cwd, threading.Event()):
                    got.append(piece)
        self.assertEqual(got, ["前半段"])
        openai_stream.assert_not_called()
        self.assertFalse(fallback._exhausted)

    def test_non_quota_and_output_limit_errors_raise_as_is(self):
        def fake_claude(c, text, cwd, cancel, on_model=None, meter=None):
            raise engines.EngineError("找不到 Claude Code 命令")
            yield  # pragma: no cover

        with mock.patch("easyread.chat.chat._stream_claude", side_effect=fake_claude), \
                mock.patch("easyread.chat.chat.openai_api.stream") as openai_stream:
            with self.assertRaisesRegex(engines.EngineError, "找不到 Claude Code 命令"):
                list(chat.stream(cfg_with(["ds"]), "问", self.cwd, threading.Event()))
        openai_stream.assert_not_called()
        self.assertFalse(fallback._exhausted)

        def fake_openai_limit(o, text, cancel, meter=None, images=None):
            raise engines.OutputLimitReached("output truncated")
            yield  # pragma: no cover

        with mock.patch("easyread.chat.chat.openai_api.stream", side_effect=fake_openai_limit), \
                mock.patch("easyread.chat.chat._stream_claude") as claude_stream:
            with self.assertRaises(engines.OutputLimitReached):
                list(chat.stream(cfg_with(["opus"], card_id="ds"), "问", self.cwd, threading.Event()))
        claude_stream.assert_not_called()

    def test_no_fallbacks_behaves_as_before(self):
        calls = []

        def fake_claude(c, text, cwd, cancel, on_model=None, meter=None):
            calls.append(c.get("model"))
            raise engines.EngineError("接口返回 429")
            yield  # pragma: no cover

        with mock.patch("easyread.chat.chat._stream_claude", side_effect=fake_claude):
            with self.assertRaisesRegex(engines.EngineError, "429"):
                list(chat.stream(cfg_with([]), "问", self.cwd, threading.Event()))
        self.assertEqual(calls, ["opus"])
        self.assertFalse(fallback._exhausted)

        def ok_claude(c, text, cwd, cancel, on_model=None, meter=None):
            if on_model:
                on_model("claude-opus-5-5")
            yield "你好"
            yield "世界"

        seen = _Seen()
        with mock.patch("easyread.chat.chat._stream_claude", side_effect=ok_claude):
            out = list(chat.stream(cfg_with([]), "问", self.cwd, threading.Event(), on_model=seen))
        self.assertEqual(out, ["你好", "世界"])
        self.assertEqual(seen, [("claude-opus-5-5", False)])

    def test_fallback_to_engines_run_clears_fallbacks_and_handles_library_scope(self):
        seen_models = _Seen()
        captured_cfg = []

        def fake_claude(c, text, cwd, cancel, on_model=None, meter=None):
            raise engines.EngineError("session limit")
            yield  # pragma: no cover

        def fake_run(options, text, cwd, images, cancel, meter):
            captured_cfg.append(options)
            return "来自 codex"

        ecfg = cfg_with(["gpt"])
        with mock.patch("easyread.chat.chat._stream_claude", side_effect=fake_claude), \
                mock.patch("easyread.chat.chat.engines.run", side_effect=fake_run):
            out = list(chat.stream(ecfg, "问", self.cwd, threading.Event(), on_model=seen_models))
        self.assertEqual(out, ["来自 codex"])
        self.assertEqual(seen_models, [("gpt-5.4", True)])
        self.assertEqual(captured_cfg[0]["chat"]["fallbacks"], [], "fallback copy clears chat.fallbacks")
        self.assertEqual(ecfg["chat"]["fallbacks"], ["gpt"], "original config keeps chat.fallbacks")

        # library_scope 分支同样按备用链切换，且不修改原配置
        fallback._exhausted.clear()
        seen_models.clear()
        lib_calls = []

        def fake_lib_run(options, text, cwd, images, cancel, meter):
            lib_calls.append((options["engine"], options["chat"]["fallbacks"]))
            raise engines.EngineError("RESOURCE_EXHAUSTED")

        def fake_openai(o, text, cancel, meter=None, images=None):
            lib_calls.append(("openai", o.get("model")))
            yield "全库回答"

        ecfg_lib = cfg_with(["ds"])
        with mock.patch("easyread.chat.chat.engines.run", side_effect=fake_lib_run), \
                mock.patch("easyread.chat.chat.openai_api.stream", side_effect=fake_openai):
            out_lib = list(chat.stream(ecfg_lib, "问全库", self.cwd, threading.Event(), on_model=seen_models, library_scope=True))
        self.assertEqual(out_lib, ["全库回答"])
        self.assertEqual(lib_calls, [("claude", []), ("openai", "deepseek-chat")])
        self.assertEqual(seen_models, [("deepseek-chat", True)])

    def test_all_blocked_tries_first_and_last_error_passes_netcheck_explain(self):
        ecfg = cfg_with(["ds"])
        alt = fallback.chain(ecfg)[1]
        fallback.mark_exhausted(ecfg)
        fallback.mark_exhausted(alt)
        calls = []

        def fake_claude(c, text, cwd, cancel, on_model=None, meter=None):
            calls.append("claude")
            raise engines.EngineError("接口返回 429")
            yield  # pragma: no cover

        with mock.patch("easyread.chat.chat._stream_claude", side_effect=fake_claude), \
                mock.patch("easyread.chat.chat.openai_api.stream") as openai_stream, \
                mock.patch("easyread.chat.chat.netcheck.explain", side_effect=lambda c, msg: msg + " [explained]") as explain:
            with self.assertRaisesRegex(engines.EngineError, r"429 \[explained\]"):
                list(chat.stream(ecfg, "问", self.cwd, threading.Event()))
        self.assertEqual(calls, ["claude"])
        openai_stream.assert_not_called()
        explain.assert_called_once()


if __name__ == "__main__":
    unittest.main()
