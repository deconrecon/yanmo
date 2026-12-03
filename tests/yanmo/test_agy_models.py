"""研墨：agy 模型名单、额度解析，以及推理强度参数。  python -m unittest tests.yanmo.test_agy_models"""
import unittest

from easyread.engines import agent_cli
from easyread.yanmo import agy_models as a

MODELS = """Fetching available models...
gemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-neon-low\tGemini 4 Neon (Low)
gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)
gemini-pro-orchestrator\tOrchestrator (Carbon)
claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)
claude-opus-5-5-low\tClaude Opus 5.5 (Low)
"""
USAGE = """Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-08T07:32:49Z
Gemini Models\tFive Hour Limit Remaining\t99%\t2026-12-02T16:41:58Z
Claude and GPT models\tWeekly Limit Remaining\t62%\t2026-12-08T10:16:57Z
Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z
"""


class AgyModelsTest(unittest.TestCase):
    def test_families_keep_order_and_sort_efforts(self):
        fams = a.parse_models(MODELS)
        self.assertEqual([f["id"] for f in fams], ["gemini-4-neon", "gemini-pro-orchestrator", "claude-opus-5-5"])
        self.assertEqual(fams[0]["name"], "Gemini 4 Neon")
        self.assertEqual(fams[0]["efforts"], ["low", "high", "xhigh"])
        self.assertEqual(fams[1]["efforts"], [])
        self.assertEqual(fams[1]["slugs"], {"": "gemini-pro-orchestrator"})
        self.assertEqual(fams[2]["efforts"], ["low", "medium"])

    def test_split_and_label(self):
        fams = a.parse_models(MODELS)
        self.assertEqual(a.split("gemini-4-neon-xhigh", fams), ("gemini-4-neon", "xhigh"))
        self.assertEqual(a.split("gemini-pro-orchestrator", fams), ("gemini-pro-orchestrator", ""))
        self.assertEqual(a.split("future-model-high", fams), ("future-model", "high"))  # 名单里没有：按后缀拆
        self.assertEqual(a.label("gemini-4-neon-xhigh", fams), "Gemini 4 Neon · XHigh")
        self.assertEqual(a.label("claude-opus-5-5-low", fams), "Claude Opus 5.5 · Low")
        self.assertEqual(a.label("gemini-pro-orchestrator", fams), "Orchestrator (Carbon)")

    def test_usage_pools(self):
        pools = a.parse_usage(USAGE)
        self.assertEqual(len(pools), 4)
        self.assertEqual(pools[0], {"pool": "Gemini Models", "window": "weekly", "remaining": 97, "reset": "2026-12-08T07:32:49Z"})
        self.assertEqual(pools[3]["reset"], "")  # 1970：窗口还没开始
        self.assertEqual(a.remaining("claude-opus-5-5-high", pools), 62)
        self.assertEqual(a.remaining("gemini-4-neon-low", pools), 97)
        self.assertIsNone(a.remaining("claude-opus-5-5-high", []))

    def test_effort_flag_only_when_model_has_no_suffix(self):
        args = agent_cli.build_args("agy", {"model": "gemini-4-neon-high", "reasoning_effort": "low"})
        self.assertNotIn("--effort", args)
        args = agent_cli.build_args("agy", {"model": "gemini-4-neon", "reasoning_effort": "low"})
        self.assertEqual(args[args.index("--effort") + 1], "low")


if __name__ == "__main__":
    unittest.main()
