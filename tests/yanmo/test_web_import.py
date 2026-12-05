"""研墨：X 帖子（FxTwitter）、粘贴导入、登录后导入、科研看板认网页文章（阶段 5b–5e）。
python -m unittest tests.yanmo.test_web_import"""
import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

from bs4 import BeautifulSoup

from easyread.app import config
from easyread.library.library import Library
from easyread.weblog import snapshot
from easyread.yanmo import candidates, paths, web_import, web_sources, web_x

PARA = ("Large language models spend most of their serving time waiting on memory bandwidth, so batching "
        "requests together is the cheapest way to raise throughput without buying more accelerators. ")


def status(sid="100", text="First post of the thread\n\nwith a second paragraph https://example.com/a.", **kw):
    return {"id": sid, "url": f"https://x.com/ada/status/{sid}", "text": text, "lang": "en",
            "author": {"name": "Ada Example", "screen_name": "ada"}, "created_timestamp": 1674591258,
            "media": {}, **kw}


THREAD = {"code": 200, "status": status(media={"all": [{"type": "photo", "url": "https://pbs.example/1.jpg", "altText": "chart"}]},
                                       quote={"text": "A quoted post", "author": {"name": "Bo", "screen_name": "bo"}}),
          "thread": [status(media={"all": [{"type": "photo", "url": "https://pbs.example/1.jpg", "altText": "chart"}]}),
                     status("101", "2/ the second post " + PARA, media={"all": [{"type": "video", "url": "https://video.example/v.mp4",
                                                                                 "thumbnail_url": "https://pbs.example/t.jpg"}]})]}

ARTICLE = {"code": 200, "status": status(text="https://t.co/xyz", article={
    "title": "Serving at scale",
    "cover_media": {"media_info": {"original_img_url": "https://pbs.example/cover.jpg"}},
    "content": {"blocks": [
        {"type": "unstyled", "text": "Intro 🚀 with bold and a link. " + PARA,
         "inlineStyleRanges": [{"offset": 14, "length": 4, "style": "Bold"}],
         "data": {"urls": [{"text": "https://example.com/l", "fromIndex": 25, "toIndex": 29}]}, "entityRanges": []},
        {"type": "header-one", "text": "Batching", "inlineStyleRanges": [], "entityRanges": [], "data": {}},
        {"type": "unordered-list-item", "text": "one", "inlineStyleRanges": [], "entityRanges": [], "data": {}},
        {"type": "unordered-list-item", "text": "two", "inlineStyleRanges": [], "entityRanges": [], "data": {}},
        {"type": "atomic", "text": " ", "entityRanges": [{"key": 0, "offset": 0, "length": 1}], "inlineStyleRanges": [], "data": {}},
        {"type": "atomic", "text": " ", "entityRanges": [{"key": 1, "offset": 0, "length": 1}], "inlineStyleRanges": [], "data": {}},
        {"type": "blockquote", "text": "Measure first.", "inlineStyleRanges": [], "entityRanges": [], "data": {}},
        {"type": "unstyled", "text": PARA, "inlineStyleRanges": [], "entityRanges": [], "data": {}}],
        "entityMap": [{"key": "0", "value": {"type": "MEDIA", "data": {"mediaItems": [{"mediaId": "9"}]}}},
                      {"key": "1", "value": {"type": "MARKDOWN", "data": {"markdown": "```python\nbatch = []\n```"}}}]},
    "media_entities": [{"media_id": "9", "media_info": {"original_img_url": "https://pbs.example/fig.jpg"}}]})}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        cfg = patch.object(config, "CONFIG_PATH", Path(self.tmp.name) / "config.json")
        cfg.start()
        self.addCleanup(cfg.stop)
        assets = patch.object(snapshot.Assets, "get", return_value=None)
        assets.start()
        self.addCleanup(assets.stop)
        self.lib = Library(Path(self.tmp.name) / "library")


class XTest(Base):
    def test_off_by_default_and_saved_locally(self):
        self.assertEqual(web_x.settings(), {"fxtwitter": False, "x_replies": False})
        with self.assertRaisesRegex(ValueError, "FxTwitter") as cm:
            web_x.special("https://x.com/ada/status/100")
        self.assertIsInstance(cm.exception, web_sources.WebBlocked)
        self.assertEqual(cm.exception.code, "web_login")
        self.assertEqual(web_x.save({"fxtwitter": True}), {"fxtwitter": True, "x_replies": False})
        self.assertTrue(json.loads((Path(self.tmp.name) / "yanmo-web.json").read_text())["fxtwitter"])
        self.assertEqual(web_x.save({"x_replies": True}), {"fxtwitter": True, "x_replies": True}, "one key at a time")
        self.assertEqual(web_x.save({"fxtwitter": "yes"}), {"fxtwitter": False, "x_replies": True}, "only a real true turns it on")

    def test_links(self):
        self.assertIsNone(web_x.special("https://example.com/ada/status/100"))
        for url in ("https://x.com/ada/status/100", "https://twitter.com/ada/status/100/photo/1", "https://mobile.twitter.com/i/web/status/100",
                    "https://www.x.com/ada/statuses/100?s=20"):
            self.assertEqual(web_x.status_id(url), "100", url)
        with self.assertRaisesRegex(ValueError, "/status/"):
            web_x.special("https://x.com/ada")

    def test_thread_becomes_one_article(self):
        soup, url, extra = web_x.build(THREAD, "100")
        self.assertEqual(url, "https://x.com/ada/status/100")
        self.assertEqual(extra["authors"], "Ada Example (@ada)")
        self.assertEqual((extra["venue"], extra["web_via"], extra["title_en"]), ("X", "fxtwitter", "First post of the thread"))
        html, meta, blocks = web_sources.freeze(soup, url, extra)
        self.assertEqual((meta["venue"], meta["authors"]), ("X", "Ada Example (@ada)"))
        self.assertRegex(meta["date"], r"^2023-01-2[45]$")
        text = [b["en"] for b in blocks if b["type"] != "figure"]
        self.assertEqual(text[0], "First post of the thread")
        self.assertTrue(any(t.startswith("2/ the second post") for t in text))
        self.assertIn("A quoted post", text)
        self.assertFalse(any("Ada Example" in t for t in text), "byline is not a paragraph")
        self.assertEqual([b["caption_en"] for b in blocks if b["type"] == "figure"], ["chart"])
        page = BeautifulSoup(html, "html.parser")
        self.assertEqual(page.find("video")["src"], "https://video.example/v.mp4")
        self.assertEqual(page.find("a", href="https://example.com/a")["target"], "_blank")

    def test_x_article(self):
        soup, url, extra = web_x.build(ARTICLE, "100")
        self.assertEqual(extra["title_en"], "Serving at scale")
        art = soup.find("article")
        self.assertEqual(art.find("h1").get_text(), "Serving at scale")
        first = art.find_all("p")[1]  # [0] 是署名
        # 🚀 在 UTF-16 里占两个位置：偏移要换算，粗体正好落在 “bold”
        self.assertEqual(first.find("b").get_text(), "bold")
        self.assertEqual(first.find("a")["href"], "https://example.com/l")
        self.assertEqual(first.find("a").get_text(), "link")
        self.assertEqual([li.get_text() for li in art.find("ul").find_all("li")], ["one", "two"])
        self.assertEqual(art.find("h2").get_text(), "Batching")
        self.assertEqual([i["src"] for i in art.find_all("img")], ["https://pbs.example/cover.jpg", "https://pbs.example/fig.jpg"])
        self.assertEqual(art.find("pre").get_text(), "batch = []")
        self.assertEqual(art.find("blockquote").get_text(), "Measure first.")

    def test_community_note_is_kept(self):
        data = {"code": 200, "status": status(text=PARA, community_note={"text": "Context: the chart is from 2021.", "facets": []}), "thread": []}
        soup, url, extra = web_x.build(data, "100")
        _, _, blocks = web_sources.freeze(soup, url, extra)
        text = [b["en"] for b in blocks if b["type"] != "figure"]
        self.assertIn("社区注释", text)
        self.assertIn("Context: the chart is from 2021.", text)

    def test_comments(self):
        def reply(sid, who, text, to="100", likes=0, **kw):
            return status(sid, text, author={"name": who.title(), "screen_name": who}, likes=likes,
                          replying_to={"screen_name": "ada", "status": to}, **kw)
        replies = [
            status("101", "2/ the second post"),  # 整串里已经有的，不重复
            reply("200", "bo", "@ada Which batch size did you use?", likes=5),
            status("201", "@bo 32, see the appendix.", replying_to={"screen_name": "bo", "status": "200"}, likes=9),
            reply("202", "cy", "@ada Great thread", likes=50),
            reply("203", "dee", "@ada @bo I agree", to="201", likes=99),  # 楼中楼不收
            reply("204", "eve", "@ada", likes=80),  # 只有 @、没图：空的
            reply("205", "fay", "@ada look", likes=70, media={"all": [{"type": "photo", "url": "https://pbs.example/r.jpg"}]}),
            reply("206", "gus", "@ada on the second post", to="101", likes=1),
        ]
        soup, url, extra = web_x.build(THREAD, "100", replies)
        _, _, blocks = web_sources.freeze(soup, url, extra)
        text = [b["en"] for b in blocks if b["type"] != "figure"]
        i = text.index("评论")
        tail = text[i:]
        self.assertEqual(tail[1], "作者的回复")
        # 被回复的那条在前，作者的回复在后；开头的 @账号 去掉；署名单独一段（研墨排版里也看得到）
        self.assertEqual(tail[2:6], ["Bo (@bo) · ♥ 5 · 2023-01-25", "Which batch size did you use?",
                                     "Ada Example (@ada) · ♥ 9 · 2023-01-25", "32, see the appendix."])
        self.assertEqual(tail[6], "点赞最多的评论")
        others = [t for t in tail[7:] if "(@" in t]
        self.assertEqual([t.split(" ·")[0] for t in others], ["Fay (@fay)", "Cy (@cy)", "Gus (@gus)"], "by likes, nested and empty left out")
        self.assertEqual(sum(t.startswith("2/ the second post") for t in text), 1)
        self.assertNotIn("Which batch size did you use?", tail[7:], "a comment shown with its answer is not repeated")
        self.assertIn("https://pbs.example/r.jpg", str(soup))
        note = soup.select_one(".yx-comments > p.yx-cby")
        self.assertEqual(note["translate"], "no")
        self.assertIn("作者的回复 1 条", note.get_text())

        with patch.object(web_x, "TOP_REPLIES", 1):
            soup, _, _ = web_x.build(THREAD, "100", replies)
        self.assertEqual(len(soup.select(".yx-comments > .yx-c")), 1)
        soup, _, _ = web_x.build(THREAD, "100", "连不上")
        self.assertIn("这次没取到评论：连不上", soup.select_one(".yx-comments").get_text())
        self.assertIsNone(web_x.build(THREAD, "100")[0].select_one(".yx-comments"), "switch off: no comments section")

    def test_fetch_uses_fxtwitter_only_when_on(self):
        web_x.save({"fxtwitter": True})

        class Resp(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        with patch.object(web_x.http, "urlopen", return_value=Resp(json.dumps(THREAD).encode())) as op, \
                patch.object(snapshot, "_read_page") as read:
            html, meta, blocks = snapshot.fetch("https://x.com/ada/status/100?s=20")
        read.assert_not_called()
        self.assertEqual(op.call_args[0][0].full_url, "https://api.fxtwitter.com/2/thread/100")
        self.assertEqual(op.call_count, 1, "comments switch off: one request")
        self.assertEqual(meta["web_via"], "fxtwitter")
        web_x.save({"x_replies": True})
        conv = dict(THREAD, replies=[status("300", "@ada thanks", author={"name": "Bo", "screen_name": "bo"},
                                            replying_to={"screen_name": "ada", "status": "100"})])
        with patch.object(web_x.http, "urlopen", side_effect=[Resp(json.dumps(THREAD).encode()), Resp(json.dumps(conv).encode())]) as op:
            html, meta, blocks = snapshot.fetch("https://x.com/ada/status/100")
        self.assertEqual([c[0][0].full_url for c in op.call_args_list],
                         ["https://api.fxtwitter.com/2/thread/100", "https://api.fxtwitter.com/2/conversation/100?ranking_mode=likes"])
        self.assertIn("thanks", [b.get("en") for b in blocks])
        with patch.object(web_x.http, "urlopen", side_effect=[Resp(json.dumps(THREAD).encode()), OSError("offline")]):
            html, meta, blocks = snapshot.fetch("https://x.com/ada/status/100")
        self.assertIn("这次没取到评论", html, "the post itself still imports")
        web_x.save({"x_replies": False})
        err = urllib.error.HTTPError("u", 404, "nf", {}, io.BytesIO(b'{"code": 404}'))
        self.addCleanup(err.close)
        with patch.object(web_x.http, "urlopen", side_effect=err):
            with self.assertRaisesRegex(ValueError, "删除"):
                snapshot.fetch("https://x.com/ada/status/100")
        err401 = urllib.error.HTTPError("u", 401, "unauth", {}, io.BytesIO(b'{"code": 401}'))
        self.addCleanup(err401.close)
        with patch.object(web_x.http, "urlopen", side_effect=err401):
            with self.assertRaises(web_sources.WebBlocked) as cm:
                snapshot.fetch("https://x.com/ada/status/100")
            self.assertEqual(cm.exception.code, "web_login")
        with patch.object(web_x.http, "urlopen", side_effect=OSError("offline")):
            with self.assertRaisesRegex(ValueError, "offline"):
                snapshot.fetch("https://x.com/ada/status/100")


class PasteTest(Base):
    def test_rich_html_with_link(self):
        rich = ('<meta charset="utf-8"><!--StartFragment--><h2>Serving notes</h2><p>' + PARA + '</p><p>' + PARA +
                '<img src="https://example.com/a.png" alt="chart" onerror="evil()"></p><script>evil()</script><!--EndFragment-->')
        ws, fresh = web_import.paste(self.lib, {"html": rich, "text": "Serving notes\n" + PARA, "url": "https://example.com/post#top"})
        self.assertTrue(fresh)
        paper = ws.load("paper")
        meta = paper["meta"]
        self.assertEqual((meta["title_en"], meta["url"], meta["web_via"], meta["source_type"]),
                         ("Serving notes", "https://example.com/post", "paste", "web"))
        source = (ws.root / "source.html").read_text()
        self.assertNotIn("evil", source)
        self.assertEqual(sum(1 for b in paper["blocks"] if b["type"] == "figure"), 1)
        # 同一个链接：粘贴、从链接导入都认成同一篇
        again, fresh = web_import.paste(self.lib, {"text": "other", "url": "https://example.com/post"})
        self.assertEqual((again.id, fresh), (ws.id, False))
        with patch.object(snapshot, "fetch") as fetch:
            same, fresh = self.lib.import_reference("https://example.com/post", "web")
        fetch.assert_not_called()
        self.assertEqual((same.id, fresh), (ws.id, False))

    def test_markdown_without_link(self):
        md = "# Notes on batching\n\n" + PARA + "\n\n- first point\n- second point\n\n```\nx = 1\n```\n"
        ws, fresh = web_import.paste(self.lib, {"text": md, "title": "My title"})
        meta = ws.load("paper")["meta"]
        self.assertEqual((meta["title_en"], meta["url"], meta["source"], meta["venue"]), ("My title", "", "", ""))
        blocks = ws.load("paper")["blocks"]
        self.assertEqual(blocks[0]["en"], "Notes on batching")
        self.assertTrue(any(b["en"].startswith("```") for b in blocks))
        self.assertEqual(web_import.paste(self.lib, {"text": md, "title": "My title"})[0].id, ws.id, "same text, same article")

    def test_bad_input(self):
        with self.assertRaisesRegex(ValueError, "没有粘贴"):
            web_import.paste(self.lib, {"text": "   "})
        with self.assertRaisesRegex(ValueError, "http"):
            web_import.paste(self.lib, {"text": PARA, "url": "javascript:alert(1)"})
        with self.assertRaises(ValueError):
            web_import.paste(self.lib, {"text": 3})

    def test_markdown_inline(self):
        out = web_import.markdown_html("**b** *i* [t](https://e.com/a_b_c) `x_y_z` https://e.com/u_v_w. <script>")
        self.assertIn('<a href="https://e.com/a_b_c">t</a>', out)
        self.assertIn("<code>x_y_z</code>", out)
        self.assertIn('<a href="https://e.com/u_v_w">https://e.com/u_v_w</a>.', out)
        self.assertIn("&lt;script&gt;", out)
        self.assertIn("<b>b</b> <i>i</i>", out)


class PageTest(Base):
    def test_signed_in_page_goes_through_the_same_rules(self):
        page = f"<html><head><title>T</title></head><body><nav>Menu</nav><main><h1>Signed in</h1><p>{PARA * 3}</p></main></body></html>"
        ws, fresh = web_import.page(self.lib, {"url": "https://example.com/members/post", "html": page})
        self.assertTrue(fresh)
        meta = ws.load("paper")["meta"]
        self.assertEqual((meta["web_via"], meta["url"]), ("login", "https://example.com/members/post"))
        self.assertEqual(web_import.page(self.lib, {"url": "https://example.com/members/post", "html": page})[0].id, ws.id)
        with self.assertRaisesRegex(ValueError, "地址"):
            web_import.page(self.lib, {"html": page})


class BoardTest(Base):
    def test_lead_replaces_the_missing_abstract(self):
        ws, _ = web_import.paste(self.lib, {"text": "# Title\n\n```\ncode\n```\n\n" + PARA + "\n\n" + PARA * 6})
        item = next(i for i in self.lib.list() if i["id"] == ws.id)
        self.assertTrue(item["abstract"].startswith("Large language models"))
        self.assertLessEqual(len(item["abstract"]), 601)
        p = paths._lib_paper(item)
        self.assertTrue(p["web"])
        self.assertIn("web article", paths.prompt("serving", "", [p], "zh"))

    def test_candidate_by_url(self):
        page = ('<html><head><meta property="og:title" content="A post"><meta property="og:site_name" content="Example Blog">'
                '<meta name="author" content="Ada"><meta property="article:published_time" content="2025-02-03">'
                '<meta name="description" content="What it is about"></head><body>x</body></html>')
        with patch.object(snapshot, "_read_page", return_value=(BeautifulSoup(page, "html.parser"), "https://example.com/post")):
            items = candidates.change(self.lib, {"action": "add-url", "url": "https://www.example.com/post/#c"})
        row = items[0]
        self.assertEqual((row["kind"], row["title"], row["venue"], row["authors"], row["year"], row["abstract"]),
                         ("web", "A post", "Example Blog", "Ada", 2025, "What it is about"))
        self.assertEqual(row["in_library"], "")
        self.assertNotIn("cited", row, "a web article has no citation count")
        # 导入以后（链接只差 www、末尾斜杠）就认成已在文献库
        ws, _ = web_import.paste(self.lib, {"text": PARA, "url": "https://example.com/post"})
        self.assertEqual(candidates.listing(self.lib)[0]["in_library"], ws.id)
        with self.assertRaisesRegex(ValueError, "http"):
            candidates.change(self.lib, {"action": "add-url", "url": "ftp://example.com/x"})

    def test_candidate_site_name_without_og_tags(self):
        body = "".join(f"<p>{PARA}</p>" for _ in range(4))
        page = (f'<html><head><title>A post | Lil Notes</title><meta name="description" content="About it"></head><body>'
                f'<header><a href="/">Lil Notes</a></header><article><h1>A post</h1>{body}</article></body></html>')
        doc = type("Doc", (), {"sitename": "Lil Notes", "author": "Ada Example", "date": "2025-02-03"})()
        with patch.object(snapshot, "_read_page", return_value=(BeautifulSoup(page, "html.parser"), "https://notes.example.com/post")), \
                patch.object(web_sources, "_extract", return_value=doc):
            row = candidates.web_work("https://notes.example.com/post")
        self.assertEqual((row["venue"], row["authors"], row["year"]), ("Lil Notes", "Ada Example", 2025))

    def test_candidate_x_link_is_not_fetched(self):
        with patch.object(snapshot, "_read_page") as read:
            row = candidates.web_work("https://x.com/ada/status/100")
        read.assert_not_called()
        self.assertEqual((row["venue"], row["title"]), ("X", "@ada 的帖子"))

    def test_unreadable_page_still_becomes_a_candidate(self):
        with patch.object(snapshot, "_read_page", side_effect=ValueError("这个链接不是 HTML 网页。")):
            row = candidates.web_work("https://example.com/file.zip")
        self.assertEqual((row["title"], row["venue"]), ("https://example.com/file.zip", "example.com"))


if __name__ == "__main__":
    unittest.main()


class RouteTest(Base):
    def setUp(self):
        super().setUp()
        import contextlib
        import threading
        import types
        from http.server import ThreadingHTTPServer
        from easyread.server.server import Handler
        self.jobs = []
        lib, jobs = self.lib, self.jobs

        class TestHandler(Handler):
            app = types.SimpleNamespace(token="test-token", lib=lib,
                                        jobs=types.SimpleNamespace(enqueue=lambda ws, **kw: jobs.append((ws.id, kw))),
                                        location=types.SimpleNamespace(status="idle", request=lambda *a: contextlib.nullcontext()))

            def log_message(self, *args):
                pass
        srv = ThreadingHTTPServer(("127.0.0.1", 0), TestHandler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.base = f"http://127.0.0.1:{srv.server_port}"

    def call(self, path, body=None):
        import urllib.request
        req = urllib.request.Request(self.base + path, json.dumps(body).encode() if body is not None else None,
                                     {"Content-Type": "application/json", "X-Token": "test-token"})
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def test_settings_and_paste(self):
        self.assertEqual(self.call("/api/yanmo/web/settings"), (200, {"fxtwitter": False, "x_replies": False}))
        self.assertEqual(self.call("/api/yanmo/web/settings", {"fxtwitter": True}), (200, {"fxtwitter": True, "x_replies": False}))
        code, r = self.call("/api/yanmo/web/paste", {"text": PARA * 2, "translate": False})
        self.assertEqual((code, r["new"]), (200, True))
        self.assertEqual(self.jobs[0][0], r["id"])
        self.assertFalse(self.jobs[0][1]["translate_after"])
        code, r = self.call("/api/yanmo/web/paste", {"text": " "})
        self.assertEqual(code, 400)
        self.assertIn("没有粘贴", r["error"])
        code, r = self.call("/api/yanmo/web/page", [1])
        self.assertEqual(code, 400)

    def test_import_url_returns_blocked_error_codes(self):
        code, r = self.call("/api/import-url", {"ref": "https://x.com/ada/status/100", "kind": "web"})
        self.assertEqual((code, r.get("code")), (400, "web_login"))
        self.assertIn("FxTwitter", r["error"])

        verify = BeautifulSoup("<html><body><h2>环境异常</h2><p>请完成验证后继续访问</p></body></html>", "html.parser")
        with patch.object(snapshot, "_read_page", return_value=(verify, "https://mp.weixin.qq.com/s/abc")):
            code, r = self.call("/api/import-url", {"ref": "https://mp.weixin.qq.com/s/abc", "kind": "web"})
        self.assertEqual((code, r.get("code")), (400, "web_verify"))

        code, r = self.call("/api/import-url", {"ref": "https://example.com/post", "kind": "bogus"})
        self.assertEqual(code, 400)
        self.assertNotIn("code", r)
