"""研墨：问文献库（文献库层级的跨论文问答）。  python -m unittest tests.yanmo.test_ask"""
import io
import json
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from easyread.chat import chat, chat_models, chat_store
from easyread.engines import engines
from easyread.library.library import Library
from easyread.library.store import write_json_atomic
from easyread.server import chat_handler
from easyread.yanmo import ask, local_only
from tests.yanmo.test_local_only import LOCAL, cfg_with


class FakeHandler:
    """最小 HTTP Handler 桩，接住 chat_handler.handle 的流式 NDJSON 输出。"""

    def __init__(self, lib):
        self.app = types.SimpleNamespace(lib=lib)
        self.status = None
        self.headers_sent = []
        self.close_connection = False
        self.wfile = io.BytesIO()

    def send_response(self, code):
        self.status = code

    def send_header(self, k, v):
        self.headers_sent.append((k, v))

    def end_headers(self):
        pass

    def events(self) -> list[dict]:
        raw = self.wfile.getvalue().decode("utf-8")
        return [json.loads(line) for line in raw.splitlines() if line.strip()]


class AskTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.lib = Library(self.tmp / "library")
        self.paper(
            "170603762001",
            "Attention Is All You Need",
            arxiv="1706.03762",
            doi="10.48550/arXiv.1706.03762",
            tags=["NLP/Transformer"],
            blocks=[
                {"id": "p1-1", "type": "para", "en": "The Transformer relies entirely on self-attention mechanisms.", "zh": "Transformer 完全依赖自注意力机制。", "page": 1},
                {"id": "p5-2", "type": "para", "en": "On WMT 2014 English-to-German, the big Transformer achieves 28.4 BLEU.", "zh": "在 WMT 2014 英德任务上达到 28.4 BLEU。", "page": 5},
            ],
        )
        self.paper(
            "201011929001",
            "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale",
            arxiv="2010.11929",
            doi="10.48550/arXiv.2010.11929",
            tags=["Vision/Transformer"],
            blocks=[
                {"id": "p2-1", "type": "para", "en": "ViT splits an image into 16x16 patches and applies self-attention.", "zh": "ViT 将图像切分为 16x16 图像块并使用自注意力。", "page": 2},
            ],
        )
        self.paper(
            "210314030001",
            "Swin Transformer: Hierarchical Vision Transformer using Shifted Windows",
            arxiv="2103.14030",
            doi="10.48550/arXiv.2103.14030",
            tags=["Private/Internal"],
            blocks=[
                {"id": "p3-1", "type": "para", "en": "Shifted window self-attention limits computation to local windows.", "zh": "移位窗口自注意力将计算限制在局部窗口内。", "page": 3},
            ],
        )
        self.paper(
            "230518290001",
            "Direct Preference Optimization",
            arxiv="2305.18290",
            doi="10.48550/arXiv.2305.18290",
            tags=["Alignment"],
            blocks=[],  # 没有可检索正文，用于验证 missing
        )
        local_only.set_category(self.lib.root, "Private", True)

        self.cfg = cfg_with(LOCAL)
        self.stream_calls = []
        self.reply_chunks = ["两篇都使用自注意力机制 [1]。", "ViT 面向图像块 [2]。"]
        for p in (
            mock.patch.object(chat_handler.config, "load", lambda: self.cfg),
            mock.patch.object(chat_models, "_seen_path", lambda: self.tmp / ".models-seen.json"),
            mock.patch.object(chat, "stream", self.fake_stream),
            mock.patch.object(engines, "run", lambda *a, **kw: ""),
            mock.patch("easyread.app.i18n.lang", lambda: "zh"),
        ):
            p.start()
            self.addCleanup(p.stop)

    def paper(self, pid: str, title: str, *, arxiv: str, doi: str, tags: list[str], blocks: list[dict], **extra):
        folder = self.lib.root / pid
        folder.mkdir(parents=True)
        write_json_atomic(
            folder / "paper.json",
            {"meta": {"title_en": title, "arxiv": arxiv, "doi": doi, "year": "2021"}, "blocks": blocks},
        )
        write_json_atomic(folder / "item.json", {"tags": tags, **extra})

    def fake_stream(self, ecfg, text, cwd, cancel, on_model=None, meter=None, images=None, *, library_scope=False):
        self.stream_calls.append({"ecfg": ecfg, "prompt": text, "cwd": Path(cwd), "images": images, "library_scope": library_scope})
        for chunk in self.reply_chunks:
            yield chunk

    def run_ask(self, body: dict) -> tuple[FakeHandler, list[dict]]:
        ws, clean = ask.prepare_chat(self.lib, body)
        h = FakeHandler(self.lib)
        chat_handler.handle(h, ws, clean)
        return h, h.events()

    # ---------- 存储、列表、排序、改名、删除 ----------
    def test_empty_listing_does_not_create_dir_and_library_ignores_ask_dir(self):
        self.assertEqual(ask.listing(self.lib), [])
        self.assertFalse((self.lib.root / ".yanmo" / "ask").exists())
        ws = ask.workspace(self.lib, create=True)
        chat_store.append(ws, "t1", {"content": "hello", "library_scope": {}}, "hi", "opus", "Opus")
        self.assertNotIn("ask", [w.id for w in self.lib.all()])
        self.assertTrue((self.lib.root / ".yanmo" / "ask" / "chat.json").is_file())

    def test_listing_order_rounds_and_last_scope(self):
        ws = ask.workspace(self.lib, create=True)
        with mock.patch("easyread.chat.chat_store.now_iso", return_value="2026-12-01T10:00:00.000+08:00"):
            chat_store.append(ws, "t-old", {"content": "第一问", "library_scope": {"papers": ["170603762001"]}}, "答1", "opus", "Opus")
        with mock.patch("easyread.chat.chat_store.now_iso", return_value="2026-12-02T10:00:00.000+08:00"):
            chat_store.append(ws, "t-new", {"content": "分类问题", "library_scope": {"category": "NLP/Transformer"}}, "答2", "opus", "Opus")
        # 给旧对话再追问一轮并换范围，它应该排到最前、n=2、scope 取最后一条用户消息的
        with mock.patch("easyread.chat.chat_store.now_iso", return_value="2026-12-03T10:00:00.000+08:00"):
            chat_store.append(ws, "t-old", {"content": "第二问", "library_scope": {}}, "答3", "opus", "Opus")

        rows = ask.listing(self.lib)
        self.assertEqual([r["id"] for r in rows], ["t-old", "t-new"])
        self.assertEqual(rows[0]["n"], 2)
        self.assertEqual(rows[0]["scope"], {})
        self.assertEqual(rows[1]["n"], 1)
        self.assertEqual(rows[1]["scope"], {"category": "NLP/Transformer"})

        full = ask.get(self.lib, "t-old")
        self.assertEqual(full["scope"], {})
        self.assertEqual(len(full["messages"]), 4)

    def test_rename_and_delete(self):
        ws = ask.workspace(self.lib, create=True)
        chat_store.append(ws, "t1", {"content": "对比两篇论文", "library_scope": {"papers": ["170603762001"]}}, "回答", "opus", "Opus")

        renamed = ask.edit(self.lib, {"thread": "t1", "action": "rename", "title": "  注意力机制   对比 "})
        self.assertEqual(renamed["title"], "注意力机制 对比")
        self.assertEqual(ask.listing(self.lib)[0]["title"], "注意力机制 对比")

        with self.assertRaisesRegex(ValueError, "名称不能是空的"):
            ask.edit(self.lib, {"thread": "t1", "action": "rename", "title": "   "})
        with self.assertRaisesRegex(ValueError, "已经删掉了"):
            ask.edit(self.lib, {"thread": "missing", "action": "rename", "title": "新名字"})

        self.assertEqual(ask.edit(self.lib, {"thread": "t1", "action": "delete"}), {"deleted": "t1"})
        self.assertEqual(ask.listing(self.lib), [])
        with self.assertRaisesRegex(ValueError, "已经删掉了"):
            ask.get(self.lib, "t1")

    # ---------- 参数校验 ----------
    def test_prepare_chat_requires_library_scope_and_strips_single_paper_fields(self):
        for bad in (
            {"text": "hi"},
            {"text": "hi", "library_scope": None},
            {"text": "hi", "library_scope": "all"},
            {"text": "hi", "library_scope": {"papers": []}},
        ):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "请选择要问的论文"):
                ask.prepare_chat(self.lib, bad)

        with self.assertRaisesRegex(ValueError, "论文选择无效"):
            ask.prepare_chat(self.lib, {"text": "hi", "library_scope": {"papers": [123]}})
        with self.assertRaisesRegex(ValueError, "分类名称无效"):
            ask.prepare_chat(self.lib, {"text": "hi", "library_scope": {"category": 99}})
        with self.assertRaisesRegex(ValueError, "问题是空的"):
            ask.prepare_chat(self.lib, {"text": "   ", "library_scope": {}})

        ws, clean = ask.prepare_chat(
            self.lib,
            {
                "text": "比较方法",
                "thread": "t1",
                "model": "opus",
                "answer_style": "ste100",
                "chat_options": {"reasoning_effort": "low"},
                "library_scope": {"papers": ["170603762001", "170603762001", "201011929001"]},
                "anchor": "p1-1",
                "quote": "ignored",
                "note": "n1",
                "refs": [{"anchor": "p1-1", "quote": "q"}],
                "images": ["data:image/png;base64,AAAA"],
                "documents": [{"name": "a.txt", "data": "QQ=="}],
            },
        )
        self.assertTrue(ws.root.is_dir())
        self.assertEqual(clean["library_scope"], {"papers": ["170603762001", "201011929001"]})
        for forbidden in ("anchor", "quote", "note", "refs", "images", "documents"):
            self.assertNotIn(forbidden, clean)

    # ---------- 流式问答、伪目录安全、local_skipped ----------
    def test_streaming_chat_on_pseudo_workspace_emits_and_persists_local_skipped(self):
        # 选 3 篇：2 篇公开 + 1 篇在仅本地分类 Private + 1 篇无正文；用云端模型 opus
        h, events = self.run_ask(
            {
                "text": "Compare self-attention across these Transformer papers",
                "model": "opus",
                "library_scope": {"papers": ["170603762001", "201011929001", "210314030001", "230518290001"]},
            }
        )
        self.assertEqual(h.status, 200)
        self.assertIn("thread", events[0])
        tid = events[0]["thread"]

        src_ev = next(e for e in events if "sources" in e)
        self.assertEqual(src_ev["local_skipped"], 1)
        self.assertIn("Direct Preference Optimization", src_ev["missing"])
        # 没翻译也没整理原文的那篇单独标出来（界面据此说明原因）；仅本地被跳过的不算在内
        self.assertEqual(src_ev["no_text"], {"n": 1, "names": ["Direct Preference Optimization"]})
        cited_papers = {s["paper"] for s in src_ev["sources"]}
        self.assertEqual(cited_papers, {"170603762001", "201011929001"})
        self.assertNotIn("210314030001", cited_papers, "local-only paper is skipped for cloud model")

        self.assertEqual("".join(e["t"] for e in events if "t" in e), "".join(self.reply_chunks))
        self.assertTrue(events[-1].get("done"))

        # 确认流式调用用了临时目录且没有把伪目录当成仅本地论文
        self.assertEqual(len(self.stream_calls), 1)
        self.assertTrue(self.stream_calls[0]["library_scope"])
        self.assertEqual(self.stream_calls[0]["ecfg"]["engine"], "claude")
        self.assertNotIn(self.lib.root, self.stream_calls[0]["cwd"].parents)

        # 确认写进了 .yanmo/ask/chat.json 且保留了 local_skipped、missing 和 sources
        saved = ask.get(self.lib, tid)
        self.assertEqual(saved["scope"], {"papers": ["170603762001", "201011929001", "210314030001", "230518290001"]})
        assistant_msg = saved["messages"][1]
        self.assertEqual(assistant_msg["local_skipped"], 1)
        self.assertIn("Direct Preference Optimization", assistant_msg["missing"])
        self.assertEqual(assistant_msg["no_text"], {"n": 1, "names": ["Direct Preference Optimization"]})
        self.assertTrue(len(assistant_msg["sources"]) >= 2)

        # 继续同一个对话，使用本地模型 ollama 时不跳过仅本地论文
        self.stream_calls.clear()
        _, events2 = self.run_ask(
            {
                "text": "What about shifted window self-attention?",
                "thread": tid,
                "model": "ollama",
                "library_scope": {"category": "Private"},
            }
        )
        src_ev2 = next(e for e in events2 if "sources" in e)
        self.assertNotIn("local_skipped", src_ev2)
        self.assertNotIn("no_text", src_ev2, "every paper in scope has text")
        self.assertEqual({s["paper"] for s in src_ev2["sources"]}, {"210314030001"})
        self.assertIn("Compare self-attention", self.stream_calls[0]["prompt"], "previous turn stays in prompt")
        self.assertEqual(ask.listing(self.lib)[0]["n"], 2)
        self.assertEqual(ask.listing(self.lib)[0]["scope"], {"category": "Private"})

    def test_cloud_model_with_no_local_model_configured_works_on_pseudo_workspace(self):
        self.cfg = cfg_with()  # 没有配置任何本地模型
        _, events = self.run_ask({"text": "Explain self-attention in Transformer", "model": "opus", "library_scope": {"category": "NLP/Transformer"}})
        self.assertTrue(events[-1].get("done"))
        self.assertEqual(len(self.stream_calls), 1)

    def test_no_matching_passages_when_only_local_papers_skipped(self):
        _, events = self.run_ask({"text": "Shifted window self-attention", "model": "opus", "library_scope": {"category": "Private"}})
        src_ev = next(e for e in events if "sources" in e)
        self.assertEqual(src_ev["sources"], [])
        self.assertEqual(src_ev["local_skipped"], 1)
        self.assertEqual("".join(e["t"] for e in events if "t" in e), "没有找到相关段落")
        self.assertEqual(self.stream_calls, [], "model is not called when no excerpts exist")


if __name__ == "__main__":
    unittest.main()
