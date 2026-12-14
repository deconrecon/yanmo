"""研墨：网页文章的图中文字（MinerU 识别、插在图后、跨图接段、只翻译新段落）。
python -m unittest tests.yanmo.test_image_text"""
import json
import queue
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

from easyread.engines import engines
from easyread.library.store import Workspace, write_json_atomic
from easyread.yanmo import image_text, mineru

SETTINGS = {"enabled": True, "tier": "standard", "autostart": False,
            "services": [{"url": "https://mineru.example.com:8888", "local": False, "key": ""}]}


def para(text, level=0):
    return {"type": "text", "text": text, "text_level": level, "page_idx": 0}


class SameOriginTest(unittest.TestCase):
    def test_same_host_takes_service_scheme_and_port(self):
        got = mineru.same_origin("https://mineru.example.com:8888", "http://mineru.example.com:8888/v1/tasks/j/uploads/f")
        self.assertEqual(got, "https://mineru.example.com:8888/v1/tasks/j/uploads/f")

    def test_relative_and_other_hosts(self):
        self.assertEqual(mineru.same_origin("https://a.example.com", "/v1/files/x"), "https://a.example.com/v1/files/x")
        self.assertEqual(mineru.same_origin("https://a.example.com", "https://cdn.example.net/x"), "https://cdn.example.net/x")


class ParseFilesV1Test(unittest.TestCase):
    """多张图一个任务：上传、结果链接按服务地址的协议改写；逐张回调成功或失败。"""

    def test_uploads_to_service_origin_and_reports_each_file(self):
        base = "https://svc.example.com:8888"
        calls, polls = [], iter([
            {"status": "running", "files": [{"file_id": "a", "status": "completed", "result_url": "http://svc.example.com:8888/v1/files/ra"},
                                            {"file_id": "b", "status": "running"}]},
            {"status": "partial", "files": [{"file_id": "a", "status": "completed", "result_url": "http://svc.example.com:8888/v1/files/ra"},
                                            {"file_id": "b", "status": "failed", "error": {"code": "bad", "message": "no text"}}]},
        ])

        def http(url, method="GET", data=None, headers=None, timeout=0, retries=None):
            calls.append((method, url))
            if method == "POST":
                body = json.loads(data)
                self.assertNotIn("page_range", body)
                return 200, json.dumps({"task_id": "j1", "files": [
                    {"file_id": "a", "upload": {"url": "http://svc.example.com:8888/v1/tasks/j1/uploads/a"}},
                    {"file_id": "b", "upload": {"url": "/v1/tasks/j1/uploads/b"}}]}).encode()
            if method == "PUT":
                return 200, b"{}"
            if url.endswith("/v1/tasks/j1"):
                return 200, json.dumps(next(polls)).encode()
            return 200, json.dumps({"content_list": [para("Hello")]}).encode()

        got = []
        with mock.patch.object(mineru, "_http_request", side_effect=http), mock.patch.object(mineru, "_POLL_INTERVAL", 0):
            mineru.parse_files_v1(base, {}, [("a.jpg", b"1", "s1"), ("b.jpg", b"2", "s2")], "standard", None,
                                  lambda i, items, err: got.append((i, items, err)))
        puts = [u for m, u in calls if m == "PUT"]
        self.assertEqual(puts, [base + "/v1/tasks/j1/uploads/a", base + "/v1/tasks/j1/uploads/b"])
        self.assertIn(("GET", base + "/v1/files/ra"), calls)
        self.assertEqual(got[0][:2], (0, [para("Hello")]))
        self.assertEqual((got[1][0], got[1][1]), (1, None))
        self.assertIn("no text", got[1][2])


class BlocksFromItemsTest(unittest.TestCase):
    def test_headings_paragraphs_captions(self):
        items = [para("How to Think", 1), para("01 Look below", 2), para("Most <b>problems</b> come back."),
                 {"type": "image", "image_caption": [{"content": "RULE"}, {"content": "Wait before judging."}]},
                 {"type": "list", "list_items": ["First step", "Second step"]},
                 {"type": "page_number", "text": "3"}, para("   ")]
        out = image_text.blocks_from_items(items)
        self.assertEqual([(b["kind"], b.get("level")) for b in out],
                         [("heading", 2), ("heading", 3), ("para", None), ("para", None), ("para", None),
                          ("para", None), ("para", None)])
        self.assertEqual(out[2]["text"], "Most problems come back.")
        self.assertTrue(out[2]["body"])
        self.assertEqual([b["text"] for b in out[3:5]], ["RULE", "Wait before judging."])
        self.assertFalse(out[3]["body"])

    def test_table_rows_become_lines(self):
        html = "<table><tr><td>Event</td><td>Pattern</td></tr><tr><td>once</td><td>monthly</td></tr></table>"
        out = image_text.blocks_from_items([{"type": "table", "table_body": html, "table_caption": ["Levels"]}])
        texts = [b["text"] for b in out]
        self.assertEqual(texts[0], "Levels")
        self.assertIn("Event | Pattern", texts)
        self.assertIn("once | monthly", texts)


class JoinAcrossTest(unittest.TestCase):
    def seq(self, a_last, b_first):
        return [("f1", [{"kind": "para", "text": "Intro.", "body": True}, {"kind": "para", "text": a_last, "body": True}]),
                ("f2", [{"kind": "para", "text": b_first, "body": True}, {"kind": "para", "text": "More.", "body": True}])]

    def test_joins_sentence_split_by_image(self):
        seq = image_text.join_across(self.seq("The same effort", "spent on the structure helps."), {("f1", "f2")})
        self.assertEqual(seq[0][1][-1]["text"], "The same effort spent on the structure helps.")
        self.assertEqual([b["text"] for b in seq[1][1]], ["More."])

    def test_keeps_finished_paragraphs_and_non_adjacent_images(self):
        done = image_text.join_across(self.seq("It is done.", "Next idea."), {("f1", "f2")})
        self.assertEqual(len(done[1][1]), 2)
        apart = image_text.join_across(self.seq("The same effort", "spent here."), set())
        self.assertEqual(len(apart[1][1]), 2)

    def test_hyphen_and_cjk(self):
        seq = image_text.join_across(self.seq("an ac-", "count holds it."), {("f1", "f2")})
        self.assertEqual(seq[0][1][-1]["text"], "an account holds it.")
        seq = image_text.join_across(self.seq("系统思考就是找到", "那个原因。"), {("f1", "f2")})
        self.assertEqual(seq[0][1][-1]["text"], "系统思考就是找到那个原因。")

    def test_captions_never_join(self):
        seq = [("f1", [{"kind": "para", "text": "Six steps: skipped", "body": False}]),
               ("f2", [{"kind": "para", "text": "then later", "body": True}])]
        image_text.join_across(seq, {("f1", "f2")})
        self.assertEqual(len(seq[1][1]), 1)


class PatchSnapshotTest(unittest.TestCase):
    made = {"web-0002": [{"id": "web-0002-t01", "type": "heading", "level": 2, "en": "Title",
                          "web_runs": [{"id": "web-0002-t01-r1", "en": "Title"}]},
                         {"id": "web-0002-t02", "type": "para", "en": "A < B",
                          "web_runs": [{"id": "web-0002-t02-r1", "en": "A < B"}]}]}

    def test_inserts_after_figure_and_replaces_on_rerun(self):
        html = '<article><figure><img data-easyread-block="web-0002" src="x.jpg"/></figure><p>after</p></article>'
        once = image_text.patch_snapshot(html, self.made)
        self.assertIn('</figure><div class="yx-imgtext" data-yanmo-imgtext="web-0002"><h2>'
                      '<span data-easyread-run="web-0002-t01-r1" style="display:contents">Title</span></h2>', once)
        self.assertIn("A &lt; B", once)
        twice = image_text.patch_snapshot(once, self.made)
        self.assertEqual(twice.count("data-yanmo-imgtext"), 1)

    def test_climbs_wrappers_that_only_hold_the_image(self):
        html = '<div class="post"><p>Hi</p><div><a href="#"><img data-easyread-block="web-0002"/></a></div><p>end</p></div>'
        out = image_text.patch_snapshot(html, self.made)
        self.assertIn('</a></div><div class="yx-imgtext"', out)


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        patcher = mock.patch.object(mineru, "load_settings", return_value=json.loads(json.dumps(SETTINGS)))
        patcher.start()
        self.addCleanup(patcher.stop)

    def make(self, body_text="", sizes=((800, 1000), (800, 1000), (64, 64)), comments=True) -> Workspace:
        root = Path(self.tmp.name) / f"p{len(list(Path(self.tmp.name).iterdir()))}"
        (root / "figures").mkdir(parents=True)
        blocks = [{"id": "web-0001", "type": "para", "en": "Title", "web_runs": [{"id": "web-0001-r1", "en": "Title", "zh": "标题"}],
                   "page": 1, "zh": "标题"}]
        html = '<article><p><span data-easyread-run="web-0001-r1">Title</span></p>'
        if body_text:
            blocks.append({"id": "web-0005", "type": "para", "en": body_text, "web_runs": [{"id": "web-0005-r1", "en": body_text}], "page": 1})
        for k, (w, h) in enumerate(sizes, 2):
            fid = f"web-{k:04d}"
            Image.new("RGB", (w, h), (10 * k, 255 - 10 * k, 128)).save(root / "figures" / f"{fid}.jpg")  # 每张不同，缓存按内容区分
            blocks.append({"id": fid, "type": "figure", "src": f"figures/{fid}.jpg", "caption_en": "", "page": 1})
            html += f'<figure><img data-easyread-block="{fid}" src="data:,"/></figure>'
        meta = {"source_type": "web", "title_en": "Title", "url": "https://x.com/ada/status/1", "pages": [{"n": 1}]}
        if comments:
            blocks += [{"id": "web-0010", "type": "heading", "level": 2, "en": "评论", "web_runs": [{"id": "web-0010-r1", "en": "评论"}], "page": 1},
                       {"id": "web-0011", "type": "figure", "src": "figures/web-0002.jpg", "page": 1}]
            meta["comments_from"] = "web-0010"
            html += '<section class="yx-comments"><h2><span data-easyread-run="web-0010-r1">评论</span></h2></section>'
        write_json_atomic(root / "paper.json", {"schema": 2, "meta": meta, "blocks": blocks})
        (root / "source.html").write_text(html + "</article>", encoding="utf-8")
        return Workspace(root)

    def paper(self, ws):
        return json.loads((ws.root / "paper.json").read_text(encoding="utf-8"))


class StatusTest(Fixture):
    def test_counts_body_images_and_hints_when_text_is_in_images(self):
        st = image_text.status(self.make())
        self.assertEqual((st["web"], st["images"], st["pending"], st["hint"], st["ready"]), (True, 2, 2, True, True))

    def test_no_hint_for_text_articles_or_pdfs(self):
        self.assertFalse(image_text.status(self.make(body_text="word " * 120))["hint"])
        ws = self.make()
        write_json_atomic(ws.root / "paper.json", {"schema": 2, "meta": {"source_type": "pdf"}, "blocks": []})
        self.assertEqual(image_text.status(ws)["web"], False)

    def test_one_short_image_is_not_an_image_article(self):
        self.assertFalse(image_text.status(self.make(sizes=((1200, 800),)))["hint"])
        self.assertTrue(image_text.status(self.make(sizes=((800, 2400),)))["hint"])


class FakeJobs:
    def __init__(self):
        self.lock = threading.Lock()
        self.bulk = queue.Queue()
        self.messages = []

    def _write(self, ws, **fields):
        ws.update("job", lambda j: j.update(fields))
        self.messages.append(fields.get("message"))


def fake_parse(pages):
    """按文件名给出 MinerU 条目；记录被调用的次数。"""
    calls = []

    def parse(base, auth, files, tier, cancel, on_file, timeout=0):
        calls.append([name for name, _, _ in files])
        for i, (name, _, _) in enumerate(files):
            on_file(i, pages.get(name), "" if name in pages else "bad image")
    return parse, calls


class RunTest(Fixture):
    pages = {"web-0002.jpg": [para("Systems", 1), para("Problems come back. The same effort")],
             "web-0003.jpg": [para("spent on the structure helps."), para("Done.")]}

    def run_job(self, ws, jobs, translate=False, parse=None):
        parse = parse or fake_parse(self.pages)[0]
        image_text.start(ws, jobs, {"translate": translate})
        with mock.patch.object(mineru, "_detect_flavor", return_value="v1"), \
                mock.patch.object(mineru, "parse_files_v1", side_effect=parse):
            image_text.run(jobs, ws, ws.load("job"), threading.Event())

    def test_start_rejects_pdfs_and_busy_jobs(self):
        ws = self.make()
        jobs = FakeJobs()
        image_text.start(ws, jobs, {})
        self.assertEqual(ws.load("job")["type"], image_text.JOB_TYPE)
        self.assertEqual(ws.load("job")["figure_ids"], ["web-0002", "web-0003"])
        with self.assertRaises(ValueError):
            image_text.start(ws, jobs, {})
        write_json_atomic(ws.root / "paper.json", {"schema": 2, "meta": {"source_type": "pdf"}, "blocks": []})
        with self.assertRaises(ValueError):
            image_text.start(ws, FakeJobs(), {})

    def test_start_needs_mineru(self):
        with mock.patch.object(mineru, "load_settings", return_value={**SETTINGS, "enabled": False}):
            with self.assertRaises(ValueError):
                image_text.start(self.make(), FakeJobs(), {})

    def test_inserts_text_after_images_and_marks_done(self):
        ws, jobs = self.make(), FakeJobs()
        self.run_job(ws, jobs)
        blocks = self.paper(ws)["blocks"]
        ids = [b["id"] for b in blocks]
        self.assertEqual(ids[:6], ["web-0001", "web-0002", "web-0002-t01", "web-0002-t02", "web-0003", "web-0003-t01"])
        self.assertEqual(blocks[3]["en"], "Problems come back. The same effort spent on the structure helps.")
        self.assertEqual(blocks[2]["type"], "heading")
        self.assertEqual(blocks[3]["web_runs"], [{"id": "web-0002-t02-r1", "en": blocks[3]["en"]}])
        self.assertEqual(blocks[5]["en"], "Done.")
        self.assertEqual(self.paper(ws)["meta"]["yanmo_image_text"]["done"], ["web-0002", "web-0003"])
        html = (ws.root / "source.html").read_text(encoding="utf-8")
        self.assertEqual(html.count('class="yx-imgtext"'), 2)
        self.assertIn('data-easyread-run="web-0003-t01-r1"', html)
        self.assertEqual(ws.load("job")["state"], "done")
        st = image_text.status(ws)
        self.assertEqual((st["pending"], st["hint"]), (0, False))

    def test_rerun_uses_cache_and_replaces_old_text(self):
        ws, jobs = self.make(), FakeJobs()
        parse, calls = fake_parse(self.pages)
        self.run_job(ws, jobs, parse=parse)
        image_text.start(ws, jobs, {"force": True, "translate": False})
        with mock.patch.object(mineru, "_detect_flavor", return_value="v1"), \
                mock.patch.object(mineru, "parse_files_v1", side_effect=parse):
            image_text.run(jobs, ws, ws.load("job"), threading.Event())
        self.assertEqual(len(calls), 1)
        ids = [b["id"] for b in self.paper(ws)["blocks"]]
        self.assertEqual(ids.count("web-0002-t01"), 1)
        self.assertEqual((ws.root / "source.html").read_text(encoding="utf-8").count('class="yx-imgtext"'), 2)

    def test_failed_image_is_reported_and_others_kept(self):
        ws, jobs = self.make(), FakeJobs()
        self.run_job(ws, jobs, parse=fake_parse({"web-0002.jpg": self.pages["web-0002.jpg"]})[0])
        job = ws.load("job")
        self.assertEqual(job["state"], "partial")
        self.assertIn("web-0003", job["failed"])
        self.assertEqual(self.paper(ws)["meta"]["yanmo_image_text"]["done"], ["web-0002"])

    def test_all_failed_is_an_error(self):
        ws, jobs = self.make(), FakeJobs()
        with self.assertRaises(ValueError):
            self.run_job(ws, jobs, parse=fake_parse({})[0])

    def test_translates_only_missing_runs_in_batches(self):
        ws, jobs = self.make(), FakeJobs()
        seen = []

        def fake_run(cfg, prompt, cwd, images=None, cancel=None, meter=None):
            payload = json.loads(prompt[prompt.index("{"):])
            seen.append(sorted(payload))
            return json.dumps({k: "译" + v for k, v in payload.items()}, ensure_ascii=False)
        with mock.patch("easyread.server.jobs.engine_for", return_value={"engine": "fake", "target": "zh"}), \
                mock.patch("easyread.yanmo.local_only.for_paper", side_effect=lambda cfg, ws: (cfg, None)), \
                mock.patch("easyread.yanmo.local_only.check"), \
                mock.patch("easyread.yanmo.source_lang.skip_if_same", return_value=(False, "en", "")), \
                mock.patch.object(engines, "for_translation", side_effect=lambda cfg: cfg), \
                mock.patch.object(engines, "run", side_effect=fake_run), \
                mock.patch.object(image_text, "BATCH_RUNS", 2):
            self.run_job(ws, jobs, translate=True)
        flat = [k for batch in seen for k in batch]
        self.assertNotIn("web-0001-r1", flat)  # 已有译文的不重译
        self.assertEqual(len(seen), 2)
        blocks = {b["id"]: b for b in self.paper(ws)["blocks"]}
        self.assertEqual(blocks["web-0003-t01"]["zh"], "译Done.")
        self.assertEqual(self.paper(ws)["translation"]["done_pages"], [1])
        self.assertEqual(ws.load("job")["state"], "done")


if __name__ == "__main__":
    unittest.main()
