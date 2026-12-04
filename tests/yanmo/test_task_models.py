"""研墨：按任务选模型。  python -m unittest tests.yanmo.test_task_models"""
import copy
import unittest

from easyread.app import config
from easyread.yanmo import task_models


def cfg_with(tasks=None):
    cfg = copy.deepcopy(config.DEFAULTS)
    cfg["chat"]["models"] = [{"id": "opus", "name": "Opus", "engine": "claude", "model": "opus"},
                             {"id": "neon", "name": "Neon", "engine": "agy", "model": "gemini-4-neon-low"}]
    cfg["chat"]["default"] = "opus"
    if tasks is not None:
        cfg["chat"]["tasks"] = tasks
    return cfg


class TaskModelsTest(unittest.TestCase):
    def test_unset_task_follows_chat_default(self):
        ecfg, m = task_models.engine_cfg(cfg_with(), "organize")
        self.assertEqual(m["id"], "opus")
        self.assertEqual(ecfg["engine"], "claude")

    def test_task_uses_chosen_card(self):
        ecfg, m = task_models.engine_cfg(cfg_with({"organize": "neon"}), "organize")
        self.assertEqual(m["id"], "neon")
        self.assertEqual(ecfg["engine"], "agy")
        self.assertEqual(ecfg["agy"]["model"], "gemini-4-neon-low")

    def test_deleted_card_falls_back(self):
        self.assertIsNone(task_models.model_id(cfg_with({"organize": "gone"}), "organize"))

    def test_sanitize_drops_unknown_tasks_and_cards(self):
        models = cfg_with()["chat"]["models"]
        self.assertEqual(task_models.sanitize({"organize": "neon", "bogus": "opus"}, models), {"organize": "neon", "reading_path": "", "deep_analysis": "", "mind_map": "", "smart_marks": "", "compare": ""})
        self.assertEqual(task_models.sanitize({"organize": "gone"}, models), {"organize": "", "reading_path": "", "deep_analysis": "", "mind_map": "", "smart_marks": "", "compare": ""})
        self.assertEqual(task_models.sanitize(None, models), {"organize": "", "reading_path": "", "deep_analysis": "", "mind_map": "", "smart_marks": "", "compare": ""})


if __name__ == "__main__":
    unittest.main()
