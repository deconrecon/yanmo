"""研墨：译文语言“跟随界面语言”、PaperRead 记的 zh-TW 认成繁体。  python -m unittest tests.yanmo.test_target_follow_ui"""
import unittest
from unittest import mock

from easyread.app import config, i18n
from easyread.server import settings_api
from easyread.translate import langs, prompt_style


def ui(lang):
    return mock.patch("easyread.app.i18n.lang", lambda: lang)


class FollowUiTest(unittest.TestCase):
    def test_new_installs_follow_the_interface(self):
        self.assertEqual(config.DEFAULTS["target"], "auto")

    def test_auto_translates_into_the_interface_language(self):
        for lang in ("zh", "zh-Hant", "en"):
            with ui(lang):
                self.assertEqual(langs.valid("auto"), lang)
                self.assertEqual(langs.of_paper({}, {"target": "auto"}), lang)

    def test_a_paper_keeps_its_language_when_the_interface_changes(self):
        with ui("en"):
            self.assertEqual(langs.of_paper({"target": "zh"}, {"target": "auto"}), "zh", "already translated: never re-translate")
            self.assertEqual(langs.of_paper({"title_zh": "旧论文"}, {"target": "auto"}), "zh")

    def test_paperread_zh_tw_is_traditional(self):
        meta = {"target": "zh-TW", "title_zh": "代理式人工智慧"}
        self.assertEqual(langs.of_paper(meta, {"target": "zh"}), "zh-Hant", "resumed pages stay Traditional")
        self.assertEqual(langs.reply_lang(meta), langs.prompt_name("zh-Hant"))
        self.assertEqual(langs.valid("zh-HK"), "zh-Hant")
        self.assertEqual(langs.valid("zh-CN"), "zh")
        self.assertEqual(langs.valid("xx"), "zh")

    def test_settings_store_auto_as_is(self):
        with mock.patch.object(settings_api.config, "save", lambda patch: patch), mock.patch.object(settings_api.config, "public", lambda c: c):
            self.assertEqual(settings_api.save_config({"target": "auto"})["config"]["target"], "auto")
            self.assertEqual(settings_api.save_config({"target": "zh-TW"})["config"]["target"], "zh-Hant")

    def test_page_carries_both_the_choice_and_the_language_in_use(self):
        page = '<html lang="zh-CN"><head><title>x</title></head></html>'
        with mock.patch.object(config, "load", lambda: {"target": "auto"}), mock.patch.object(i18n, "choice", lambda: "zh-Hant"):
            out = i18n.inject(page, "zh-Hant")
        self.assertIn('data-target="zh-Hant"', out)
        self.assertIn('data-target-choice="auto"', out)
        with mock.patch.object(config, "load", lambda: {"target": "zh"}), mock.patch.object(i18n, "choice", lambda: "en"):
            out = i18n.inject(page, "en")
        self.assertIn('data-target="zh"', out, "an explicit choice wins over the interface language")
        self.assertIn('data-target-choice="zh"', out)

    def test_default_prompt_follows_the_interface(self):
        with ui("zh-Hant"):
            self.assertEqual(prompt_style.default("auto", "zh-Hant"), prompt_style.default("zh-Hant", "zh-Hant"))


if __name__ == "__main__":
    unittest.main()
