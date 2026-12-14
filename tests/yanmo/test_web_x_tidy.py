"""研墨：X 正文整理（手写的 Markdown 链接、长文按 Draft.js 段落切段）和评论区起点（隐藏评论用）。
python -m unittest tests.yanmo.test_web_x_tidy"""
import json
import tempfile
import unittest
from pathlib import Path

from bs4 import BeautifulSoup

from easyread.library.store import Workspace, write_json_atomic
from easyread.weblog import snapshot
from easyread.yanmo import web_x

REPO = "https://github.com/openai/codex"


def tidy(fragment: str) -> BeautifulSoup:
    soup = BeautifulSoup(f"<article>{fragment}</article>", "html.parser")
    web_x.tidy_links(soup.article)
    return soup


def draft_block(key: str, *leaves: str) -> str:
    """X 登录后页面里长文的一段：Draft.js 的 data-block，每个链接包在一个独占一行的 div 里。"""
    parts = []
    for i, leaf in enumerate(leaves):
        span = f'<span data-offset-key="{key}-{i}-0"><span data-text="true">{leaf}</span></span>'
        if leaf.startswith("http"):
            span = f'<div class="css-175oi2r"><a dir="ltr" href="{leaf}" role="link">{span}</a></div>'
        parts.append(span)
    return (f'<div class="longform-unstyled" data-block="true" data-offset-key="{key}-0-0">'
            f'<div data-offset-key="{key}-0-0" class="public-DraftStyleDefault-block">{"".join(parts)}</div></div>')


class TidyLinksTest(unittest.TestCase):
    def test_fxtwitter_paragraph_keeps_one_link(self):
        a = f'<a href="{REPO}">{REPO}</a>'
        soup = tidy(f"<p>GitHub：[{a}]({a})</p>")
        self.assertEqual(soup.p.get_text(), "GitHub：" + REPO)
        self.assertEqual([x["href"] for x in soup.find_all("a")], [REPO])

    def test_label_and_url_differ_only_brackets_go(self):
        soup = tidy(f'<p>Repo: [Codex CLI](<a href="{REPO}">{REPO}</a>) is open source.</p>')
        self.assertEqual(soup.p.get_text(), f"Repo: Codex CLI({REPO}) is open source.")
        self.assertEqual(len(soup.find_all("a")), 1)

    def test_same_link_ignores_scheme_and_trailing_slash(self):
        soup = tidy(f'<p>[github.com/openai/codex](<a href="{REPO}/">{REPO}/</a>)</p>')
        self.assertEqual(soup.p.get_text(), "github.com/openai/codex")

    def test_code_and_plain_brackets_untouched(self):
        code = f"<pre>[{REPO}]({REPO})</pre><p><code>[{REPO}]({REPO})</code></p><p>see [1] (2020)</p>"
        soup = tidy(code)
        self.assertEqual(soup.pre.get_text(), f"[{REPO}]({REPO})")
        self.assertEqual(soup.code.get_text(), f"[{REPO}]({REPO})")
        self.assertEqual(soup.find_all("p")[1].get_text(), "see [1] (2020)")

    def test_draft_block_markdown_link_and_wrapper(self):
        soup = tidy(draft_block("17neh", "GitHub：[", REPO, "](", REPO, ")"))
        block = soup.select_one('[data-block="true"]')
        self.assertEqual(block.get_text(), "GitHub：" + REPO)
        self.assertEqual(len(block.find_all("a")), 1)
        self.assertIsNone(block.find("div", class_="css-175oi2r"), "链接外壳 div 拆掉，链接回到句子里")
        self.assertEqual(block.find("a").parent["class"], ["public-DraftStyleDefault-block"])

    def test_idempotent(self):
        once = str(tidy(draft_block("k1", "GitHub：[", REPO, "](", REPO, ")")))
        twice = BeautifulSoup(once, "html.parser")
        web_x.tidy_links(twice.article)
        self.assertEqual(str(twice), once)


class DraftParagraphTest(unittest.TestCase):
    def test_one_block_per_draft_paragraph(self):
        html = ("<html><head><title>t</title></head><body><main>"
                + draft_block("a1", "- ", "https://4.example", "和存储如何为 Sandbox 提供支持？")
                + draft_block("b2", "下一段：" + "Draft.js 把一段里的链接和粗体各放进一个叶子节点。" * 10)
                + "</main></body></html>")
        soup = BeautifulSoup(html, "html.parser")
        _, _, blocks = snapshot.freeze(soup, "https://x.com/i/status/1", assets=snapshot.Assets(archive=False))
        self.assertEqual(len(blocks), 2)
        self.assertEqual(blocks[0]["en"], "- https://4.example和存储如何为 Sandbox 提供支持？")
        self.assertEqual(len(blocks[0]["web_runs"]), 3)

    def test_fxtwitter_article_block(self):
        text = f"GitHub：[{REPO}]({REPO})"
        first = text.index(REPO)
        second = text.index(REPO, first + 1)
        article = {"title": "Learning notes", "content": {"blocks": [{
            "type": "unstyled", "text": text, "data": {"urls": [
                {"text": REPO, "fromIndex": first, "toIndex": first + len(REPO)},
                {"text": REPO, "fromIndex": second, "toIndex": second + len(REPO)}]}}], "entityMap": []}}
        data = {"status": {"id": "1", "text": "", "article": article,
                           "author": {"name": "Ada", "screen_name": "ada"}, "created_timestamp": 1674591258}}
        soup, _, _ = web_x.build(data, "1")
        para = soup.find("article").find_all("p")[-1]
        self.assertEqual(para.get_text(), "GitHub：" + REPO)
        self.assertEqual(len(para.find_all("a")), 1)


class BackfillCommentsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def ws(self, meta: dict, html: str, ids=("web-0001", "web-0002", "web-0003")) -> Workspace:
        root = Path(self.tmp.name) / str(len(list(Path(self.tmp.name).iterdir())))
        root.mkdir()
        blocks = [{"id": i, "type": "para", "en": "x", "web_runs": [{"id": i + "-r1", "en": "x"}], "page": 1} for i in ids]
        write_json_atomic(root / "paper.json", {"schema": 2, "meta": {"source_type": "web", **meta}, "blocks": blocks})
        (root / "source.html").write_text(html, encoding="utf-8")
        return Workspace(root)

    def meta(self, ws) -> dict:
        return json.loads((ws.root / "paper.json").read_text(encoding="utf-8"))["meta"]

    def test_marks_first_comment_block(self):
        html = ('<style>.yx-comments{margin:0}</style><p><span data-easyread-run="web-0001-r1">x</span></p>'
                '<section class="yx-comments"><h2><span data-easyread-run="web-0002-r1">评论</span></h2>'
                '<p><span data-easyread-run="web-0003-r1">x</span></p></section>')
        ws = self.ws({"url": "https://x.com/ada/status/1", "venue": "X"}, html)
        web_x.backfill_comments(ws)
        self.assertEqual(self.meta(ws)["comments_from"], "web-0002")

    def test_no_comments_recorded_as_empty(self):
        ws = self.ws({"url": "https://x.com/ada/status/1"}, '<style>.yx-comments{}</style><p>x</p>')
        web_x.backfill_comments(ws)
        self.assertEqual(self.meta(ws)["comments_from"], "")

    def test_other_sites_and_known_values_untouched(self):
        other = self.ws({"url": "https://example.com/post"}, '<section class="yx-comments"><p data-easyread-block="web-0001"></p></section>')
        web_x.backfill_comments(other)
        self.assertNotIn("comments_from", self.meta(other))
        known = self.ws({"url": "https://x.com/ada/status/1", "comments_from": "web-0003"},
                        '<section class="yx-comments"><span data-easyread-run="web-0001-r1"></span></section>')
        web_x.backfill_comments(known)
        self.assertEqual(self.meta(known)["comments_from"], "web-0003")

    def test_unknown_block_id_is_ignored(self):
        ws = self.ws({"url": "https://x.com/ada/status/1"},
                     '<section class="yx-comments"><span data-easyread-run="web-0099-r1">x</span></section>')
        web_x.backfill_comments(ws)
        self.assertEqual(self.meta(ws)["comments_from"], "")


if __name__ == "__main__":
    unittest.main()
