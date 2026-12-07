"""研墨：扫描件 PDF 检测、缓存、提示条件与接口测试。  python -m unittest tests.yanmo.test_scanned"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from contextlib import nullcontext
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from easyread.app import config
from easyread.library.library import Library
from easyread.library.store import SCHEMA, Workspace, empty_discussion, empty_reader, write_json_atomic
from easyread.server import server
from easyread.yanmo import mineru, scanned


def _make_ws(
    lib_root: Path,
    pid: str,
    texts: list[str],
    *,
    pdf_bytes: bytes = b"%PDF-1.4\nscan-sample-v1\n%%EOF\n",
    done_pages: list[int] | None = None,
    reader: dict | None = None,
    discussion: dict | None = None,
    job: dict | None = None,
    item: dict | None = None,
    source_type: str = "pdf",
    page_count: int | None = None,
    omit_pdf: bool = False,
) -> Workspace:
    folder = lib_root / pid
    (folder / "extract").mkdir(parents=True, exist_ok=True)
    if not omit_pdf:
        (folder / "source.pdf").write_bytes(pdf_bytes)
    for idx, txt in enumerate(texts, 1):
        (folder / "extract" / f"page-{idx:03d}.txt").write_text(txt, encoding="utf-8")
    total = len(texts) if page_count is None else page_count
    meta = {
        "title_en": f"Paper {pid}",
        "pdf": "source.pdf",
        "page_count": total,
        "pages": [{"n": i, "w": 600, "h": 800, "img": f"pages/page-{i:03d}.webp"} for i in range(1, total + 1)],
    }
    if source_type != "pdf":
        meta["source_type"] = source_type
    write_json_atomic(
        folder / "paper.json",
        {
            "schema": SCHEMA,
            "meta": meta,
            "translation": {"scope": "未开始", "done_pages": list(done_pages or []), "note": ""},
            "glossary": [],
            "references": [],
            "blocks": [],
        },
    )
    r_data = empty_reader()
    if reader:
        r_data.update(reader)
    write_json_atomic(folder / "reader.json", r_data)
    d_data = empty_discussion()
    if discussion:
        d_data.update(discussion)
    write_json_atomic(folder / "discussion.json", d_data)
    i_data = {"added": "2026-01-01T00:00:00+00:00", "tags": [], "status": "unread", "starred": False}
    if item:
        i_data.update(item)
    write_json_atomic(folder / "item.json", i_data)
    if job is not None:
        write_json_atomic(folder / "job.json", job)
    return Workspace(folder)


class _FakeJobs:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    def enqueue(self, ws: Workspace, **kwargs):
        self.calls.append((ws.id, kwargs))


class _FakeLocation:
    status = "idle"

    def request(self, _method: str, _path: str):
        return nullcontext()


class _FakeApp:
    def __init__(self, lib: Library, jobs: _FakeJobs):
        self.lib = lib
        self.jobs = jobs
        self.token = "test-scan-token"
        self.location = _FakeLocation()


class ScannedTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.lib_root = self.tmp / "lib"
        self.lib_root.mkdir()
        self.lib = Library(self.lib_root)
        p = mock.patch.object(config, "CONFIG_PATH", self.tmp / "config.json")
        p.start()
        self.addCleanup(p.stop)

    def test_detection_empty_cover_and_text_pdf(self):
        # 空文字层（含纯空白或不足 20 个非空白字符）-> 扫描件
        ws_empty = _make_ws(self.lib_root, "scan0001", ["", "   \n\t  ", "1234567890123456789", "", ""])
        stats = scanned.text_layer(ws_empty)
        self.assertEqual(stats, {"pages": 5, "with_text": 0})
        self.assertTrue(scanned.is_scanned(stats))
        self.assertTrue(scanned.hint(ws_empty))

        # 封面一页有字（1 / 10 = 10%）-> 仍算扫描件
        cover_texts = ["Cover Page Title And Author Information 2026"] + [""] * 9
        ws_cover = _make_ws(self.lib_root, "scan0002", cover_texts)
        stats_cover = scanned.text_layer(ws_cover)
        self.assertEqual(stats_cover, {"pages": 10, "with_text": 1})
        self.assertTrue(scanned.is_scanned(stats_cover))
        self.assertTrue(scanned.hint(ws_cover))

        # 两页有字（2 / 10 = 20%）-> 不算扫描件
        two_texts = ["Page one has plenty of readable body text."] * 2 + [""] * 8
        ws_two = _make_ws(self.lib_root, "text0001", two_texts)
        self.assertFalse(scanned.is_scanned(scanned.text_layer(ws_two)))
        self.assertFalse(scanned.hint(ws_two))

        # 正常文字层 PDF -> 不是扫描件
        ws_normal = _make_ws(
            self.lib_root,
            "text0002",
            ["This is a normal digital PDF page with selectable text."] * 4,
        )
        self.assertEqual(scanned.text_layer(ws_normal), {"pages": 4, "with_text": 4})
        self.assertFalse(scanned.hint(ws_normal))

        # 0 页或统计缺失不算扫描件
        self.assertFalse(scanned.is_scanned({"pages": 0, "with_text": 0}))
        self.assertFalse(scanned.is_scanned(None))

        # extract/ 文件数少于 page_count（还在处理）-> 返回 None 且不提示
        ws_partial = _make_ws(self.lib_root, "part0001", ["", ""], page_count=5)
        self.assertIsNone(scanned.text_layer(ws_partial))
        self.assertFalse(scanned.hint(ws_partial))

    def test_hint_blocked_by_translation_user_content_and_jobs(self):
        blank = [""] * 6

        # 有译文
        ws_tr = _make_ws(self.lib_root, "tr000001", blank, done_pages=[1])
        self.assertFalse(scanned.hint(ws_tr))

        # 原文已整理过（MinerU 或内置流程整理原文只记 en_pages）
        ws_en = _make_ws(self.lib_root, "en000001", blank)
        paper = ws_en.load("paper")
        paper["translation"]["en_pages"] = [1, 2, 3, 4, 5, 6]
        write_json_atomic(ws_en.root / "paper.json", paper)
        self.assertFalse(scanned.hint(ws_en))

        # 网页文章与缺失原 PDF
        ws_web = _make_ws(self.lib_root, "web00001", blank, source_type="web")
        self.assertFalse(scanned.hint(ws_web))
        ws_nopdf = _make_ws(self.lib_root, "nopdf001", blank, omit_pdf=True)
        self.assertFalse(scanned.hint(ws_nopdf))

        # 有划线/笔记（未删拦住；已删不拦）
        ws_hl = _make_ws(
            self.lib_root,
            "hl000001",
            blank,
            reader={"notes": {"n1": {"id": "n1", "kind": "highlight", "quote": "abc", "deleted": False}}},
        )
        self.assertFalse(scanned.hint(ws_hl))
        ws_hl_del = _make_ws(
            self.lib_root,
            "hldel001",
            blank,
            reader={"notes": {"n1": {"id": "n1", "kind": "highlight", "quote": "abc", "deleted": True}}},
        )
        self.assertTrue(scanned.hint(ws_hl_del))

        # 有手写（未删拦住；已删不拦）
        ws_ink = _make_ws(
            self.lib_root,
            "ink00001",
            blank,
            reader={"ink": {"k1": {"id": "k1", "anchor": "p1", "points": [[1, 2]], "deleted": False}}},
        )
        self.assertFalse(scanned.hint(ws_ink))
        ws_ink_del = _make_ws(
            self.lib_root,
            "inkdel01",
            blank,
            reader={"ink": {"k1": {"id": "k1", "anchor": "p1", "points": [[1, 2]], "deleted": True}}},
        )
        self.assertTrue(scanned.hint(ws_ink_del))

        # 有贴纸、改译、论文笔记、页边讨论
        ws_sticker = _make_ws(
            self.lib_root,
            "stk00001",
            blank,
            reader={"stickers": {"s1": {"id": "s1", "assetId": "star", "deleted": False}}},
        )
        self.assertFalse(scanned.hint(ws_sticker))
        ws_edit = _make_ws(
            self.lib_root,
            "edt00001",
            blank,
            reader={"edits": {"p1-1": {"zh": "改过译文", "base": "00000000", "at": "2026-01-01T00:00:00+00:00"}}},
        )
        self.assertFalse(scanned.hint(ws_edit))
        ws_pnote = _make_ws(self.lib_root, "pnt00001", blank, reader={"paper_note": {"body": "整篇笔记"}})
        self.assertFalse(scanned.hint(ws_pnote))
        ws_disc = _make_ws(
            self.lib_root,
            "dsc00001",
            blank,
            discussion={"entries": [{"id": "d1", "kind": "qa", "body": "讨论内容"}]},
        )
        self.assertFalse(scanned.hint(ws_disc))

        # 活动任务状态拦住；已结束/出错/取消不拦
        for state in ("queued", "running", "confirm"):
            ws_job = _make_ws(self.lib_root, f"job_{state}", blank, job={"state": state})
            self.assertFalse(scanned.hint(ws_job), f"state={state} should suppress hint")
        for state in ("done", "error", "cancelled"):
            ws_job = _make_ws(self.lib_root, f"job_{state}", blank, job={"state": state})
            self.assertTrue(scanned.hint(ws_job), f"state={state} should allow hint")

    def test_cache_and_invalidation_on_pdf_change(self):
        ws = _make_ws(self.lib_root, "cache001", [""] * 5, pdf_bytes=b"%PDF-1.4\nshort\n%%EOF\n")
        first = scanned.text_layer(ws)
        self.assertEqual(first, {"pages": 5, "with_text": 0})
        cache_file = ws.root / "extract" / scanned.CACHE_NAME
        self.assertTrue(cache_file.is_file())
        cached_json = json.loads(cache_file.read_text(encoding="utf-8"))
        self.assertEqual(cached_json["pages"], 5)
        self.assertEqual(cached_json["with_text"], 0)

        # 不动 PDF 只改 txt：命中旧缓存
        (ws.root / "extract" / "page-001.txt").write_text("Long enough replacement text on page one.", encoding="utf-8")
        (ws.root / "extract" / "page-002.txt").write_text("Long enough replacement text on page two.", encoding="utf-8")
        self.assertEqual(scanned.text_layer(ws), {"pages": 5, "with_text": 0})

        # 改动 PDF（大小与 mtime 变化）：缓存作废并重新统计
        pdf = ws.root / "source.pdf"
        pdf.write_bytes(b"%PDF-1.4\nupdated-longer-pdf-content-v2\n%%EOF\n")
        st = pdf.stat()
        os.utime(pdf, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
        second = scanned.text_layer(ws)
        self.assertEqual(second, {"pages": 5, "with_text": 2})
        updated_json = json.loads(cache_file.read_text(encoding="utf-8"))
        self.assertEqual(updated_json["with_text"], 2)
        self.assertNotEqual(updated_json["stamp"], cached_json["stamp"])

    def test_library_summary_includes_scan_hint_and_handles_errors(self):
        ws_scan = _make_ws(self.lib_root, "sum00001", [""] * 4)
        ws_text = _make_ws(self.lib_root, "sum00002", ["Regular PDF page text with plenty of letters."] * 4)
        self.assertTrue(self.lib.summary(ws_scan)["scan_hint"])
        self.assertFalse(self.lib.summary(ws_text)["scan_hint"])

        with mock.patch.object(scanned, "summary_hint", side_effect=RuntimeError("boom")):
            summary = self.lib.summary(ws_scan)
            self.assertFalse(summary["scan_hint"])

    def test_ready_and_start_enqueue(self):
        ws = _make_ws(self.lib_root, "run00001", [""] * 5)
        ws_local = _make_ws(self.lib_root, "run00002", [""] * 5, item={"local_only": True})
        ws_text = _make_ws(self.lib_root, "run00003", ["Enough digital text on every page here."] * 5)
        fake_jobs = _FakeJobs()

        # 默认未开启 MinerU -> ready 为假，start 报错
        self.assertFalse(scanned.ready(ws))
        with self.assertRaises(ValueError):
            scanned.start(ws, fake_jobs)
        self.assertEqual(fake_jobs.calls, [])

        # 开启但只配了非本地服务：普通论文可用，仅本地论文不可用
        mineru.save_settings({
            "enabled": True,
            "services": [{"url": "https://example.com/mineru", "local": False, "key": ""}],
        })
        self.assertTrue(scanned.ready(ws))
        self.assertFalse(scanned.ready(ws_local))
        with self.assertRaises(ValueError):
            scanned.start(ws_local, fake_jobs)

        # 非扫描件（hint 为假）即使 ready 为真也报错
        with self.assertRaises(ValueError):
            scanned.start(ws_text, fake_jobs)
        self.assertEqual(fake_jobs.calls, [])

        # hint 与 ready 都为真 -> 排一个覆盖全部页的 read 任务
        res = scanned.start(ws, fake_jobs)
        self.assertEqual(res, {"ok": True})
        self.assertEqual(len(fake_jobs.calls), 1)
        pid, kw = fake_jobs.calls[0]
        self.assertEqual(pid, "run00001")
        self.assertEqual(kw["pages"], [1, 2, 3, 4, 5])
        self.assertTrue(kw["translate_after"])
        self.assertTrue(kw["read"])

        # 加上本地服务后，仅本地扫描件也可启动
        mineru.save_settings({
            "enabled": True,
            "services": [
                {"url": "https://example.com/mineru", "local": False, "key": ""},
                {"url": "http://127.0.0.1:18800", "local": True, "key": ""},
            ],
        })
        self.assertTrue(scanned.ready(ws_local))
        self.assertEqual(scanned.start(ws_local, fake_jobs), {"ok": True})
        self.assertEqual(len(fake_jobs.calls), 2)

    def test_http_get_and_post_scan_endpoints(self):
        ws = _make_ws(self.lib_root, "http0001", [""] * 3)
        fake_jobs = _FakeJobs()
        fake_app = _FakeApp(self.lib, fake_jobs)

        class _TestHandler(server.Handler):
            app = fake_app

            def log_message(self, fmt, *args):
                pass

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), _TestHandler)
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        base = f"http://127.0.0.1:{httpd.server_address[1]}"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def req(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
            data = json.dumps(body).encode("utf-8") if body is not None else None
            headers = {"X-Token": fake_app.token} if method == "POST" else {}
            if data is not None:
                headers["Content-Type"] = "application/json"
            r = urllib.request.Request(base + path, data=data, method=method, headers=headers)
            try:
                with opener.open(r, timeout=5) as resp:
                    return resp.status, json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                return exc.code, json.loads(exc.read().decode("utf-8"))

        # 不存在的论文 -> 404
        code, payload = req("GET", "/api/yanmo/mineru/scan?id=missing1")
        self.assertEqual(code, 404)

        # 未开 MinerU -> hint=True, ready=False，POST 报 400
        code, payload = req("GET", f"/api/yanmo/mineru/scan?id={ws.id}")
        self.assertEqual(code, 200)
        self.assertEqual(payload, {"hint": True, "ready": False})

        code, payload = req("POST", "/api/yanmo/mineru/scan", {"id": ws.id})
        self.assertEqual(code, 400)
        self.assertTrue(payload.get("error"))
        self.assertEqual(fake_jobs.calls, [])

        # 开启 MinerU -> GET ready=True，POST 200 并排入 read 任务
        mineru.save_settings({
            "enabled": True,
            "services": [{"url": "http://127.0.0.1:18800", "local": True, "key": ""}],
        })
        code, payload = req("GET", f"/api/yanmo/mineru/scan?id={ws.id}")
        self.assertEqual(code, 200)
        self.assertEqual(payload, {"hint": True, "ready": True})

        code, payload = req("POST", "/api/yanmo/mineru/scan", {"id": ws.id})
        self.assertEqual(code, 200)
        self.assertEqual(payload, {"ok": True})
        self.assertEqual(len(fake_jobs.calls), 1)
        self.assertEqual(fake_jobs.calls[0][1]["pages"], [1, 2, 3])
        self.assertTrue(fake_jobs.calls[0][1]["read"])


if __name__ == "__main__":
    unittest.main()
