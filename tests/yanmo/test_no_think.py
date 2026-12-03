"""研墨：API 卡片上的“关闭思考”。  python -m unittest tests.yanmo.test_no_think"""
import copy
import io
import json
import unittest
import urllib.error
from unittest import mock

from easyread.app import config
from easyread.chat import chat_models
from easyread.engines import openai_api

CARD = {"id": "localgw", "name": "本机网关", "engine": "openai", "base_url": "http://127.0.0.1:8080/v1", "model": "reasoner", "no_think": True}


class NoThinkTest(unittest.TestCase):
    def test_card_keeps_the_option_and_passes_it_on(self):
        kept = chat_models.sanitize([CARD, {**CARD, "id": "c", "engine": "codex"}, {**CARD, "id": "d", "no_think": "yes"}])
        self.assertTrue(kept[0]["no_think"])
        self.assertNotIn("no_think", kept[1])
        self.assertNotIn("no_think", kept[2])
        cfg = copy.deepcopy(config.DEFAULTS)
        cfg["chat"]["models"] = [CARD, {**CARD, "id": "think", "no_think": False}]
        self.assertTrue(chat_models.engine_cfg(cfg, "localgw")[0]["openai"]["no_think"])
        self.assertFalse(chat_models.engine_cfg(cfg, "think")[0]["openai"]["no_think"])

    def test_request_asks_the_template_to_skip_thinking(self):
        body = openai_api._body({"model": "reasoner", "no_think": True}, "翻译", [], True, 0.2)
        self.assertEqual(body["chat_template_kwargs"], {"enable_thinking": False})
        self.assertNotIn("chat_template_kwargs", openai_api._body({"model": "reasoner"}, "翻译", [], True, 0.2))
        responses = openai_api._body({"model": "reasoner", "api": "responses", "no_think": True}, "翻译", [], True, None)
        self.assertNotIn("chat_template_kwargs", responses, "only the chat format has this parameter")

    def test_servers_that_reject_it_get_the_request_again_without_it(self):
        sent = []

        def fake(req, timeout=None):
            body = json.loads(req.data)
            sent.append(body)
            if "chat_template_kwargs" in body:
                raise urllib.error.HTTPError(req.full_url, 400, "bad", {},
                                             io.BytesIO(b'{"error":"Unrecognized request argument supplied: chat_template_kwargs"}'))
            return "ok"
        o = {"model": "gpt", "base_url": "https://api.example.com/v1", "api_key": "k", "no_think": True}
        with mock.patch("easyread.engines.openai_api.http.urlopen", side_effect=fake), \
                mock.patch("easyread.engines.openai_api.api_diagnostics.capture", side_effect=lambda r, o: r):
            self.assertEqual(openai_api._open(o, openai_api._body(o, "hi", [], False, None), False), "ok")
        self.assertEqual(["chat_template_kwargs" in b for b in sent], [True, False])


if __name__ == "__main__":
    unittest.main()
