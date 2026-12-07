"""研墨：网页文章的站点规则和正文识别（阶段 5a）。python -m unittest tests.yanmo.test_web_sources"""
import re
import unittest
from unittest.mock import patch

from bs4 import BeautifulSoup

from easyread.weblog import snapshot
from easyread.yanmo import web_sources

PARA = ("Large language models spend most of their serving time waiting on memory bandwidth, so batching "
        "requests together is the cheapest way to raise throughput without buying more accelerators. ")
SIDE = "Subscribe to the newsletter for weekly links about unrelated gardening topics and other things."

GENERIC = f"""<!doctype html><html><head><title>Serving notes | Example Blog</title>
<meta property="og:title" content="Serving notes"></head><body>
<div class="top"><a href="/">Home</a> <a href="/about">About</a></div>
<div class="layout">
  <div class="post">
    <div class="post-head"><h1>Serving notes</h1><div class="byline">by Ada Example</div></div>
    <div class="post-body">
      <p>{PARA * 3}</p>
      <h2>Batching</h2>
      <p>{PARA * 2}</p>
      <figure><img src="https://example.com/a.png" alt="chart"><figcaption>Throughput against batch size for one accelerator.</figcaption></figure>
      <pre>for request in queue:
    batch.append(request)</pre>
      <p>{PARA * 2}</p>
    </div>
  </div>
  <div class="sidebar"><img src="https://example.com/ad.png" alt="ad"><p>{SIDE}</p><p>{SIDE}</p></div>
</div>
<div class="bottom"><p>{SIDE}</p></div>
</body></html>"""

WECHAT = """<!doctype html><html><head><title></title><meta property="og:title" content="og title">
<style>.rich_media_title{font-size:22px}</style></head><body>
<div id="js_article" class="rich_media"><div id="js_top_ad_area">广告位</div>
<div class="rich_media_inner"><div id="page-content"><div id="img-content" class="rich_media_wrp">
  <h1 id="activity-name" class="rich_media_title">推理性能工程</h1>
  <div id="meta_content"><a id="js_name">示例号</a><em id="publish_time"></em></div>
  <div id="js_novel_card">相关小说推荐</div>
  <div id="js_content" class="rich_media_content" style="visibility: hidden; opacity: 0; ">
    <p>大模型推理服务的大部分时间都花在等待显存带宽上，所以把请求合成一批是提高吞吐最便宜的办法。这一段要足够长，才能算作正文内容。</p>
    <p><img data-src="https://mmbiz.qpic.cn/a.png" class="rich_pages"></p>
    <p>第二段：量化可以减少显存占用，但要注意精度损失，尤其是在长上下文的场景下，误差会随着生成长度累积，最后影响回答质量。</p>
    <p>第三段：多卡部署时，张量并行的通信开销决定了扩展效率，带宽不够的时候，加卡反而会变慢，这一点在实际部署中经常被忽视。</p>
  </div>
</div><div class="rich_media_tool">阅读 点赞</div></div></div>
<div id="js_pc_qr_code"><p>微信扫一扫关注该公众号</p></div></div>
<div class="weui-dialog">弹窗：继续访问</div>
<script>var nickname = htmlDecode("示例号"); var ct = "1698198337"; var author = "";
var msg_title = '推理性能工程'.html(false);</script>
</body></html>"""

VERIFY = """<html><body><div class="weui-msg"><h2>环境异常</h2><p>当前环境异常，完成验证后即可继续访问。</p>
<a href="#">去验证</a></div><script>var x = 1;</script></body></html>"""

BR_PAGE = """<html><body><table><tr><td><img src="https://example.com/nav.gif" width="40"></td><td>
<font face="verdana" size="2">July 2023<br><br>{a}<br><br>{b} with <i>emphasis</i> and a<br>line break.<br><br>
<blockquote>A quoted passage that stands on its own between the paragraphs of the essay.</blockquote><br><br>{c}<br><br>
</font></td></tr></table></body></html>""".format(a=PARA, b=PARA, c=PARA)


def soup(text):
    return BeautifulSoup(text, "html.parser")


def texts(blocks):
    return [re.sub(r"\s+", " ", b.get("en", "")).strip() for b in blocks if b["type"] != "figure"]


class Base(unittest.TestCase):
    def setUp(self):
        p = patch.object(snapshot.Assets, "get", return_value=None)
        p.start()
        self.addCleanup(p.stop)


class GenericTest(Base):
    def test_only_the_main_container_is_split_and_the_title_is_kept(self):
        html, meta, blocks = web_sources.freeze(soup(GENERIC), "https://example.com/serving")
        t = texts(blocks)
        self.assertEqual(t[0], "Serving notes", "heading outside the body container is pulled in")
        self.assertFalse(any("newsletter" in x for x in t), t)
        self.assertFalse(any(x in ("Home", "About") for x in t))
        self.assertTrue(any("Throughput against batch size" in x for x in t), "figure caption kept")
        figs = [b for b in blocks if b["type"] == "figure"]
        self.assertEqual([f["caption_en"] for f in figs], ["chart"], "sidebar ad image left out")
        code = [b for b in blocks if b.get("en", "").startswith("```")]
        self.assertEqual(len(code), 1)
        # 阅读器按块号找图和代码，不按“第几张图”
        page = soup(html)
        self.assertEqual(page.find("img", src="https://example.com/a.png")["data-easyread-block"], figs[0]["id"])
        self.assertEqual(page.find("pre")["data-easyread-block"], code[0]["id"])
        self.assertIsNone(page.find("img", src="https://example.com/ad.png").get("data-easyread-block"))
        self.assertNotIn("data-yanmo-main", html)
        self.assertIn(SIDE, html, "the snapshot itself is untouched: the page still looks like the page")
        self.assertEqual(meta["title_en"], "Serving notes")

    def test_a_distant_title_is_read_first_without_widening_the_container(self):
        # 标题和正文之间隔着一大段目录：容器不扩大到整篇 <article>，标题单独当第一段
        toc = "".join(f"<li><a href='#s{i}'>Section {i} about memory bandwidth and batching</a></li>" for i in range(20))
        page = soup(GENERIC.replace('<div class="byline">by Ada Example</div></div>',
                                    f'<div class="byline">by Ada Example</div></div><div class="toc"><ul>{toc}</ul></div>'))
        html, _, blocks = web_sources.freeze(page, "https://example.com/serving")
        t = texts(blocks)
        self.assertEqual(blocks[0]["type"], "heading")
        self.assertEqual(t[0], "Serving notes")
        self.assertEqual(t.count("Serving notes"), 1)
        self.assertFalse(any("Section 3" in x for x in t), "table of contents left out")
        self.assertNotIn("data-yanmo-title", html)
        self.assertIn(f'data-easyread-run="{blocks[0]["id"]}-r1"', html, "the title on the page is translated in place")

    def test_falls_back_when_trafilatura_finds_nothing(self):
        with patch.object(web_sources, "_extract", return_value=None):
            _, _, blocks = web_sources.freeze(soup(GENERIC), "https://example.com/serving")
        self.assertTrue(any("newsletter" in x for x in texts(blocks)), "upstream behaviour: whole body")

    def test_page_meta_wins_and_site_name_replaces_the_host(self):
        meta = {"url": "https://example.com/x", "authors": "Page Author", "date": "", "venue": "example.com", "title_en": "T"}
        web_sources.merge_meta(meta, {"authors": "Guess", "date": "2024-01-02", "venue": "Example Blog", "title_en": "Other"})
        self.assertEqual(meta, {"url": "https://example.com/x", "authors": "Page Author", "date": "2024-01-02",
                                "venue": "Example Blog", "title_en": "T"})
        meta = {"url": "https://mp.weixin.qq.com/s/x", "authors": "x", "venue": "mp.weixin.qq.com"}
        web_sources.merge_meta(meta, {"authors": "示例号", "venue": "示例号", "date": ""}, override=True)
        self.assertEqual((meta["authors"], meta["venue"]), ("示例号", "示例号"))

    def test_a_timestamp_keeps_only_the_day(self):
        page = soup(GENERIC.replace("</head>", '<meta property="article:published_time" content="2023-06-23T00:00:00+00:00"></head>'))
        _, meta, _ = web_sources.freeze(page, "https://example.com/serving")
        self.assertEqual(meta["date"], "2023-06-23")

    def test_marked_main_is_respected(self):
        page = soup(GENERIC)
        page.select_one(".sidebar")["data-yanmo-main"] = ""
        with patch.object(web_sources, "_extract") as ex:
            _, _, blocks = web_sources.freeze(page, "https://example.com/serving")
        ex.assert_not_called()
        self.assertEqual(texts(blocks), [SIDE, SIDE], "X / paste imports mark their own container")

    def test_more_blocks_outside_main_are_sliced_in_order_and_unmarked(self):
        html_doc = (
            "<!doctype html><html><head><title>Post</title></head><body>"
            f'<article data-yanmo-main=""><p>{PARA * 2}</p>'
            '<div data-yanmo-more=""><p>Inside main, should appear only once.</p></div></article>'
            '<div class="noise"><p>Ignored sidebar noise.</p></div>'
            '<section data-yanmo-more=""><h2>Replies</h2><p>First extra block.</p>'
            '<figure><img src="https://example.com/r.png" alt="reply-img"></figure></section>'
            '<section data-yanmo-more=""><p>Second extra block.</p></section>'
            "</body></html>"
        )
        frozen, _, blocks = snapshot.freeze(soup(html_doc), "https://example.com/post")
        t = texts(blocks)
        self.assertEqual(t.count("Inside main, should appear only once."), 1)
        self.assertFalse(any("Ignored sidebar noise" in x for x in t))
        self.assertEqual(t[-3:], ["Replies", "First extra block.", "Second extra block."])
        self.assertEqual([b["caption_en"] for b in blocks if b["type"] == "figure"], ["reply-img"])
        self.assertNotIn("data-yanmo-more", frozen)


class BrParagraphTest(Base):
    def test_double_br_paragraphs_become_blocks(self):
        page = soup(BR_PAGE)
        _, _, blocks = web_sources.freeze(page, "https://example.com/essay")
        t = texts(blocks)
        self.assertEqual(t[0], "July 2023")
        self.assertEqual(len(t), 5, t)
        self.assertTrue(t[2].endswith("line break."), "a single <br> stays inside the paragraph")
        self.assertTrue(t[3].startswith("A quoted passage"))

    def test_visual_gap_is_kept(self):
        page = soup(BR_PAGE)
        web_sources.prepare(page, "https://example.com/essay")
        font = page.find("font")
        layout = [k.name for k in font.children if getattr(k, "name", None)]
        # 段后用来换行的 <br> 去掉，空行那个留着；段内的单个 <br> 不动
        self.assertEqual(layout, ["p", "br", "p", "br", "p", "br", "blockquote", "br", "br", "p", "br"])
        self.assertEqual(len(font.find_all("p")[2].find_all("br")), 1)
        self.assertEqual(font.find_all("p")[0]["style"], "margin:0")

    def test_inside_a_p_or_short_text_is_left_alone(self):
        page = soup(f"<html><body><p>{PARA}<br><br>{PARA}</p><div>short<br><br>text</div></body></html>")
        self.assertEqual(web_sources._wrap_br_paragraphs(page.body), 0)
        self.assertEqual(len(page.find_all("p")), 1)


class WeChatTest(Base):
    URL = "https://mp.weixin.qq.com/s/abc"

    def test_article_is_shown_unwrapped_and_described(self):
        html, meta, blocks = web_sources.freeze(soup(WECHAT), self.URL)
        page = soup(html)
        self.assertNotIn("visibility", page.select_one("#js_content").get("style", ""))
        self.assertEqual(page.find("img", class_="rich_pages")["src"][:5], "https")
        for gone in ("广告位", "相关小说推荐", "微信扫一扫", "继续访问", "阅读 点赞"):
            self.assertNotIn(gone, html)
        self.assertIn(".rich_media_title", html, "page styles kept")
        self.assertEqual((meta["title_en"], meta["authors"], meta["venue"]), ("推理性能工程", "示例号", "示例号"))
        self.assertRegex(meta["date"], r"^2023-10-2[45]$")
        t = texts(blocks)
        self.assertEqual(t[0], "推理性能工程")
        self.assertEqual(len(t), 4, t)
        self.assertFalse(any("示例号" in x for x in t), "account / date line is not a paragraph")
        self.assertEqual(len([b for b in blocks if b["type"] == "figure"]), 1)
        self.assertEqual(page.select_one("#publish_time").get_text(), meta["date"])

    def test_verification_page_is_reported_not_bypassed(self):
        with self.assertRaises(web_sources.VerifyPage) as cm:
            web_sources.check_blocked(soup(VERIFY), self.URL)
        self.assertIn("不会绕过", str(cm.exception))
        self.assertEqual(cm.exception.code, "web_verify")
        self.assertIsInstance(cm.exception, web_sources.WebBlocked)
        with self.assertRaises(web_sources.VerifyPage):
            web_sources.check_blocked(soup("<html><body>x</body></html>"),
                                      "https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha?poc_token=1")
        web_sources.check_blocked(soup(VERIFY), "https://example.com/post")  # 只认公众号

    def test_fetch_stops_before_the_headless_browser(self):
        with patch.object(snapshot, "_read_page", return_value=(soup(VERIFY), self.URL)), \
                patch.object(snapshot, "render") as render:
            with self.assertRaises(web_sources.VerifyPage):
                snapshot.fetch(self.URL)
        render.assert_not_called()

    def test_deleted_article(self):
        with self.assertRaisesRegex(ValueError, "已经删除"):
            web_sources.check_blocked(soup("<html><body><p>该内容已被发布者删除</p></body></html>"), self.URL)


if __name__ == "__main__":
    unittest.main()
