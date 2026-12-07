"""研墨：登录后导入 X 帖子（去外壳、主帖信息、评论区、离线导出）。
python -m unittest tests.yanmo.test_web_x_login"""
import json
import re
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from bs4 import BeautifulSoup

from easyread.app import config
from easyread.export.build import build as export_build
from easyread.library.library import Library
from easyread.library.store import Workspace, write_json_atomic
from easyread.weblog import snapshot
from easyread.yanmo import web_import, web_x_login

PARA = ("Large language models spend most of their serving time waiting on memory bandwidth, so batching "
        "requests together is the cheapest way to raise throughput without buying more accelerators. ")
POST_URL = "https://x.com/example_author/status/1234567890"
POST_ISO = "2025-11-30T12:00:00.000Z"
POST_DAY = datetime(2025, 11, 30, 12, 0, tzinfo=timezone.utc).astimezone().strftime("%Y-%m-%d")


def x_html(*, focal_attr=' data-yanmo-focal=""', tabindex=' tabindex="-1"', article_mode=False,
           with_primary=True, title='(1) Example Author on X: "Serving notes" / X', sid="1234567890"):
    if article_mode:
        body = (
            '<article data-testid="twitterArticleReadView">'
            '<div data-testid="twitter-article-title">Scaling Inference on Single Nodes</div>'
            f'<div data-testid="twitterArticleRichTextView"><p>{PARA * 3}</p><p>{PARA * 3}</p></div>'
            "</article>"
        )
    else:
        body = f'<div data-testid="tweetText" lang="en"><span>Serving notes on LLM batching\n{PARA * 2}</span></div>'

    main_cell = (
        '<div data-testid="cellInnerDiv" style="transform: translateY(0px); position: absolute; width: 100%;">'
        "<div>"
        f'<article data-testid="tweet"{tabindex}{focal_attr}>'
        '<div data-testid="User-Name">'
        '<a href="https://x.com/example_author"><span>Example Author</span></a>'
        '<a href="https://x.com/example_author"><span>@example_author</span></a>'
        "</div>"
        f"{body}"
        f'<a href="/example_author/status/{sid}"><time datetime="{POST_ISO}">12:00 PM · Nov 30, 2025</time></a>'
        "</article>"
        '<div class="reply-box">'
        '<div data-testid="inline_reply_offscreen"></div>'
        "<div>"
        '<img src="https://pbs.twimg.com/profile_images/my_account.jpg" alt="my_account">'
        '<div data-testid="tweetTextarea_0">Post your reply</div>'
        '<button data-testid="tweetButtonInline">Reply</button>'
        "</div></div>"
        "</div></div>"
    )
    trailing_cell = (
        '<div data-testid="cellInnerDiv" style="transform: translateY(600px); position: absolute; width: 100%;">'
        '<div role="heading">Discover more</div>'
        '<article data-testid="tweet" tabindex="0"><div data-testid="tweetText">Unrelated recommended post</div></article>'
        "</div>"
    )
    col_attr = ' data-testid="primaryColumn"' if with_primary else ' class="col"'
    return (
        f"<!doctype html><html><head><title>{title}</title>"
        "<style>.x-head{color:#0f1419}</style></head><body>"
        "<style>.x-body{background:#fff}</style>"
        '<div id="react-root"><div>'
        '<header role="banner">'
        '<a data-testid="AppTabBar_Profile_Link" href="/my_account">@my_account</a>'
        '<button data-testid="SideNav_AccountSwitcher_Button"><span>My Account</span><span>@my_account</span></button>'
        "</header>"
        '<main role="main"><div><div>'
        f'<div{col_attr}><div style="position: relative; min-height: 27758px;">{main_cell}{trailing_cell}</div></div>'
        '<div data-testid="sidebarColumn"><div>Trending now</div><div>Who to follow</div></div>'
        "</div></div></main></div>"
        '<div data-testid="BottomBar">Bottom bar</div>'
        '<div data-testid="chat-drawer-root">Messages for @my_account</div>'
        '<div data-testid="GrokDrawer">Ask Grok</div>'
        "</div>"
        '<div id="layers">Overlay modal for my_account</div>'
        "</body></html>"
    )


def reply(rid="2001", text="Helpful breakdown of batching.", name="Reader One", screen_name="reader_one",
          likes=12, ts=1764504000, photos=None):
    item = {
        "id": rid,
        "text": text,
        "author": {"name": name, "screen_name": screen_name},
        "likes": likes,
        "created_timestamp": ts,
    }
    if photos is not None:
        item["media"] = {"photos": photos}
    return item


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


class StripChromeTest(Base):
    def test_strip_chrome_removes_account_shell_and_is_idempotent(self):
        soup = BeautifulSoup(x_html(), "html.parser")
        web_x_login.strip_chrome(soup)
        first = str(soup)

        self.assertNotIn("my_account", first)
        self.assertIsNone(soup.select_one('[data-testid="sidebarColumn"]'))
        self.assertIsNone(soup.select_one('header[role="banner"]'))
        self.assertIsNone(soup.select_one('[data-testid="BottomBar"]'))
        self.assertIsNone(soup.select_one('[data-testid="chat-drawer-root"]'))
        self.assertIsNone(soup.select_one('[data-testid="GrokDrawer"]'))
        self.assertIsNone(soup.select_one("#layers"))
        self.assertIsNone(soup.select_one('[data-testid="inline_reply_offscreen"]'))
        self.assertIsNone(soup.select_one('[data-testid="tweetTextarea_0"]'))
        self.assertNotIn("Discover more", first)

        cells = soup.select('[data-testid="cellInnerDiv"]')
        self.assertEqual(len(cells), 1)
        self.assertNotIn("absolute", cells[0].get("style", ""))
        self.assertNotIn("transform", cells[0].get("style", ""))
        self.assertNotIn("min-height", cells[0].parent.get("style", ""))

        self.assertIn(".x-head", first)
        self.assertIn(".x-body", first)
        self.assertEqual(len(soup.find_all("style", attrs={"data-yanmo-x": True})), 1)
        self.assertEqual(soup.title.get_text(), 'Example Author on X: "Serving notes" / X')

        # 重复调用结果完全一致
        web_x_login.strip_chrome(soup)
        self.assertEqual(str(soup), first)
        self.assertEqual(len(soup.find_all("style", attrs={"data-yanmo-x": True})), 1)

    def test_strip_chrome_fallback_without_primary_column(self):
        soup = BeautifulSoup(x_html(with_primary=False, focal_attr="", tabindex=""), "html.parser")
        web_x_login.strip_chrome(soup, sid="1234567890")
        out = str(soup)
        self.assertNotIn("my_account", out)
        self.assertIsNone(soup.select_one('header[role="banner"]'))
        self.assertIsNone(soup.select_one('[data-testid="sidebarColumn"]'))
        self.assertIsNone(soup.select_one('[data-testid="tweetTextarea_0"]'))
        self.assertEqual(len(soup.select('[data-testid="cellInnerDiv"]')), 1)


class PageImportTest(Base):
    def test_page_with_replies_validates_and_orders_blocks(self):
        replies = [
            "not-a-dict",
            reply(rid="abc"),  # 非数字 id
            reply(rid="123", text=123),  # 非字符串正文
            reply(rid="124", screen_name="bad-handle!"),  # 非法 screen_name
            reply(rid="125", screen_name="a" * 16),  # 超长 screen_name
            reply(
                rid="2001",
                text="First reply from a reader. " + ("x" * 5100),
                likes=12,
                photos=[
                    {"url": "http://insecure.example/a.jpg"},
                    {"url": "javascript:alert(1)"},
                    {"url": "https://pbs.twimg.com/media/1.jpg"},
                    {"url": "https://pbs.twimg.com/media/2.jpg"},
                    {"url": "https://pbs.twimg.com/media/3.jpg"},
                    {"url": "https://pbs.twimg.com/media/4.jpg"},
                    {"url": "https://pbs.twimg.com/media/5.jpg"},
                ],
            ),
            reply(
                rid="2002",
                text="Thanks for reading!",
                name="Example Author",
                screen_name="Example_Author",  # 大小写不同也认成主帖作者
                likes=-5,  # 非法 likes 当 null
                ts=True,  # bool 当 null
            ),
        ]
        ws, fresh = web_import.page(self.lib, {"url": POST_URL, "html": x_html(), "x_replies": replies})
        self.assertTrue(fresh)
        paper = ws.load("paper")
        meta = paper["meta"]
        self.assertEqual(meta["authors"], "Example Author (@example_author)")
        self.assertEqual(meta["venue"], "X")
        self.assertEqual(meta["date"], POST_DAY)
        self.assertEqual(meta["title_en"], "Serving notes on LLM batching")
        self.assertEqual(meta["web_via"], "login")

        source = (ws.root / "source.html").read_text(encoding="utf-8")
        self.assertNotIn("my_account", source)
        self.assertNotIn("data-yanmo-more", source)
        snap = BeautifulSoup(source, "html.parser")
        focal = snap.select_one('article[data-testid="tweet"]')
        sec = focal.find_next_sibling("section", class_="yx-comments")
        self.assertIsNotNone(sec, "comments section sits right after the focal article")
        self.assertIn("前 2 条评论", sec.select_one("p.yx-cby").get_text())
        self.assertEqual(sec.select_one("p.yx-cby").get("translate"), "no")

        cards = sec.select(".yx-c")
        self.assertEqual(len(cards), 2)
        self.assertNotIn("yx-mine", cards[0].get("class", []))
        self.assertIn("yx-mine", cards[1].get("class", []))
        self.assertIn("作者", cards[1].select_one(".yx-cby").get_text())
        self.assertNotIn("♥", cards[1].select_one(".yx-cby").get_text())
        self.assertIn("x.com", cards[1].select_one(".yx-cby").get_text())

        # 图片只收 https:// 且最多 4 张
        imgs = [img["src"] for img in cards[0].find_all("img")]
        self.assertEqual(len(imgs), 4)
        self.assertTrue(all(u.startswith("https://pbs.twimg.com/media/") for u in imgs))
        self.assertNotIn("insecure.example", source)

        # blocks 顺序：正文在前，评论标题、署名、正文在后；过长正文截到 5000 字
        texts = [re.sub(r"\s+", " ", b.get("en", "")).strip() for b in paper["blocks"] if b["type"] != "figure"]
        post_idx = next(i for i, t in enumerate(texts) if "Serving notes on LLM batching" in t)
        head_idx = texts.index("评论")
        r1_by = next(i for i, t in enumerate(texts) if "Reader One (@reader_one)" in t)
        r1_body = next(i for i, t in enumerate(texts) if t.startswith("First reply from a reader."))
        r2_by = next(i for i, t in enumerate(texts) if "Example Author (@Example_Author)" in t and "作者" in t)
        r2_body = texts.index("Thanks for reading!")
        self.assertLess(post_idx, head_idx)
        self.assertLess(head_idx, r1_by)
        self.assertLess(r1_by, r1_body)
        self.assertLess(r1_body, r2_by)
        self.assertLess(r2_by, r2_body)
        self.assertEqual(len(texts[r1_body]), 5000)

        figs = [b for b in paper["blocks"] if b["type"] == "figure"]
        self.assertEqual(len(figs), 4)

    def test_replies_truncated_at_40(self):
        many = [reply(rid=str(3000 + i), text=f"Reply number {i}") for i in range(50)]
        ws, _ = web_import.page(self.lib, {"url": POST_URL, "html": x_html(), "x_replies": many})
        snap = BeautifulSoup((ws.root / "source.html").read_text(encoding="utf-8"), "html.parser")
        self.assertEqual(len(snap.select(".yx-comments .yx-c")), 40)
        self.assertIn("前 40 条评论", snap.select_one(".yx-comments > p.yx-cby").get_text())

    def test_replies_empty_string_and_omitted(self):
        ws_empty, _ = web_import.page(
            self.lib, {"url": "https://x.com/example_author/status/1001", "html": x_html(sid="1001"), "x_replies": []})
        sec_empty = BeautifulSoup((ws_empty.root / "source.html").read_text(encoding="utf-8"), "html.parser").select_one(".yx-comments")
        self.assertIsNotNone(sec_empty)
        self.assertIn("没有可收的评论。", sec_empty.get_text())

        long_reason = "R" * 350
        ws_err, _ = web_import.page(
            self.lib, {"url": "https://x.com/example_author/status/1002", "html": x_html(sid="1002"), "x_replies": long_reason})
        sec_err = BeautifulSoup((ws_err.root / "source.html").read_text(encoding="utf-8"), "html.parser").select_one(".yx-comments")
        self.assertIsNotNone(sec_err)
        self.assertIn("这次没取到评论：" + ("R" * 300), sec_err.get_text())
        self.assertNotIn("R" * 301, sec_err.get_text())

        ws_none, _ = web_import.page(
            self.lib, {"url": "https://x.com/example_author/status/1003", "html": x_html(sid="1003")})
        source_none = (ws_none.root / "source.html").read_text(encoding="utf-8")
        self.assertNotIn("my_account", source_none)
        self.assertIsNone(BeautifulSoup(source_none, "html.parser").select_one(".yx-comments"))

    def test_x_article_marks_title_first(self):
        url = "https://x.com/example_author/status/999000111"
        ws, _ = web_import.page(
            self.lib, {"url": url, "html": x_html(article_mode=True, sid="999000111"), "x_replies": [reply(text="Great article!")]})
        paper = ws.load("paper")
        self.assertEqual(paper["meta"]["title_en"], "Scaling Inference on Single Nodes")
        texts = [re.sub(r"\s+", " ", b.get("en", "")).strip() for b in paper["blocks"] if b["type"] != "figure"]
        self.assertEqual(texts[0], "Scaling Inference on Single Nodes")
        self.assertIn("Great article!", texts)
        self.assertLess(texts.index("评论"), texts.index("Great article!"))
        source = (ws.root / "source.html").read_text(encoding="utf-8")
        self.assertNotIn("data-yanmo-title", source)
        self.assertNotIn("data-yanmo-more", source)

    def test_non_x_url_unchanged(self):
        html = (
            '<!doctype html><html><head><title>(1) Member Post</title></head><body>'
            '<header role="banner">Site Nav @my_account</header>'
            f'<main><h1>Member Post</h1><p>{PARA * 3}</p></main></body></html>'
        )
        ws, _ = web_import.page(self.lib, {"url": "https://example.com/members/post", "html": html, "x_replies": [reply()]})
        paper = ws.load("paper")
        self.assertEqual((paper["meta"]["venue"], paper["meta"]["web_via"]), ("example.com", "login"))
        source = (ws.root / "source.html").read_text(encoding="utf-8")
        self.assertIn("Site Nav @my_account", source)
        self.assertNotIn("yx-comments", source)


class OfflineExportTest(Base):
    def _export_snapshot(self, ws: Workspace) -> str:
        out = export_build(ws)
        html = out.read_text(encoding="utf-8")
        data = json.loads(re.search(r'<script id="pr-data" type="application/json">(.*?)</script>', html, re.S).group(1))
        return data["web_snapshot"]

    def test_login_x_snapshot_is_stripped_on_export_keeping_markers(self):
        # 模拟旧版本导入的 X 登录后快照：还留着账号外壳，正文已有 data-easyread-run 标记
        ws = Workspace(Path(self.tmp.name) / "old-x")
        ws.root.mkdir()
        raw = x_html(focal_attr="").replace(
            "Serving notes on LLM batching",
            '<span data-easyread-run="web-0001-r1" style="display:contents">Serving notes on LLM batching</span>',
        )
        (ws.root / "source.html").write_text(raw, encoding="utf-8")
        write_json_atomic(ws.paper_path, {
            "meta": {
                "title_en": "Serving notes",
                "source_type": "web",
                "web_via": "login",
                "url": POST_URL,
                "pages": [{"n": 1}],
            },
            "blocks": [{"id": "web-0001", "type": "para", "page": 1, "en": "Serving notes on LLM batching"}],
        })
        snap = self._export_snapshot(ws)
        self.assertNotIn("my_account", snap)
        self.assertNotIn("sidebarColumn", snap)
        self.assertNotIn("inline_reply_offscreen", snap)
        self.assertNotIn("min-height", snap)
        self.assertIn('data-easyread-run="web-0001-r1"', snap)

    def test_login_x_export_keeps_comments_section(self):
        ws, _ = web_import.page(self.lib, {"url": POST_URL, "html": x_html(), "x_replies": [reply(text="Keep this reply.")]})
        snap = self._export_snapshot(ws)
        self.assertNotIn("my_account", snap)
        self.assertIn('class="yx-comments"', snap)
        self.assertIn("Keep this reply.", snap)
        self.assertIn("data-easyread-run=", snap)
        soup = BeautifulSoup(snap, "html.parser")
        self.assertEqual(len(soup.find_all("style", attrs={"data-yanmo-x": True})), 1)

    def test_other_web_snapshots_unchanged_on_export(self):
        raw = '<!doctype html><html><head><title>(1) Other</title></head><body><header role="banner">Keep me</header><p>Body</p></body></html>'
        for name, meta in (
            ("other-login", {"source_type": "web", "web_via": "login", "url": "https://example.com/post", "title_en": "Other", "pages": [{"n": 1}]}),
            ("x-fxtwitter", {"source_type": "web", "web_via": "fxtwitter", "url": POST_URL, "title_en": "Fx", "pages": [{"n": 1}]}),
        ):
            with self.subTest(name=name):
                ws = Workspace(Path(self.tmp.name) / name)
                ws.root.mkdir()
                (ws.root / "source.html").write_text(raw, encoding="utf-8")
                write_json_atomic(ws.paper_path, {"meta": meta, "blocks": [{"id": "web-0001", "type": "para", "page": 1, "en": "Body"}]})
                self.assertEqual(self._export_snapshot(ws), raw)


if __name__ == "__main__":
    unittest.main()
