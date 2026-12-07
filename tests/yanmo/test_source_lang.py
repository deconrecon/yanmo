"""研墨：导入时原文语言检测、同语言跳过翻译与 import_after 配置校验。

python -m unittest tests.yanmo.test_source_lang
"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from easyread.app import config, i18n
from easyread.library.library import Library, sha256_bytes
from easyread.library.store import Workspace, write_json_atomic
from easyread.server import server as server_mod
from easyread.server import settings_api
from easyread.server.jobs import Jobs
from easyread.yanmo import source_lang


ZH_WITH_TERMS = (
    "大语言模型在长上下文推理中的核心瓶颈之一是 KV cache 显存占用与注意力的带宽开销。"
    "本文系统梳理了 Grouped-Query Attention、FlashAttention 与 PagedAttention 的设计权衡，"
    "并在 Transformer 架构下对比了不同 batch size 与 sequence length 的吞吐表现。"
    "实验表明，在保持模型困惑度几乎不变的前提下，合理分块与量化能够显著降低推理延迟，"
    "同时让单卡服务并发度提升两倍以上。下面结合生产环境的部署经验逐节拆解关键细节，"
    "讨论预填充阶段与解码阶段的调度策略、内存碎片治理以及多卡并行时的通信开销权衡。"
)

EN_TEXT = (
    "Large language models face memory bandwidth bottlenecks during autoregressive decoding "
    "because the key-value cache grows linearly with context length and batch size. "
    "We evaluate grouped-query attention, flash attention, and paged memory layouts across "
    "multiple benchmark workloads, showing substantial throughput improvements without degrading "
    "perplexity or downstream reasoning accuracy on standard academic suites."
)

JA_TEXT = (
    "大規模言語モデルの推論において、長いコンテキストを扱う際の主なボトルネックは"
    "メモリ帯域幅とキャッシュ容量の増大です。本稿では注意機構の最適化手法を比較し、"
    "実運用環境でのレイテンシとスループットの改善効果を詳細に検証します。"
    "さらに量子化とバッチ処理を組み合わせることで、品質を保ちながら計算コストを大幅に削減できることを示します。"
    "また、プリフィル段階とデコード段階の計算特性の違いを踏まえ、適切なスケジューリングと"
    "メモリ管理の設計方針についても具体的な実験結果をもとに整理しています。"
)

KO_TEXT = (
    "대규모 언어 모델의 추론 과정에서 긴 문맥을 처리할 때 가장 큰 병목은 메모리 대역폭과 "
    "키-값 캐시의 크기 증가입니다. 본 문서에서는 다양한 어텐션 최적화 기법을 비교하고 "
    "실제 서비스 환경에서의 지연 시간과 처리량 개선 효과를 실험적으로 분석합니다. "
    "또한 양자화와 배치 스케줄링을 결합하여 품질 저하 없이 비용을 줄이는 방법을 제시합니다. "
    "프리필 단계와 디코딩 단계의 연산 특성 차이를 바탕으로 메모리 단편화를 줄이고 "
    "동시 요청 처리 성능을 안정적으로 끌어올리는 운영 전략도 함께 다룹니다."
)


class StopWorker(Exception):
    pass


class SourceLangDetectTest(unittest.TestCase):
    def test_detect_text_languages_and_short_text(self):
        self.assertEqual(source_lang.detect_text(ZH_WITH_TERMS), "zh")
        self.assertEqual(source_lang.detect_text(EN_TEXT), "en")
        self.assertEqual(source_lang.detect_text(JA_TEXT), "ja")
        self.assertEqual(source_lang.detect_text(KO_TEXT), "ko")
        self.assertIsNone(source_lang.detect_text("中文太短 short text 12345"))
        self.assertIsNone(source_lang.detect_text(""))
        self.assertIsNone(source_lang.detect_text(None))

    def test_detect_text_only_inspects_first_20000_chars(self):
        head_zh = "这是一段用于测试长度截断规则的中文正文内容。" * 1000  # 22000 个中文字符
        tail_en = "This English appendix should not change the detection result. " * 2000
        self.assertEqual(source_lang.detect_text(head_zh + tail_en), "zh")

    def test_same_language_chinese_variants_and_others(self):
        for target in ("zh", "zh-Hans", "zh-CN", "zh-Hant", "zh-TW", "zh-HK", "zh-MO"):
            self.assertTrue(source_lang.same_language("zh", target), target)
        self.assertFalse(source_lang.same_language("zh", "en"))
        self.assertTrue(source_lang.same_language("en", "en"))
        self.assertTrue(source_lang.same_language("ja", "ja"))
        self.assertTrue(source_lang.same_language("ko", "ko"))
        self.assertFalse(source_lang.same_language("ja", "zh"))
        self.assertFalse(source_lang.same_language(None, "zh"))
        self.assertFalse(source_lang.same_language("zh", None))

    def test_detect_web_skips_code_blocks(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = Workspace(Path(tmp) / "web1")
            ws.root.mkdir()
            code = "def compute_attention(query, key, value):\n    return softmax(query @ key.T) @ value\n" * 40
            write_json_atomic(ws.paper_path, {
                "meta": {"source_type": "web", "title_en": "中文技术博客"},
                "blocks": [
                    {"id": "p1", "type": "para", "en": ZH_WITH_TERMS},
                    {"id": "c1", "type": "code", "en": code},
                ],
            })
            self.assertEqual(source_lang.detect(ws), "zh")

    def test_detect_pdf_reads_first_five_pages(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = Workspace(Path(tmp) / "pdf1")
            (ws.root / "extract").mkdir(parents=True)
            write_json_atomic(ws.paper_path, {"meta": {"source_type": "pdf"}})
            for n in range(1, 6):
                (ws.root / "extract" / f"page-{n:03d}.txt").write_text(ZH_WITH_TERMS, encoding="utf-8")
            (ws.root / "extract" / "page-006.txt").write_text(EN_TEXT * 50, encoding="utf-8")
            self.assertEqual(source_lang.detect(ws), "zh")


class ImportAfterConfigTest(unittest.TestCase):
    def test_default_and_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = Path(tmp) / "config.json"
            with patch.object(config, "CONFIG_PATH", cfg_path):
                self.assertEqual(config.load()["import_after"], "none")
                res = settings_api.save_config({"import_after": "translate"})
                self.assertEqual(res["config"]["import_after"], "translate")
                self.assertEqual(config.load()["import_after"], "translate")

                res = settings_api.save_config({"import_after": "read"})
                self.assertEqual(res["config"]["import_after"], "read")

                res = settings_api.save_config({"import_after": "bogus"})
                self.assertEqual(res["config"]["import_after"], "none")
                self.assertEqual(config.load()["import_after"], "none")


class _FakeJobs:
    def __init__(self):
        self.calls = []

    def enqueue(self, ws, **kw):
        self.calls.append((ws.id, kw))


class _FakeApp:
    def __init__(self, lib):
        self.lib = lib
        self.jobs = _FakeJobs()


class ImportFlowSameLanguageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.lib = Library(Path(self.tmp.name))

    def _make_web(self, slug: str, text: str) -> Workspace:
        url = f"https://example.com/{slug}"
        digest = sha256_bytes(("web:" + url).encode())
        meta = {
            "source_type": "web",
            "title_en": slug,
            "url": url,
            "page_count": 1,
            "pages": [{"n": 1}],
        }
        blocks = [{"id": "b1", "type": "para", "page": 1, "en": text}]
        ws, fresh = self.lib.create_web(digest, "<html><body></body></html>", meta, blocks)
        self.assertTrue(fresh)
        return ws

    def _run_import_result(self, ws, **kw):
        handler = server_mod.Handler.__new__(server_mod.Handler)
        handler.app = _FakeApp(self.lib)
        sent = {}

        def capture(code, obj):
            sent["code"] = code
            sent["body"] = obj

        handler._json = capture
        handler._import_result(ws, True, **kw)
        return sent["code"], sent["body"], handler.app.jobs.calls

    def test_web_chinese_import_with_translate_is_skipped(self):
        ws = self._make_web("zh-post", ZH_WITH_TERMS)
        with patch.object(i18n, "lang", lambda: "zh"):
            code, body, calls = self._run_import_result(ws, translate_after=True, scope="all", target="zh")
        self.assertEqual(code, 200)
        self.assertEqual(calls, [])
        self.assertFalse(body["queued"])
        self.assertEqual(body["skipped"], "same_language")
        self.assertEqual(body["source_lang"], "zh")
        paper = ws.load("paper")
        self.assertEqual(paper["meta"]["source_lang"], "zh")
        job = ws.load("job")
        self.assertEqual(job["state"], "done")
        self.assertEqual(job["skipped"], "same_language")
        self.assertIn("原文已经是中文，没有翻译", job["message"])
        self.assertIn("原文已经是中文，没有翻译", (ws.root / "job.log").read_text(encoding="utf-8"))

    def test_web_chinese_import_with_traditional_target_is_also_skipped(self):
        ws = self._make_web("zh-hant-post", ZH_WITH_TERMS)
        with patch.object(i18n, "lang", lambda: "zh"):
            code, body, calls = self._run_import_result(ws, translate_after=True, scope="all", target="zh-Hant")
        self.assertEqual(code, 200)
        self.assertEqual(calls, [])
        self.assertEqual(body["skipped"], "same_language")
        self.assertEqual(ws.load("paper")["meta"]["source_lang"], "zh")

    def test_web_english_import_queues_translation(self):
        ws = self._make_web("en-post", EN_TEXT)
        code, body, calls = self._run_import_result(ws, translate_after=True, scope="all", target="zh")
        self.assertEqual(code, 200)
        self.assertTrue(body["queued"])
        self.assertNotIn("skipped", body)
        self.assertEqual(len(calls), 1)
        self.assertTrue(calls[0][1]["translate_after"])
        self.assertTrue(calls[0][1]["from_import"])

    def test_web_undetectable_short_text_still_queues_translation(self):
        ws = self._make_web("short-post", "Hi")
        code, body, calls = self._run_import_result(ws, translate_after=True, scope="all", target="zh")
        self.assertEqual(code, 200)
        self.assertTrue(body["queued"])
        self.assertNotIn("skipped", body)
        self.assertEqual(len(calls), 1)

    def test_pdf_import_skips_same_language_but_manual_translate_is_not_blocked(self):
        root = self.lib.root / "pdfzh0001"
        root.mkdir()
        ws = Workspace(root)
        write_json_atomic(ws.paper_path, {"meta": {"source_type": "pdf"}, "blocks": []})
        write_json_atomic(ws.item_path, {"added": "2026-12-07T00:00:00Z", "tags": [], "status": "unread", "starred": False})
        write_json_atomic(ws.reader_path, {"rev": 0, "edits": {}, "notes": {}})
        write_json_atomic(ws.discussion_path, {"schema": 2, "entries": []})

        with patch("easyread.server.jobs.threading.Thread.start"):
            jobs = Jobs(self.lib)

        def fake_prepare(target_ws):
            (target_ws.root / "extract").mkdir(exist_ok=True)
            (target_ws.root / "extract" / "page-001.txt").write_text(ZH_WITH_TERMS, encoding="utf-8")
            target_ws.update("paper", lambda p: p.setdefault("meta", {}).update(pages=[{"n": 1}], page_count=1))

        def drain():
            q = jobs.bulk
            get = q.get

            def next_job():
                if q.empty():
                    raise StopWorker()
                return get()

            with patch.object(q, "get", side_effect=next_job), self.assertRaises(StopWorker):
                jobs._bulk_loop()

        jobs.enqueue(ws, translate_after=True, target="zh", from_import=True)
        with patch.object(i18n, "lang", lambda: "zh"), \
                patch("easyread.server.jobs.config.load", return_value={"engine": "claude", "target": "zh"}), \
                patch("easyread.server.jobs.translate.prepare", side_effect=fake_prepare), \
                patch("easyread.server.jobs.translate.translate_pages", return_value={}) as tr_pages:
            drain()

        tr_pages.assert_not_called()
        self.assertEqual(ws.load("paper")["meta"]["source_lang"], "zh")
        job = ws.load("job")
        self.assertEqual(job["state"], "done")
        self.assertFalse(job["translate"])
        self.assertEqual(job["skipped"], "same_language")
        self.assertIn("原文已经是中文，没有翻译", job["message"])
        self.assertIn("原文已经是中文，没有翻译", (ws.root / "job.log").read_text(encoding="utf-8"))
        summary = self.lib.summary(ws)
        self.assertEqual(summary["source_lang"], "zh")
        self.assertEqual(summary["job"]["skipped"], "same_language")

        # 用户之后手动点“翻译”（from_import=False）：不拦
        jobs.enqueue(ws, translate_after=True, target="zh", from_import=False)
        with patch("easyread.server.jobs.config.load", return_value={"engine": "claude", "target": "zh"}), \
                patch("easyread.server.jobs.translate.translate_pages", return_value={}) as tr_pages, \
                patch("easyread.chat.category_suggestions.after_translation"):
            drain()
        tr_pages.assert_called_once()


if __name__ == "__main__":
    unittest.main()
