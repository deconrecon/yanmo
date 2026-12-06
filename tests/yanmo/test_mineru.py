"""研墨：MinerU PDF 版面解析接入单元测试。  python -m unittest tests.yanmo.test_mineru"""
from __future__ import annotations

import io
import json
import re
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from easyread.app import config
from easyread.engines import engines
from easyread.library.store import Workspace, write_json_atomic
from easyread.pdf import pdfwork
from easyread.translate import translate
from easyread.yanmo import local_only, mineru, mineru_blocks, mineru_local


def _mini_pdf_bytes(marker: bytes = b"v1") -> bytes:
    """构造最小合法单页 PDF 字节流，支持不同 marker 产生不同 SHA-256。"""
    text = b"Hello MinerU " + marker
    stream = b"BT /F1 12 Tf 30 140 Td (" + text + b") Tj ET"
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for idx, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{idx} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
    xref_pos = len(out)
    out += f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode("ascii")
    for off in offsets[1:]:
        out += f"{off:010d} 00000 n \n".encode("ascii")
    out += f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    return bytes(out)


def _sample_structured_pages() -> dict[int, list[dict]]:
    """按 MinerU 4.3 structured_content.json 真实结构构造 5 页测试数据（page_idx 0..4）。"""
    return {
        0: [
            {"type": "aside_text", "bbox": [0.02, 0.25, 0.06, 0.70], "content": "arXiv:2501.00001v1"},
            {"type": "doc_title", "bbox": [0.20, 0.10, 0.80, 0.14], "level": 1, "content": "Attention Test Paper"},
            {"type": "paragraph_title", "bbox": [0.45, 0.18, 0.55, 0.20], "level": 2, "content": "Abstract"},
            {"type": "text", "bbox": [0.17, 0.22, 0.83, 0.34], "content": "We propose a fast parser for academic PDFs."},
            {
                "type": "image",
                "bbox": [0.25, 0.38, 0.75, 0.62],
                "content": "",
                "captions": [{"bbox": [0.20, 0.63, 0.80, 0.66], "content": "Figure 1: System architecture."}],
                "footnotes": [],
                "image_source": "images/page_0_image_0.jpg",
            },
            {"type": "page_footnote", "bbox": [0.17, 0.86, 0.82, 0.90], "content": "<sup>1</sup>Equal contribution."},
            {"type": "footer", "bbox": [0.17, 0.92, 0.75, 0.94], "content": "Conference 2026"},
            {"type": "page_number", "bbox": [0.49, 0.94, 0.51, 0.95], "content": "1"},
        ],
        1: [
            {"type": "paragraph_title", "bbox": [0.17, 0.09, 0.40, 0.11], "level": 2, "content": "1 Method"},
            {
                "type": "equation",
                "bbox": [0.30, 0.15, 0.82, 0.20],
                "content": r"\mathrm{Attn}(Q, K, V) = \mathrm{softmax}\left(\frac{Q K^T}{\sqrt{d_k}}\right) V \tag{1}",
                "image_source": "images/page_1_equation_1.jpg",
            },
            {
                "type": "table",
                "bbox": [0.20, 0.28, 0.80, 0.45],
                "content": (
                    "<table><tbody>"
                    "<tr><td rowspan=\"2\">Model</td><td colspan=\"2\">Score</td></tr>"
                    "<tr><td>EN-DE</td><td>EN-FR</td></tr>"
                    "<tr><td>Ours</td><td>28.4</td><td>41.8</td></tr>"
                    "</tbody></table>"
                ),
                "captions": [{"bbox": [0.17, 0.24, 0.82, 0.27], "content": "Table 1: Main results."}],
                "footnotes": [{"bbox": [0.17, 0.46, 0.82, 0.48], "content": "Higher is better."}],
                "image_source": "images/page_1_table_2.jpg",
            },
            {"type": "paragraph_title", "bbox": [0.17, 0.65, 0.30, 0.67], "level": 2, "content": "References"},
            {
                "type": "ref_text",
                "bbox": [0.18, 0.70, 0.82, 0.74],
                "content": "[1] Jimmy Lei Ba et al. Layer normalization. arXiv:1607.06450, 2016.",
            },
            {"type": "page_number", "bbox": [0.49, 0.94, 0.51, 0.95], "content": "2"},
        ],
        2: [
            {
                "type": "ref_text",
                "bbox": [0.18, 0.10, 0.82, 0.14],
                "content": "[2] Dzmitry Bahdanau et al. Neural machine translation. CoRR, 2014.",
            },
            {
                "type": "ref_text",
                "bbox": [0.18, 0.16, 0.82, 0.20],
                "content": "[3] Alex Graves. Generating sequences with RNNs. 2013.",
            },
            {"type": "page_number", "bbox": [0.49, 0.94, 0.51, 0.95], "content": "3"},
        ],
        3: [
            {"type": "text", "bbox": [0.17, 0.10, 0.82, 0.18], "content": "Fourth page analysis paragraph."},
        ],
        4: [
            {"type": "text", "bbox": [0.17, 0.10, 0.82, 0.18], "content": "Fifth page appendix paragraph."},
        ],
    }


def _parse_page_range(spec: str) -> list[int]:
    out: list[int] = []
    for part in str(spec or "").split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            out.extend(range(int(a), int(b) + 1))
        else:
            out.append(int(part))
    return out


class _FakeMinerUV1Server:
    """线程内假 MinerU 4.x V1 服务，支持创建、上传、轮询、取消、tier 校验与真实结构 zip。"""

    def __init__(
        self,
        structured_pages: dict[int, list[dict]] | None = None,
        supported_tiers: list[str] | None = None,
        require_auth: str = "",
        fail_page_ranges: set[str] | None = None,
    ):
        self.structured_pages = structured_pages if structured_pages is not None else _sample_structured_pages()
        self.supported_tiers = list(supported_tiers) if supported_tiers is not None else ["flash", "basic", "standard"]
        self.require_auth = require_auth
        self.fail_page_ranges = set(fail_page_ranges or ())
        self.requests: list[tuple[str, str]] = []
        self.tasks: dict[str, dict] = {}
        self.uploaded_sha256: set[str] = set()
        self.upload_count = 0
        self.canceled_tasks: list[str] = []
        self._seq = 0
        self._lock = threading.Lock()
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), self._make_handler())
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def start(self) -> "_FakeMinerUV1Server":
        self._thread.start()
        return self

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()

    def _make_zip(self, page_range: str) -> bytes:
        wanted = set(_parse_page_range(page_range))
        pages = []
        for idx in sorted(self.structured_pages):
            if not wanted or (idx + 1) in wanted:
                pages.append({"page_idx": idx, "blocks": self.structured_pages[idx]})
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("structured_content.json", json.dumps({"pages": pages}, ensure_ascii=False))
            zf.writestr("middle_json.json", json.dumps({"schema": "docvortex.middle", "version": "2.0"}))
            zf.writestr("markdown.md", "<!-- docvortex -->")
        return buf.getvalue()

    def _make_handler(self):
        srv = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def _send_json(self, code: int, obj: dict):
                raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _check_auth(self) -> bool:
                if not srv.require_auth:
                    return True
                if self.headers.get("Authorization") == f"Bearer {srv.require_auth}":
                    return True
                self._send_json(401, {"error": {"message": "unauthorized"}})
                return False

            def do_GET(self):
                with srv._lock:
                    srv.requests.append(("GET", self.path))
                if not self._check_auth():
                    return
                if self.path == "/openapi.json":
                    return self._send_json(200, {"paths": {"/v1/tasks": {}, "/v1/health": {}, "/v1/tiers": {}}})
                if self.path == "/v1/health":
                    return self._send_json(200, {"status": "ok", "version": "4.3.0", "runtime": {"device": "mps"}})
                if self.path == "/v1/tiers":
                    return self._send_json(200, {"object": "list", "data": [{"id": t} for t in srv.supported_tiers]})
                m_res = re.match(r"^/v1/tasks/([^/]+)/result\.zip$", self.path)
                if m_res:
                    tid = m_res.group(1)
                    task = srv.tasks.get(tid) or {}
                    data = srv._make_zip(task.get("page_range", ""))
                    self.send_response(200)
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                m_poll = re.match(r"^/v1/tasks/([^/]+)$", self.path)
                if m_poll:
                    tid = m_poll.group(1)
                    with srv._lock:
                        task = srv.tasks.get(tid)
                        if not task:
                            return self._send_json(404, {"error": {"message": "not found"}})
                        task["polls"] += 1
                        if task.get("canceled"):
                            return self._send_json(200, {"task_id": tid, "status": "canceled", "files": [{"status": "canceled"}]})
                        if task["polls"] == 1:
                            return self._send_json(200, {"task_id": tid, "status": "running", "files": [{"status": "running"}]})
                        if task["page_range"] in srv.fail_page_ranges:
                            return self._send_json(
                                200,
                                {
                                    "task_id": tid,
                                    "status": "failed",
                                    "files": [{"status": "failed", "error": {"code": "parse_failed", "message": "mock group failure"}}],
                                },
                            )
                        return self._send_json(
                            200,
                            {
                                "task_id": tid,
                                "status": "completed",
                                "files": [{"status": "completed", "result_url": f"/v1/tasks/{tid}/result.zip"}],
                            },
                        )
                self._send_json(404, {"error": {"message": "not found"}})

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length else b""
                with srv._lock:
                    srv.requests.append(("POST", self.path))
                if not self._check_auth():
                    return
                m_cancel = re.match(r"^/v1/tasks/([^/]+)/cancel$", self.path)
                if m_cancel:
                    tid = m_cancel.group(1)
                    with srv._lock:
                        srv.canceled_tasks.append(tid)
                        if tid in srv.tasks:
                            srv.tasks[tid]["canceled"] = True
                    return self._send_json(200, {"ok": True})
                if self.path == "/v1/tasks":
                    body = json.loads(raw.decode("utf-8"))
                    tier = str(body.get("tier") or "standard")
                    if tier not in srv.supported_tiers:
                        return self._send_json(400, {"error": {"param": "tier", "message": f"unsupported tier {tier}"}})
                    f0 = (body.get("files") or [{}])[0]
                    sha = str(f0.get("sha256sum") or "")
                    with srv._lock:
                        srv._seq += 1
                        tid = f"t{srv._seq}"
                        srv.tasks[tid] = {
                            "page_range": str(body.get("page_range") or ""),
                            "tier": tier,
                            "sha256": sha,
                            "polls": 0,
                        }
                        need_upload = not (sha and sha in srv.uploaded_sha256)
                    file_entry: dict = {"file_id": f"f{srv._seq}"}
                    if need_upload:
                        file_entry["upload"] = {
                            "url": f"/v1/tasks/{tid}/uploads/f{srv._seq}",
                            "headers": {"Content-Type": "application/octet-stream"},
                        }
                    return self._send_json(200, {"task_id": tid, "status": "waiting-file", "files": [file_entry]})
                self._send_json(404, {"error": {"message": "not found"}})

            def do_PUT(self):
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length) if length else b""
                with srv._lock:
                    srv.requests.append(("PUT", self.path))
                    srv.upload_count += 1
                    m = re.match(r"^/v1/tasks/([^/]+)/uploads/", self.path)
                    if m and m.group(1) in srv.tasks:
                        sha = srv.tasks[m.group(1)].get("sha256")
                        if sha:
                            srv.uploaded_sha256.add(sha)
                if not self._check_auth():
                    return
                self._send_json(200, {"ok": True})

        return Handler


class _FakeMinerULegacyServer:
    """线程内假旧版 MinerU 2.x/3.x 服务（仅 /openapi.json 与 /file_parse）。"""

    def __init__(self):
        self.received_ranges: list[tuple[str, str]] = []
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), self._make_handler())
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def start(self) -> "_FakeMinerULegacyServer":
        self._thread.start()
        return self

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()

    def _make_handler(self):
        srv = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def _send_json(self, code: int, obj: dict):
                raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                if self.path == "/openapi.json":
                    return self._send_json(200, {"paths": {"/file_parse": {}}})
                self._send_json(404, {"error": "not found"})

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length else b""
                if self.path == "/file_parse":
                    text = raw.decode("latin1")
                    m_s = re.search(r'name="start_page_id"\r\n\r\n(\d+)', text)
                    m_e = re.search(r'name="end_page_id"\r\n\r\n(\d+)', text)
                    s_id = int(m_s.group(1)) if m_s else 0
                    e_id = int(m_e.group(1)) if m_e else 0
                    srv.received_ranges.append((str(s_id), str(e_id)))
                    items = [
                        {"type": "text", "text_level": 0, "text": f"Legacy page {p + 1} prose.", "page_idx": p}
                        for p in range(s_id, e_id + 1)
                    ]
                    return self._send_json(200, {"results": {"source": {"content_list": json.dumps(items)}}})
                self._send_json(404, {"error": "not found"})

        return Handler


def _make_paper_ws(lib_root: Path, pid: str, n_pages: int, pdf_marker: bytes = b"v1", local_flag: bool = False) -> Workspace:
    folder = lib_root / pid
    (folder / "extract").mkdir(parents=True)
    (folder / "source.pdf").write_bytes(_mini_pdf_bytes(pdf_marker))
    for n in range(1, n_pages + 1):
        (folder / "extract" / f"page-{n:03d}.txt").write_text(
            f"Original extracted text for page {n} with enough letters for validation.", encoding="utf-8"
        )
    pages = [{"n": n, "w": 600, "h": 800, "img": f"pages/page-{n:03d}.webp"} for n in range(1, n_pages + 1)]
    write_json_atomic(
        folder / "paper.json",
        {
            "meta": {"pages": pages, "page_count": n_pages},
            "translation": {"done_pages": []},
            "glossary": [],
            "references": [],
            "blocks": [],
        },
    )
    write_json_atomic(folder / "item.json", {"local_only": True} if local_flag else {})
    return Workspace(folder)


class MinerUTableAndBlocksTest(unittest.TestCase):
    def test_html_table_expands_rowspan_and_colspan(self):
        html = """
        <table>
          <thead>
            <tr>
              <th rowspan="2">Method</th>
              <th colspan="2">Benchmark A</th>
            </tr>
            <tr>
              <th>Acc</th>
              <th>F1</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td rowspan="2">Ours</td>
              <td>91.2%</td>
              <td>89.4</td>
            </tr>
            <tr>
              <td>92.0%</td>
              <td>90.1</td>
            </tr>
          </tbody>
        </table>
        """
        head, rows, align = mineru_blocks.parse_html_table(html)
        self.assertEqual(head, [["Method", "Benchmark A", ""], ["", "Acc", "F1"]])
        self.assertEqual(rows, [["Ours", "91.2%", "89.4"], ["", "92.0%", "90.1"]])
        self.assertEqual(align, "lrr")

    def test_html_table_without_thead_infers_grouped_header(self):
        html = (
            "<table><tbody>"
            "<tr><td rowspan=\"2\">Model</td><td colspan=\"2\">BLEU</td><td colspan=\"2\">FLOPs</td></tr>"
            "<tr><td>EN-DE</td><td>EN-FR</td><td>EN-DE</td><td>EN-FR</td></tr>"
            "<tr><td>Transformer</td><td>28.4</td><td>41.8</td><td>2.3</td><td>1.9</td></tr>"
            "</tbody></table>"
        )
        head, rows, align = mineru_blocks.parse_html_table(html)
        self.assertEqual(head, [["Model", "BLEU", "", "FLOPs", ""], ["", "EN-DE", "EN-FR", "EN-DE", "EN-FR"]])
        self.assertEqual(rows, [["Transformer", "28.4", "41.8", "2.3", "1.9"]])
        self.assertEqual(align, "lrrrr")

    def test_markdown_table_and_inline_html_cleanup(self):
        md = "| Layer | Complexity |\n| --- | --- |\n| Self-Attention | O(n<sup>2</sup>) |\n| Conv | O(log<sub>k</sub>(n)) |"
        head, rows, align = mineru_blocks.parse_markdown_table(md)
        self.assertEqual(head, [["Layer", "Complexity"]])
        self.assertEqual(rows[0][1], "O(n²)")
        self.assertIn(r"$_{\mathrm{k}}$", rows[1][1])
        self.assertEqual(mineru_blocks.clean_inline_html("pre-so<u>ftmax</u> &amp; x<sup>1</sup>"), "pre-softmax & x¹")

    def test_reconcile_floats_and_structured_content(self):
        tmp = tempfile.mkdtemp(prefix="yanmo-mineru-blk-")
        self.addCleanup(shutil.rmtree, tmp, True)
        ws = _make_paper_ws(Path(tmp), "p1", 2)
        sc = {
            "pages": [
                {
                    "page_idx": 0,
                    "blocks": [
                        {"type": "image", "bbox": [0.10, 0.10, 0.45, 0.25], "captions": ["Panel A"]},
                        {
                            "type": "image",
                            "bbox": [0.48, 0.10, 0.88, 0.25],
                            "captions": [{"bbox": [0.10, 0.27, 0.88, 0.30], "content": "Figure 1: Combined panels."}],
                        },
                        {"type": "text", "bbox": [0.10, 0.35, 0.88, 0.40], "content": "First half,"},
                        {"type": "text", "bbox": [0.10, 0.41, 0.88, 0.45], "content": "second half.", "continues_prev": True},
                        {"type": "ref_text", "bbox": [0.10, 0.80, 0.88, 0.85], "content": "[12] Smith 2024. A paper."},
                    ],
                }
            ]
        }
        cl = mineru_blocks.structured_content_to_content_list(sc)
        ok, data = mineru_blocks.build_blocks(ws, {1: cl}, [1])
        self.assertEqual(ok, [1])
        figs = [b for b in data["blocks"] if b["type"] == "figure"]
        self.assertEqual(len(figs), 1)
        self.assertEqual(figs[0]["box"], [0.1, 0.1, 0.88, 0.25])
        self.assertEqual(figs[0]["box_source"], "mineru")
        self.assertEqual(figs[0]["caption_en"], "Figure 1: Combined panels.")
        para = next(b for b in data["blocks"] if b["type"] == "para")
        self.assertEqual(para["en"], "First half, second half.")
        self.assertEqual(data["references"], [{"id": "12", "text": "Smith 2024. A paper.", "page": 1}])

    def test_page1_strips_title_and_authors_keeps_copyright_footnote_and_page2(self):
        tmp = tempfile.mkdtemp(prefix="yanmo-mineru-front-")
        self.addCleanup(shutil.rmtree, tmp, True)
        ws = _make_paper_ws(Path(tmp), "p_front", 2)
        ws.update("paper", lambda p: p["meta"].update({"authors": "Alice Example, Bob Sample, Carol Li"}))

        p1 = [
            {
                "type": "text",
                "text_level": 0,
                "text": "Provided proper attribution is provided, Publisher grants permission to reproduce figures.",
                "page_idx": 0,
            },
            {"type": "text", "text_level": 1, "text": "Fast Sequence Models", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "**Alice Example**∗ Example Lab alice@example.com", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "**Bob N. Sample**<sup>∗</sup> Example University", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "**Carol Li**<sup>∗</sup> Research Institute", "page_idx": 0},
            {"type": "text", "text_level": 2, "text": "Abstract", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "We propose a simple sequence model.", "page_idx": 0},
            {"type": "page_footnote", "text": "†Work performed at Example Lab.", "page_idx": 0},
            {"type": "page_footnote", "text": "<sup>∗</sup>Equal contribution by Alice Example and Bob Sample.", "page_idx": 0},
        ]
        p2 = [
            {
                "type": "text",
                "text_level": 0,
                "text": "Following Alice Example, contact team@example.com for details.",
                "page_idx": 1,
            },
        ]
        ok, data = mineru_blocks.build_blocks(ws, {1: p1, 2: p2}, [1, 2])
        self.assertEqual(ok, [1, 2])
        self.assertEqual(data["meta"]["title_en"], "Fast Sequence Models")

        p1_blocks = [b for b in data["blocks"] if b["page"] == 1]
        p1_texts = [b.get("en") or "" for b in p1_blocks]
        self.assertNotIn("Fast Sequence Models", p1_texts)
        self.assertFalse(any("alice@example.com" in t for t in p1_texts))
        self.assertFalse(any("Bob N. Sample" in t for t in p1_texts))
        self.assertFalse(any("Carol Li" in t for t in p1_texts))
        self.assertTrue(any("Provided proper attribution" in t for t in p1_texts))
        self.assertTrue(any(b["type"] == "heading" and b["en"] == "Abstract" for b in p1_blocks))
        self.assertEqual(sum(1 for b in p1_blocks if b.get("role") == "footnote"), 2)

        p2_blocks = [b for b in data["blocks"] if b["page"] == 2]
        self.assertEqual(len(p2_blocks), 1)
        self.assertIn("Alice Example", p2_blocks[0]["en"])
        self.assertIn("team@example.com", p2_blocks[0]["en"])

        # meta.title_en 已有值且大小写/标点略异时也能匹配去掉标题块
        ws.update("paper", lambda p: p["meta"].update({"title_en": "fast sequence models!"}))
        _, data2 = mineru_blocks.build_blocks(ws, {1: p1}, [1])
        self.assertFalse(any(b["type"] == "heading" and b["en"] == "Fast Sequence Models" for b in data2["blocks"]))

    def test_cross_page_para_join_and_non_join_cases(self):
        tmp = tempfile.mkdtemp(prefix="yanmo-mineru-join-")
        self.addCleanup(shutil.rmtree, tmp, True)
        ws = _make_paper_ws(Path(tmp), "p_join", 4)
        by_page = {
            1: [
                {"type": "text", "text_level": 0, "text": "Attention is computed as a weighted sum", "page_idx": 0},
            ],
            2: [
                {
                    "type": "image",
                    "bbox": [0.2, 0.1, 0.8, 0.3],
                    "image_caption": [{"content": "Figure 2: Attention diagram."}],
                    "page_idx": 1,
                },
                {
                    "type": "text",
                    "text_level": 0,
                    "text": "of the values, where each weight is learned.",
                    "continues_prev": True,
                    "page_idx": 1,
                },
                {
                    "type": "text",
                    "text_level": 0,
                    "text": "We compute attention in parallel, yielding $d_v$-dimensional",
                    "page_idx": 1,
                },
                {"type": "page_footnote", "text": "<sup>4</sup>Dot products grow with dimension.", "page_idx": 1},
            ],
            3: [
                {"type": "text", "text_level": 0, "text": "output values. These are concatenated.", "page_idx": 2},
                {"type": "text", "text_level": 0, "text": "We study multi-head atten-", "page_idx": 2},
            ],
            4: [
                {"type": "text", "text_level": 0, "text": "tion layers in detail.", "page_idx": 3},
            ],
        }
        ok, data = mineru_blocks.build_blocks(ws, by_page, [1, 2, 3, 4])
        self.assertEqual(ok, [1, 2, 3, 4])
        blks = data["blocks"]
        self.assertEqual(len(blks), 5)
        self.assertEqual(blks[0]["page"], 1)
        self.assertEqual(blks[0]["en"], "Attention is computed as a weighted sum of the values, where each weight is learned.")
        self.assertNotIn("cont", blks[0])
        self.assertEqual(blks[1]["type"], "figure")
        self.assertEqual(blks[1]["id"], "fig2")
        self.assertEqual(blks[2]["page"], 2)
        self.assertEqual(
            blks[2]["en"],
            "We compute attention in parallel, yielding $d_v$-dimensional output values. These are concatenated.",
        )
        # 脚注留在原地，排到拼好的段落后面
        self.assertEqual(blks[3]["role"], "footnote")
        self.assertEqual(blks[3]["num"], "4")
        # 连字符断词去掉连字符直接拼接，第 4 页允许不剩块
        self.assertEqual(blks[4]["page"], 3)
        self.assertEqual(blks[4]["en"], "We study multi-head attention layers in detail.")
        self.assertEqual([b for b in blks if b["page"] == 4], [])

        # 反例：P 以句末标点+引号/脚注标记结尾且 C 大写开头不接；role 不同不接
        ws2 = _make_paper_ws(Path(tmp), "p_nojoin", 3)
        no_join = {
            1: [
                {"type": "text", "text_level": 2, "text": "Abstract", "page_idx": 0},
                {"type": "text", "text_level": 0, "text": "This abstract does not end with a period", "page_idx": 0},
            ],
            2: [
                {"type": "text", "text_level": 0, "text": "continuation with different role.", "page_idx": 1},
                {"type": "text", "text_level": 0, "text": 'This sentence ends inside quotes."[^1]', "page_idx": 1},
            ],
            3: [
                {"type": "text", "text_level": 0, "text": "Next paragraph starts uppercase.", "page_idx": 2},
            ],
        }
        _, data2 = mineru_blocks.build_blocks(ws2, no_join, [1, 2, 3])
        paras = [b for b in data2["blocks"] if b["type"] == "para"]
        self.assertEqual(len(paras), 4)
        self.assertEqual(paras[0]["role"], "abstract")
        self.assertEqual(paras[0]["en"], "This abstract does not end with a period")
        self.assertEqual(paras[1]["en"], "continuation with different role.")
        self.assertEqual(paras[2]["en"], 'This sentence ends inside quotes."[^1]')
        self.assertEqual(paras[3]["en"], "Next paragraph starts uppercase.")

    def test_caption_prefix_extracts_heading_or_drops_short_noise(self):
        tmp = tempfile.mkdtemp(prefix="yanmo-mineru-cap-")
        self.addCleanup(shutil.rmtree, tmp, True)
        ws = _make_paper_ws(Path(tmp), "p_cap", 3)
        (ws.root / "extract" / "page-001.txt").write_text(
            "Attention Visualizations\nInput-Input Layer5\nFigure 3: An example of long-distance dependencies.\n13\n",
            encoding="utf-8",
        )
        (ws.root / "extract" / "page-003.txt").write_text(
            "Attention Visualizations\nFigure 5: Another view.\n",
            encoding="utf-8",
        )
        by_page = {
            1: [
                {
                    "type": "image",
                    "bbox": [0.19, 0.12, 0.82, 0.38],
                    "image_caption": [
                        {"bbox": [0.17, 0.09, 0.38, 0.11], "content": "Attention Visualizationsp - p y"},
                        {"bbox": [0.17, 0.39, 0.82, 0.45], "content": "Figure 3: An example of long-distance dependencies."},
                    ],
                    "image_footnote": [],
                    "page_idx": 0,
                },
            ],
            2: [
                {
                    "type": "table",
                    "bbox": [0.20, 0.20, 0.80, 0.40],
                    "table_caption": ["Noise x y Table 2: Summary metrics."],
                    "table_body": "<table><tbody><tr><th>Model</th><th>Score</th></tr><tr><td>A</td><td>90.1</td></tr></tbody></table>",
                    "page_idx": 1,
                },
                {
                    "type": "image",
                    "bbox": [0.20, 0.50, 0.80, 0.75],
                    "image_caption": [
                        "This introductory sentence explains the error curve below.",
                        "Fig. 4: Error curve.",
                    ],
                    "page_idx": 1,
                },
            ],
            3: [
                {"type": "text", "text_level": 1, "text": "Attention Visualizations", "page_idx": 2},
                {
                    "type": "image",
                    "bbox": [0.19, 0.12, 0.82, 0.38],
                    "image_caption": ["Attention Visualizationsp - p y", "Figure 5: Another view."],
                    "page_idx": 2,
                },
            ],
        }
        ok, data = mineru_blocks.build_blocks(ws, by_page, [1, 2, 3])
        self.assertEqual(ok, [1, 2, 3])

        p1_blocks = [b for b in data["blocks"] if b["page"] == 1]
        self.assertEqual(len(p1_blocks), 2)
        self.assertEqual(p1_blocks[0]["type"], "heading")
        self.assertEqual(p1_blocks[0]["level"], 1)
        self.assertEqual(p1_blocks[0]["num"], "")
        self.assertEqual(p1_blocks[0]["en"], "Attention Visualizations")
        self.assertEqual(p1_blocks[1]["type"], "figure")
        self.assertEqual(p1_blocks[1]["id"], "fig3")
        self.assertEqual(p1_blocks[1]["num"], "3")
        self.assertEqual(p1_blocks[1]["caption_en"], "Figure 3: An example of long-distance dependencies.")

        # 第 2 页文字层没有匹配行：短前缀丢掉；至少 4 个词的前缀保留为普通段落
        p2_blocks = [b for b in data["blocks"] if b["page"] == 2]
        self.assertEqual([b["type"] for b in p2_blocks], ["table", "para", "figure"])
        self.assertEqual(p2_blocks[0]["id"], "tab2")
        self.assertEqual(p2_blocks[0]["num"], "2")
        self.assertEqual(p2_blocks[0]["caption_en"], "Table 2: Summary metrics.")
        self.assertEqual(p2_blocks[1]["en"], "This introductory sentence explains the error curve below.")
        self.assertEqual(p2_blocks[2]["id"], "fig4")
        self.assertEqual(p2_blocks[2]["num"], "4")
        self.assertEqual(p2_blocks[2]["caption_en"], "Fig. 4: Error curve.")

        # 第 3 页已有同样文字的标题时不重复插入
        p3_blocks = [b for b in data["blocks"] if b["page"] == 3]
        self.assertEqual([b["type"] for b in p3_blocks], ["heading", "figure"])
        self.assertEqual(p3_blocks[1]["id"], "fig5")
        self.assertEqual(p3_blocks[1]["num"], "5")

    def test_consecutive_bullet_texts_merge_into_unordered_list(self):
        tmp = tempfile.mkdtemp(prefix="yanmo-mineru-bul-")
        self.addCleanup(shutil.rmtree, tmp, True)
        ws = _make_paper_ws(Path(tmp), "p_bul", 1)
        p1 = [
            {"type": "text", "text_level": 0, "text": "The model uses attention in three ways:", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "• In encoder-decoder layers, queries come from the decoder.", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "• The encoder contains self-attention layers.", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "• Self-attention layers in the decoder are masked.", "page_idx": 0},
            {"type": "text", "text_level": 2, "text": "3.3 Feed-Forward Networks", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "• Standalone bullet note should stay a paragraph.", "page_idx": 0},
            {"type": "text", "text_level": 0, "text": "Normal closing paragraph.", "page_idx": 0},
        ]
        ok, data = mineru_blocks.build_blocks(ws, {1: p1}, [1])
        self.assertEqual(ok, [1])
        blks = data["blocks"]
        self.assertEqual([b["type"] for b in blks], ["para", "list", "heading", "para", "para"])
        self.assertFalse(blks[1]["ordered"])
        self.assertEqual(
            blks[1]["items"],
            [
                {"en": "In encoder-decoder layers, queries come from the decoder."},
                {"en": "The encoder contains self-attention layers."},
                {"en": "Self-attention layers in the decoder are masked."},
            ],
        )
        self.assertEqual(blks[3]["en"], "• Standalone bullet note should stay a paragraph.")


class MinerUSettingsAndProbeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        for p in (
            mock.patch.object(config, "CONFIG_PATH", self.tmp / "config.json"),
            mock.patch("easyread.app.i18n.lang", lambda: "zh"),
        ):
            p.start()
            self.addCleanup(p.stop)

    def test_settings_masking_and_preserves_key_on_masked_save(self):
        default = mineru.load_settings()
        self.assertFalse(default["enabled"])
        self.assertEqual(default["tier"], "standard")
        self.assertTrue(default["autostart"])
        self.assertEqual(default["services"][0]["url"], "http://127.0.0.1:18800")

        pub = mineru.save_settings({
            "enabled": True,
            "tier": "advanced",
            "services": [
                {"url": "http://127.0.0.1:18800/", "local": True, "key": ""},
                {"url": "https://mineru.example.com/", "local": False, "key": "secret-token-9876"},
            ],
        })
        self.assertTrue(pub["enabled"])
        self.assertEqual(pub["tier"], "advanced")
        self.assertEqual(pub["services"][0]["url"], "http://127.0.0.1:18800")
        self.assertEqual(pub["services"][1]["url"], "https://mineru.example.com")
        self.assertEqual(pub["services"][1]["key"], "••••9876")
        self.assertTrue(pub["services"][1]["has_key"])

        # 回传打码值时保留原密钥
        mineru.save_settings({
            "tier": "basic",
            "services": [
                {"url": "https://mineru.example.com", "local": True, "key": "••••9876"},
            ],
        })
        raw = mineru.load_settings()
        self.assertEqual(raw["tier"], "basic")
        self.assertEqual(raw["services"][0]["key"], "secret-token-9876")
        self.assertTrue(raw["services"][0]["local"])

        # 传空字符串清空密钥
        mineru.save_settings({"services": [{"url": "https://mineru.example.com", "local": True, "key": ""}]})
        self.assertEqual(mineru.load_settings()["services"][0]["key"], "")

        with self.assertRaises(ValueError):
            mineru.save_settings({"tier": "ultra"})
        with self.assertRaises(ValueError):
            mineru.save_settings({"services": [{"url": "ftp://example.com", "local": False, "key": ""}]})

    def test_probe_v1_and_legacy_with_masked_key(self):
        v1 = _FakeMinerUV1Server(require_auth="my-key-4321").start()
        self.addCleanup(v1.close)
        legacy = _FakeMinerULegacyServer().start()
        self.addCleanup(legacy.close)

        mineru.save_settings({"services": [{"url": v1.url, "local": True, "key": "my-key-4321"}]})
        res_v1 = mineru.probe({"url": v1.url, "local": True, "key": "••••4321"})
        self.assertTrue(res_v1["ok"])
        self.assertEqual(res_v1["flavor"], "v1")
        self.assertEqual(res_v1["version"], "4.3.0")
        self.assertEqual(res_v1["tiers"], ["flash", "basic", "standard"])
        self.assertIsNone(res_v1["error"])

        res_legacy = mineru.probe({"url": legacy.url, "local": True, "key": ""})
        self.assertTrue(res_legacy["ok"])
        self.assertEqual(res_legacy["flavor"], "legacy")
        self.assertIsNone(res_legacy["version"])
        self.assertIsNone(res_legacy["tiers"])

        res_bad = mineru.probe({"url": "not-a-url", "local": False, "key": ""})
        self.assertFalse(res_bad["ok"])
        self.assertTrue(res_bad["error"])


class MinerUPipelineTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.lib_root = self.tmp / "library"
        self.lib_root.mkdir()
        self.cfg = {
            "engine": "openai",
            "batch_pages": 2,
            "concurrency": 1,
            "openai": {"vision": False},
        }
        self.crop_calls: list[tuple[int, list[float]]] = []

        def fake_crop(root, page, box, name):
            self.crop_calls.append((page, list(box)))
            out = Path(root) / "figures"
            out.mkdir(exist_ok=True)
            rel = f"figures/{name}.webp"
            (Path(root) / rel).write_bytes(b"RIFF")
            return rel

        patches = [
            mock.patch.object(config, "CONFIG_PATH", self.tmp / "home" / "config.json"),
            mock.patch.object(config, "LOG_PATH", self.tmp / "home" / "easyread.log"),
            mock.patch("easyread.app.i18n.lang", lambda: "zh"),
            mock.patch.object(mineru, "_POLL_INTERVAL", 0.01),
            mock.patch.object(mineru_local, "find", return_value=None),
            mock.patch.object(translate.pdfwork, "locate", lambda root: None),
            mock.patch.object(translate.figures, "fill", lambda ws: 0),
            mock.patch.object(translate, "tex_problems", lambda tex: []),
            mock.patch.object(translate.netcheck, "problem", return_value=None),
            mock.patch("easyread.pdf.figures.pdfwork.crop", fake_crop),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def test_read_mode_v1_completes_without_llm(self):
        srv = _FakeMinerUV1Server().start()
        self.addCleanup(srv.close)
        ws = _make_paper_ws(self.lib_root, "p_read", 3)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [{"url": srv.url, "local": True, "key": ""}],
        })
        llm_calls = []
        with mock.patch.object(engines, "run", side_effect=lambda *a, **kw: llm_calls.append(True)):
            failed = translate.translate_pages(ws, self.cfg, [1, 2, 3], threading.Event(), lambda *a: None, read=True)

        self.assertEqual(failed, {})
        self.assertEqual(llm_calls, [])
        paper = ws.load("paper")
        self.assertEqual(paper["translation"]["done_pages"], [1, 2, 3])
        self.assertEqual(paper["translation"]["en_pages"], [1, 2, 3])
        self.assertEqual([r["id"] for r in paper["references"]], ["1", "2", "3"])
        fig = next(b for b in paper["blocks"] if b["type"] == "figure")
        self.assertEqual(fig["box_source"], "mineru")
        self.assertTrue(fig["src"].startswith("figures/crop-1-"))
        self.assertEqual(len(self.crop_calls), 1)
        tab = next(b for b in paper["blocks"] if b["type"] == "table")
        self.assertEqual(tab["head"], [["Model", "Score", ""], ["", "EN-DE", "EN-FR"]])
        self.assertEqual(tab["rows"], [["Ours", "28.4", "41.8"]])
        math_blk = next(b for b in paper["blocks"] if b["type"] == "math")
        self.assertEqual(math_blk["tag"], "1")
        # 确认页眉/页脚/侧边文字被过滤
        all_en = " ".join(str(b.get("en") or "") for b in paper["blocks"])
        self.assertNotIn("arXiv:2501.00001v1", all_en)
        self.assertNotIn("Conference 2026", all_en)

    def test_translate_mode_fills_text_only_after_mineru(self):
        srv = _FakeMinerUV1Server().start()
        self.addCleanup(srv.close)
        ws = _make_paper_ws(self.lib_root, "p_tr", 3)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [{"url": srv.url, "local": True, "key": ""}],
        })
        seen_images = []
        seen_keys = []

        def fake_llm(cfg_, prompt, cwd, images=None, cancel=None, meter=None):
            seen_images.append(images)
            marker = "要翻译的内容（键 → 英文）：\n"
            self.assertIn(marker, prompt)
            items = json.loads(prompt.split(marker, 1)[1])
            seen_keys.extend(sorted(items))
            zh = {}
            for k, v in items.items():
                if k.endswith("#head"):
                    zh[k] = [["模型", "分数", ""], ["", "英德", "英法"]]
                elif k.endswith("#rows"):  # 表格正文也补译：行名译了，数字原样
                    zh[k] = [["我们的", "28.4", "41.8"]]
                else:
                    zh[k] = f"译：{k}"
            return json.dumps({"zh": zh, "meta": {"title_zh": "注意力测试", "short_zh": "注意力测试"}}, ensure_ascii=False)

        with mock.patch.object(engines, "run", side_effect=fake_llm):
            failed = translate.translate_pages(ws, self.cfg, [1, 2, 3], threading.Event(), lambda *a: None, read=False)

        self.assertEqual(failed, {})
        self.assertTrue(seen_keys)
        self.assertTrue(all(not imgs for imgs in seen_images))
        paper = ws.load("paper")
        self.assertEqual(paper["translation"]["done_pages"], [1, 2, 3])
        self.assertEqual(paper["translation"]["en_pages"], [])
        self.assertEqual([r["id"] for r in paper["references"]], ["1", "2", "3"])
        fig = next(b for b in paper["blocks"] if b["type"] == "figure")
        self.assertEqual(fig["caption_zh"], "译：fig1#caption")
        tab = next(b for b in paper["blocks"] if b["type"] == "table")
        self.assertEqual(tab["caption_zh"], "译：tab1#caption")
        self.assertEqual(tab["rows"], [["我们的", "28.4", "41.8"]])
        self.assertIn("tab1#rows", seen_keys)

    def test_legacy_file_parse_service(self):
        legacy = _FakeMinerULegacyServer().start()
        self.addCleanup(legacy.close)
        ws = _make_paper_ws(self.lib_root, "p_leg", 2)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [{"url": legacy.url, "local": True, "key": ""}],
        })
        with mock.patch.object(engines, "run", side_effect=AssertionError("should not call llm")):
            failed = translate.translate_pages(ws, self.cfg, [1, 2], threading.Event(), lambda *a: None, read=True)
        self.assertEqual(failed, {})
        self.assertEqual(legacy.received_ranges, [("0", "1")])
        paper = ws.load("paper")
        self.assertTrue(any("Legacy page 1 prose." in (b.get("en") or "") for b in paper["blocks"]))
        self.assertTrue(any("Legacy page 2 prose." in (b.get("en") or "") for b in paper["blocks"]))

    def test_tier_400_falls_back_to_supported_tier(self):
        srv = _FakeMinerUV1Server(supported_tiers=["flash", "basic", "standard"]).start()
        self.addCleanup(srv.close)
        ws = _make_paper_ws(self.lib_root, "p_tier", 1)
        mineru.save_settings({
            "enabled": True,
            "tier": "advanced",
            "autostart": False,
            "services": [{"url": srv.url, "local": True, "key": ""}],
        })
        with mock.patch.object(engines, "run", side_effect=AssertionError("should not call llm")):
            failed = translate.translate_pages(ws, self.cfg, [1], threading.Event(), lambda *a: None, read=True)
        self.assertEqual(failed, {})
        log_text = (ws.root / "job.log").read_text(encoding="utf-8")
        self.assertIn("advanced", log_text)
        self.assertIn("standard", log_text)

    def test_unreachable_service_falls_back_to_llm_and_switches_service(self):
        # 找一个关闭的本机端口模拟连不上
        closed_srv = _FakeMinerUV1Server().start()
        dead_url = closed_srv.url
        closed_srv.close()

        ws1 = _make_paper_ws(self.lib_root, "p_fb1", 2)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [{"url": dead_url, "local": True, "key": ""}],
        })
        llm_pages = []

        def fallback_llm(cfg_, prompt, cwd, images=None, cancel=None, meter=None):
            m = re.search(r"这次只处理第 ([\d, ]+) 页", prompt)
            grp = [int(x.strip()) for x in m.group(1).split(",")]
            llm_pages.extend(grp)
            return json.dumps({"blocks": [{"id": f"p{p}-1", "type": "para", "page": p, "en": f"E{p}", "zh": f"Z{p}"} for p in grp]})

        with mock.patch.object(engines, "run", side_effect=fallback_llm):
            failed = translate.translate_pages(ws1, self.cfg, [1, 2], threading.Event(), lambda *a: None)
        self.assertEqual(failed, {})
        self.assertEqual(llm_pages, [1, 2])

        # 配置两个服务：第一个连不上，自动切换第二个
        live_srv = _FakeMinerUV1Server().start()
        self.addCleanup(live_srv.close)
        ws2 = _make_paper_ws(self.lib_root, "p_fb2", 1)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [
                {"url": dead_url, "local": True, "key": ""},
                {"url": live_srv.url, "local": True, "key": ""},
            ],
        })
        with mock.patch.object(engines, "run", side_effect=AssertionError("should switch to second service")):
            failed2 = translate.translate_pages(ws2, self.cfg, [1], threading.Event(), lambda *a: None, read=True)
        self.assertEqual(failed2, {})
        self.assertEqual(ws2.load("paper")["translation"]["done_pages"], [1])

    def test_partial_group_failure_falls_back_only_failed_pages(self):
        # 5 页分成 [1,2,3,4] 和 [5] 两组；让第 5 页那组失败，仅第 5 页回退 LLM
        srv = _FakeMinerUV1Server(fail_page_ranges={"5"}).start()
        self.addCleanup(srv.close)
        ws = _make_paper_ws(self.lib_root, "p_part", 5)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [{"url": srv.url, "local": True, "key": ""}],
        })
        llm_pages = []

        def fallback_read_llm(cfg_, prompt, cwd, images=None, cancel=None, meter=None):
            m = re.search(r"这次只处理第 ([\d, ]+) 页", prompt)
            grp = [int(x.strip()) for x in m.group(1).split(",")]
            llm_pages.extend(grp)
            return json.dumps({"blocks": [{"id": f"p{p}-1", "type": "para", "page": p, "en": f"LLM page {p}"} for p in grp]})

        with mock.patch.object(engines, "run", side_effect=fallback_read_llm):
            failed = translate.translate_pages(ws, self.cfg, [1, 2, 3, 4, 5], threading.Event(), lambda *a: None, read=True)
        self.assertEqual(failed, {})
        self.assertEqual(llm_pages, [5])
        paper = ws.load("paper")
        self.assertEqual(paper["translation"]["done_pages"], [1, 2, 3, 4, 5])
        self.assertTrue(any(b.get("page") == 5 and b.get("en") == "LLM page 5" for b in paper["blocks"]))
        self.assertTrue(any(b.get("page") == 4 and "Fourth page" in (b.get("en") or "") for b in paper["blocks"]))

    def test_local_only_paper_skips_non_local_services(self):
        remote_srv = _FakeMinerUV1Server().start()
        self.addCleanup(remote_srv.close)
        ws = _make_paper_ws(self.lib_root, "p_sec", 1, local_flag=True)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [{"url": remote_srv.url, "local": False, "key": ""}],
        })
        self.assertTrue(local_only.paper_local(ws))
        pages, en_pages, _ = mineru.prepare_pages(ws, self.cfg, [1], True, threading.Event(), lambda *a: None, 1, set())
        self.assertEqual(pages, [1])
        self.assertEqual(en_pages, set())
        self.assertEqual(remote_srv.requests, [])
        self.assertIn("仅用本地", (ws.root / "job.log").read_text(encoding="utf-8"))

        # 添加勾选了 local=True 的服务后，仅向它发请求，不发给 local=False 的服务
        local_srv = _FakeMinerUV1Server().start()
        self.addCleanup(local_srv.close)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [
                {"url": remote_srv.url, "local": False, "key": ""},
                {"url": local_srv.url, "local": True, "key": ""},
            ],
        })
        pages2, _, _ = mineru.prepare_pages(ws, self.cfg, [1], True, threading.Event(), lambda *a: None, 1, set())
        self.assertEqual(pages2, [])
        self.assertEqual(remote_srv.requests, [])
        self.assertTrue(local_srv.requests)

    def test_cache_hit_skips_requests_and_invalidates_on_pdf_or_tier_change(self):
        srv = _FakeMinerUV1Server().start()
        self.addCleanup(srv.close)
        ws = _make_paper_ws(self.lib_root, "p_cache", 1, pdf_marker=b"v1")
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [{"url": srv.url, "local": True, "key": ""}],
        })

        # 第一次请求：正常发请求并写入 mineru/pages.json
        pages, _, _ = mineru.prepare_pages(ws, self.cfg, [1], True, threading.Event(), lambda *a: None, 1, set())
        self.assertEqual(pages, [])
        self.assertTrue((ws.root / "mineru" / "pages.json").is_file())
        first_reqs = len(srv.requests)
        self.assertGreater(first_reqs, 0)

        # 第二次同 PDF 同 tier：直接命中缓存，零请求
        pages2, _, _ = mineru.prepare_pages(ws, self.cfg, [1], True, threading.Event(), lambda *a: None, 1, set())
        self.assertEqual(pages2, [])
        self.assertEqual(len(srv.requests), first_reqs)

        # 换 PDF 内容（sha256 变了）：缓存作废，重新请求
        (ws.root / "source.pdf").write_bytes(_mini_pdf_bytes(b"v2-changed"))
        pages3, _, _ = mineru.prepare_pages(ws, self.cfg, [1], True, threading.Event(), lambda *a: None, 1, set())
        self.assertEqual(pages3, [])
        second_reqs = len(srv.requests)
        self.assertGreater(second_reqs, first_reqs)

        # 换 tier：缓存作废，重新请求（但同一 sha256 服务端不再要求重复 PUT upload）
        uploads_before = srv.upload_count
        mineru.save_settings({"tier": "basic"})
        pages4, _, _ = mineru.prepare_pages(ws, self.cfg, [1], True, threading.Event(), lambda *a: None, 1, set())
        self.assertEqual(pages4, [])
        self.assertGreater(len(srv.requests), second_reqs)
        self.assertEqual(srv.upload_count, uploads_before)

    def test_pdfwork_locate_preserves_mineru_figure_box(self):
        ws = _make_paper_ws(self.lib_root, "p_loc", 1)
        (ws.root / "extract" / "page-001.chars.json").write_text("[]", encoding="utf-8")
        ws.update(
            "paper",
            lambda p: p.__setitem__(
                "blocks",
                [
                    {
                        "id": "fig1",
                        "type": "figure",
                        "page": 1,
                        "box": [0.25, 0.38, 0.75, 0.62],
                        "box_source": "mineru",
                        "caption_en": "Figure 1: Architecture.",
                    }
                ],
            ),
        )
        with mock.patch("easyread.pdf.figure_geometry._page_regions", side_effect=AssertionError("should not override mineru box")):
            layout = pdfwork._locate(ws.root)
        self.assertEqual(layout["fig1"], {"page": 1, "box": [0.25, 0.38, 0.75, 0.62], "src": "manual"})

    def test_cancel_during_poll_cancels_v1_task(self):
        srv = _FakeMinerUV1Server().start()
        self.addCleanup(srv.close)
        ws = _make_paper_ws(self.lib_root, "p_can", 1)
        mineru.save_settings({
            "enabled": True,
            "tier": "standard",
            "autostart": False,
            "services": [{"url": srv.url, "local": True, "key": ""}],
        })
        cancel = threading.Event()
        orig_sleep = mineru.time.sleep

        def trigger_cancel(_sec):
            cancel.set()
            orig_sleep(0.001)

        with mock.patch.object(mineru.time, "sleep", side_effect=trigger_cancel):
            with self.assertRaises(engines.Cancelled):
                mineru.prepare_pages(ws, self.cfg, [1], True, cancel, lambda *a: None, 1, set())
        self.assertTrue(srv.canceled_tasks)


class _FakePopen:
    def __init__(self, cmd, env=None, stdout=None, stderr=None, start_new_session=False):
        self.cmd = cmd
        self.env = env
        self.stdout = stdout
        self.stderr = stderr
        self.start_new_session = start_new_session
        self.pid = 42424
        self.returncode = None
        self.terminated = False
        self.killed = False

    def poll(self):
        return self.returncode

    def terminate(self):
        self.terminated = True
        self.returncode = 0

    def kill(self):
        self.killed = True
        self.returncode = -9

    def wait(self, timeout=None):
        return self.returncode


class MinerULocalTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self._reset_local_state()
        self.addCleanup(self._reset_local_state)
        for p in (
            mock.patch.object(config, "CONFIG_PATH", self.tmp / "config.json"),
            mock.patch.object(config, "LOG_PATH", self.tmp / "easyread.log"),
            mock.patch.object(mineru_local, "_POLL_STEP", 0.001),
        ):
            p.start()
            self.addCleanup(p.stop)

    @staticmethod
    def _reset_local_state():
        with mineru_local._lock:
            mineru_local._cancel_timer_locked()
            mineru_local._proc = None
            mineru_local._port = mineru_local.DEFAULT_PORT
            mineru_local._last_used = 0.0
            if mineru_local._log_fh is not None:
                try:
                    mineru_local._log_fh.close()
                except OSError:
                    pass
                mineru_local._log_fh = None

    def test_ensure_launch_args_env_and_single_start(self):
        spawned: list[_FakePopen] = []
        state = {"up": False}

        def fake_popen(cmd, **kw):
            proc = _FakePopen(cmd, **kw)
            spawned.append(proc)
            state["up"] = True
            return proc

        svc = {"url": "http://127.0.0.1:18800", "local": True, "key": ""}
        settings = {"enabled": True, "tier": "standard", "autostart": True, "services": [svc]}

        with mock.patch.object(mineru_local, "find", return_value="/usr/local/bin/mineru-kit"), \
             mock.patch.object(mineru_local, "_reachable", side_effect=lambda u, timeout=2.0: state["up"]), \
             mock.patch.object(mineru_local.subprocess, "Popen", side_effect=fake_popen):
            self.assertTrue(mineru_local.ensure(svc, settings))
            # 已连上后再次 ensure 不会重复启动
            self.assertTrue(mineru_local.ensure(svc, settings))
            st = mineru_local.status(settings)

        self.assertEqual(len(spawned), 1)
        self.assertEqual(
            spawned[0].cmd[-8:],
            ["/usr/local/bin/mineru-kit", "api-server", "--host", "127.0.0.1", "--port", "18800", "--tier", "standard"],
        )
        if os.name == "posix":  # 套一层 sh 看着研墨进程，研墨没了就停掉 MinerU
            self.assertEqual(spawned[0].cmd[:4], ["/bin/sh", "-c", mineru_local._WATCH, "sh"])
            self.assertEqual(spawned[0].env.get("YANMO_PID"), str(os.getpid()))
            self.assertTrue(spawned[0].start_new_session)
        self.assertEqual(spawned[0].env.get("MINERU_TELEMETRY_DISABLED"), "1")
        self.assertTrue((self.tmp / "mineru-server.log").exists())
        self.assertTrue(st["running"])
        self.assertTrue(st["ours"])
        self.assertEqual(st["port"], 18800)

    def test_idle_stop_only_stops_owned_service(self):
        spawned: list[_FakePopen] = []
        state = {"up": False}

        def fake_popen(cmd, **kw):
            proc = _FakePopen(cmd, **kw)
            spawned.append(proc)
            state["up"] = True
            return proc

        svc = {"url": "http://127.0.0.1:18800", "local": True, "key": ""}
        settings = {"enabled": True, "tier": "basic", "autostart": True, "services": [svc]}

        with mock.patch.object(mineru_local, "find", return_value="/opt/bin/mineru-kit"), \
             mock.patch.object(mineru_local, "_reachable", side_effect=lambda u, timeout=2.0: state["up"]), \
             mock.patch.object(mineru_local.subprocess, "Popen", side_effect=fake_popen):
            self.assertTrue(mineru_local.ensure(svc, settings))
            # 超过 IDLE_SECONDS 空闲后自动停掉自己启动的进程
            stopped = mineru_local._check_idle(now=mineru_local._last_used + mineru_local.IDLE_SECONDS + 1)
            self.assertTrue(stopped)
            self.assertTrue(spawned[0].terminated)
            self.assertIsNone(mineru_local._proc)

            # 外部服务在运行（_proc is None 但 _reachable=True）：stop 与 _check_idle 均不干涉
            state["up"] = True
            self.assertFalse(mineru_local._check_idle(now=time.monotonic() + 9999))
            st = mineru_local.stop()
            self.assertTrue(st["running"])
            self.assertFalse(st["ours"])

    @unittest.skipUnless(os.name == "posix", "只在 macOS、Linux 上套 sh")
    def test_watchdog_stops_child_when_yanmo_process_is_gone(self):
        # 用一个很快退出的进程冒充研墨后端：它一退出，sh 就该停掉被看着的子进程（这里用 sleep 冒充 MinerU）
        fake_backend = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(0.3)"])
        env = {**os.environ, "YANMO_PID": str(fake_backend.pid)}
        watch = subprocess.Popen(["/bin/sh", "-c", mineru_local._WATCH, "sh", "/bin/sleep", "60"], env=env, start_new_session=True)
        self.addCleanup(lambda: watch.poll() is None and os.killpg(watch.pid, 9))
        fake_backend.wait(timeout=5)
        watch.wait(timeout=8)  # 每 2 秒查一次，几秒内就该结束
        self.assertIsNotNone(watch.returncode)

    @unittest.skipUnless(os.name == "posix", "只在 macOS、Linux 上按进程组停")
    def test_stop_waits_for_whole_group(self):
        # 冒充 MinerU 的子进程收到 SIGTERM 后还要 1 秒才退；停止返回时整组都该退干净了
        child = "import signal, sys, time; signal.signal(signal.SIGTERM, lambda *a: (time.sleep(1), sys.exit(0))); print('up', flush=True); time.sleep(60)"
        env = {**os.environ, "YANMO_PID": str(os.getpid())}
        proc = subprocess.Popen(["/bin/sh", "-c", mineru_local._WATCH, "sh", sys.executable, "-c", child],
                                env=env, stdout=subprocess.PIPE, start_new_session=True)
        self.addCleanup(lambda: mineru_local._group_gone(proc, 0) or os.killpg(proc.pid, 9))
        self.addCleanup(proc.stdout.close)
        self.assertEqual(proc.stdout.readline().strip(), b"up")  # 等子进程装好信号处理
        with mineru_local._lock:
            mineru_local._proc = proc
            self.assertTrue(mineru_local._stop_owned_locked())
        with self.assertRaises(ProcessLookupError):
            os.killpg(proc.pid, 0)

    def test_start_without_install_raises_value_error(self):
        with mock.patch.object(mineru_local, "find", return_value=None), \
             mock.patch.object(mineru_local, "_reachable", return_value=False):
            with self.assertRaises(ValueError):
                mineru_local.start()


if __name__ == "__main__":
    unittest.main()
