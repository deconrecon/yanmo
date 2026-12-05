"""研墨：模型卡片可选显示名（display_name）。  python -m unittest tests.yanmo.test_model_display_name"""
import copy
import unittest
from unittest import mock

from easyread.app import config
from easyread.chat import chat_models
from easyread.server import settings_api


class ModelDisplayNameTest(unittest.TestCase):
    def test_sanitize_keeps_optional_display_name_and_preserves_legacy_cards(self):
        legacy = {"id": "opus", "name": "Claude Opus", "engine": "claude", "model": "opus"}
        named = {"id": "neon", "name": "Neon 快译", "display_name": "  Neon 快译  ", "engine": "agy", "model": "gemini-4-neon-low"}
        blank = {"id": "gpt", "name": "GPT", "display_name": "   ", "engine": "codex", "model": ""}
        out = chat_models.sanitize([legacy, named, blank])
        self.assertNotIn("display_name", out[0])
        self.assertEqual(out[0]["name"], "Claude Opus")
        self.assertEqual(out[1]["display_name"], "Neon 快译")
        self.assertEqual(out[1]["name"], "Neon 快译")
        self.assertNotIn("display_name", out[2])

    def test_label_prefers_display_name_and_falls_back_for_legacy_cards(self):
        with mock.patch.object(chat_models, "actual_of", return_value="claude-opus-5-5"):
            self.assertEqual(chat_models.label({"engine": "claude", "model": "opus", "name": "Claude Opus"}), "Claude Opus 5.5")
            self.assertEqual(
                chat_models.label({"engine": "claude", "model": "opus", "name": "Claude Opus", "display_name": "主力 Opus"}),
                "主力 Opus",
            )
        self.assertEqual(
            chat_models.label({"engine": "agy", "model": "", "name": "默认", "display_name": "默认 agy"}),
            "默认 agy",
        )

    def test_save_chat_models_round_trips_and_clears_display_name(self):
        cfg = copy.deepcopy(config.DEFAULTS)

        def fake_save(patch):
            for k, v in patch.items():
                if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                    cfg[k].update(v)
                else:
                    cfg[k] = v
            return cfg

        with mock.patch.object(config, "load", side_effect=lambda: copy.deepcopy(cfg)), \
                mock.patch.object(config, "save", side_effect=fake_save), \
                mock.patch("easyread.engines.detect.detect", return_value={"agy": {"found": True}}):
            saved = settings_api.save_chat_models({
                "models": [{"id": "n1", "engine": "agy", "model": "gemini-4-neon-low", "name": "Neon 快译", "display_name": "Neon 快译"}],
                "default": "n1",
            })
            self.assertEqual(saved["models"][0]["display_name"], "Neon 快译")
            self.assertEqual(saved["models"][0]["label"], "Neon 快译")

            cleared = settings_api.save_chat_models({
                "models": [{"id": "n1", "engine": "agy", "model": "gemini-4-neon-low", "name": "Gemini 4 Neon · Low"}],
                "default": "n1",
            })
            self.assertNotIn("display_name", cleared["models"][0])
            self.assertEqual(cleared["models"][0]["label"], "Gemini 4 Neon · Low")


if __name__ == "__main__":
    unittest.main()
