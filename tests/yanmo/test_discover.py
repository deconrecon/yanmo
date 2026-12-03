"""研墨：在 OpenAlex 找论文、候选清单。不联网，OpenAlex 的回答是假的。  python -m unittest tests.yanmo.test_discover"""
import io
import json
import tempfile
import unittest
import urllib.error
import urllib.parse
from pathlib import Path
from unittest import mock

from easyread.app import config
from easyread.library.library import Library
from easyread.library.store import write_json_atomic
from easyread.yanmo import candidates, discover

RAW = {
    "id": "https://openalex.org/W2741809807",
    "doi": "https://doi.org/10.48550/arXiv.1706.03762",
    "title": "Attention Is All You Need",
    "authorships": [{"author": {"display_name": "Ashish Vaswani"}}, {"author": {"display_name": "Noam Shazeer"}}],
    "publication_year": 2017,
    "primary_location": {"landing_page_url": "https://arxiv.org/abs/1706.03762", "source": {"display_name": "arXiv"}},
    "best_oa_location": {"pdf_url": "https://arxiv.org/pdf/1706.03762"},
    "locations": [{"landing_page_url": "https://arxiv.org/abs/1706.03762v5", "pdf_url": "https://arxiv.org/pdf/1706.03762v5"}],
    "open_access": {"is_oa": True},
    "cited_by_count": 100000,
    "abstract_inverted_index": {"The": [0], "dominant": [1], "models": [2, 4], "and": [3]},
}


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def budget_error():
    body = json.dumps({"error": "Rate limit exceeded", "reason": "daily_budget", "retryAfter": 49589}).encode()
    return urllib.error.HTTPError("u", 429, "Too Many Requests", {}, io.BytesIO(body))


CROSSREF = {"message": {"total-results": 7, "items": [{
    "DOI": "10.1109/CVPR.2021.00001", "title": ["A  Survey of Vision Transformers"], "author": [{"given": "Ada", "family": "Lee"}],
    "issued": {"date-parts": [[2021, 6]]}, "container-title": ["CVPR"], "is-referenced-by-count": 42,
    "abstract": "<jats:title>Abstract</jats:title><jats:p>Transformers  work.</jats:p>"}, {"DOI": "10.1/no-title"}]}}


class DiscoverTest(unittest.TestCase):
    def setUp(self):
        discover._cache.clear()
        discover._openalex_off.update(until=0.0, why="")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = mock.patch.object(config, "CONFIG_PATH", Path(tmp.name) / "config.json")
        home.start()
        self.addCleanup(home.stop)
        self.urls = []
        self.answers = []
        patcher = mock.patch.object(discover.http, "urlopen", side_effect=self.fake)
        patcher.start()
        self.addCleanup(patcher.stop)
        sleep = mock.patch.object(discover.time, "sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def fake(self, request, timeout=None):
        self.urls.append(request.full_url)
        self.headers = dict(request.header_items())
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return FakeResponse(json.dumps(answer).encode())

    def query(self):
        return urllib.parse.parse_qs(urllib.parse.urlparse(self.urls[-1]).query)

    def test_only_the_search_words_go_out_and_results_are_normalized(self):
        self.answers = [{"meta": {"count": 1}, "results": [RAW]}]
        out = discover.search("transformer attention", "2015", "2020", oa=True, sort="cited", page=2)
        q = self.query()
        self.assertEqual(q["search"], ["transformer attention"])
        self.assertEqual(q["sort"], ["cited_by_count:desc"])
        self.assertEqual(q["page"], ["2"])
        self.assertEqual(q["filter"], ["from_publication_date:2015-01-01,to_publication_date:2020-12-31,is_oa:true"])
        self.assertNotIn("mailto", self.urls[-1])
        self.assertNotIn("@", self.headers.get("User-agent", ""), "no e-mail in the request")
        w = out["results"][0]
        self.assertEqual((w["key"], w["doi"], w["arxiv"], w["year"]), ("doi:10.48550/arxiv.1706.03762", "10.48550/arXiv.1706.03762", "1706.03762", 2017))
        self.assertEqual(out["source"], "openalex")
        self.assertEqual(w["authors"], "Ashish Vaswani, Noam Shazeer")
        self.assertEqual(w["abstract"], "The dominant models and models")
        self.assertTrue(w["is_oa"])
        self.assertEqual(w["pdf_url"], "https://arxiv.org/pdf/1706.03762")
        self.assertEqual(out["total"], 1)

    def test_same_search_is_cached(self):
        self.answers = [{"meta": {"count": 0}, "results": []}]
        discover.search("graph neural networks")
        discover.search("graph neural networks")
        self.assertEqual(len(self.urls), 1)

    def test_arxiv_id_and_doi_look_up_one_paper(self):
        self.answers = [RAW, {}]
        out = discover.search("arXiv:1706.03762v5")
        self.assertTrue(out["exact"])
        self.assertIn("/works/doi:10.48550/arXiv.1706.03762", self.urls[-1])
        self.assertEqual(out["results"][0]["title"], "Attention Is All You Need")
        self.answers = [urllib.error.HTTPError("u", 404, "nf", {}, io.BytesIO(b"{}"))]
        out = discover.search("https://doi.org/10.1000/xyz123")
        self.assertIn("/works/doi:10.1000/xyz123", self.urls[-1])
        self.assertEqual(out["results"], [])

    def test_bad_input_and_network_errors_are_readable(self):
        with self.assertRaises(ValueError):
            discover.search("  ")
        with self.assertRaises(ValueError):
            discover.search("x", year_from="20")
        with self.assertRaises(ValueError):
            discover.search("x", year_from="2020", year_to="2019")
        self.answers = [urllib.error.URLError("down")] * 4
        with self.assertRaisesRegex(ValueError, "OpenAlex"):
            discover.search("diffusion models")
        self.assertEqual(len(self.urls), 4, "OpenAlex and Crossref each retried once")
        self.answers = [urllib.error.HTTPError("u", 429, "slow", {}, io.BytesIO(b"{}")), {"meta": {"count": 0}, "results": []}]
        self.assertEqual(discover.search("rate limited")["source"], "openalex", "a short 429 is retried once")

    def test_used_up_budget_falls_back_to_crossref_and_says_so(self):
        self.answers = [budget_error(), CROSSREF]
        out = discover.search("vision transformer survey", "2020", "", oa=True, sort="cited")
        self.assertEqual(out["source"], "crossref")
        self.assertIn("Crossref", out["notice"])
        self.assertIn("openalex.org", out["notice"], "tells the user a key helps")
        self.assertEqual(out["why"], "budget", "the page shows an “add key” button for this reason")
        q = self.query()
        self.assertEqual(q["query.bibliographic"], ["vision transformer survey"])
        self.assertEqual((q["sort"], q["order"]), (["is-referenced-by-count"], ["desc"]))
        self.assertIn("from-pub-date:2020-01-01", q["filter"][0])
        self.assertEqual(len(out["results"]), 1, "entries without a title are dropped")
        w = out["results"][0]
        self.assertEqual((w["key"], w["title"], w["authors"], w["year"], w["cited"]), ("doi:10.1109/cvpr.2021.00001", "A Survey of Vision Transformers", "Ada Lee", 2021, 42))
        self.assertEqual(w["abstract"], "Transformers work.")
        self.assertIsNone(w["is_oa"])
        self.answers = [CROSSREF]
        discover.search("another topic")
        self.assertTrue(self.urls[-1].startswith(discover.CROSSREF), "OpenAlex is skipped while the budget is used up")

    def test_arxiv_id_falls_back_to_arxiv(self):
        self.answers = [budget_error()]
        meta = {"arxiv": "arXiv:1706.03762", "url": "https://arxiv.org/abs/1706.03762", "title_en": "Attention Is All You Need", "year": "2017"}
        with mock.patch("easyread.pdf.sources.arxiv_meta", return_value=meta):
            out = discover.search("1706.03762")
        self.assertEqual((out["source"], out["why"]), ("arxiv", "budget"))
        self.assertEqual((out["results"][0]["key"], out["results"][0]["year"]), ("arxiv:1706.03762", 2017))

    def test_key_is_stored_privately_and_sent_as_a_header(self):
        self.assertEqual(discover.key_status(), {"has_key": False, "hint": ""})
        self.assertEqual(discover.set_key(" abc-123_XYZ ")["hint"], "••••_XYZ")
        self.assertEqual(oct(discover._key_file().stat().st_mode & 0o777), "0o600")
        self.answers = [{"meta": {"count": 0}, "results": []}]
        discover.search("keyed search")
        self.assertEqual(self.headers.get("Authorization"), "Bearer abc-123_XYZ")
        self.assertNotIn("abc-123", self.urls[-1], "the key never goes in the URL")
        with self.assertRaises(ValueError):
            discover.set_key("bad key with spaces")
        self.assertFalse(discover.set_key("")["has_key"])
        self.assertFalse(discover._key_file().exists())


class CandidatesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.lib = Library(Path(tmp.name) / "library")
        self.lib.root.mkdir(parents=True, exist_ok=True)
        self.work = discover.work(RAW)

    def test_add_note_remove_and_dedupe(self):
        items = candidates.change(self.lib, {"action": "add", "work": self.work})
        self.assertEqual(len(items), 1)
        self.assertTrue(items[0]["candidate"])
        self.assertEqual(items[0]["note"], "")
        items = candidates.change(self.lib, {"action": "note", "key": self.work["key"], "note": " 先看第 3 节 "})
        self.assertEqual(items[0]["note"], "先看第 3 节")
        items = candidates.change(self.lib, {"action": "add", "work": {**self.work, "cited": 5}})
        self.assertEqual(len(items), 1, "adding again updates instead of duplicating")
        self.assertEqual((items[0]["note"], items[0]["cited"]), ("先看第 3 节", 5))
        self.assertEqual(candidates.change(self.lib, {"action": "remove", "key": self.work["key"]}), [])

    def test_rejects_bad_input_and_unsafe_links(self):
        with self.assertRaises(ValueError):
            candidates.change(self.lib, {"action": "add", "work": {"key": "W1"}})
        with self.assertRaises(ValueError):
            candidates.change(self.lib, {"action": "nope"})
        items = candidates.change(self.lib, {"action": "add", "work": {**self.work, "url": "javascript:alert(1)"}})
        self.assertNotIn("url", items[0])

    def test_in_library_by_doi_arxiv_or_title(self):
        folder = self.lib.root / "paper001"
        folder.mkdir()
        write_json_atomic(folder / "paper.json", {"meta": {"title_en": "Attention is all you need!", "arxiv": "1706.03762v7"}, "blocks": []})
        write_json_atomic(folder / "item.json", {"status": "reading", "tags": []})
        index = candidates.library_index(self.lib.list())
        self.assertEqual(candidates.in_library(self.work, index), "paper001")
        self.assertEqual(candidates.in_library({"title": "attention IS all you need"}, index), "paper001", "by title")
        self.assertEqual(candidates.in_library({"title": "Short"}, {"doi": {}, "arxiv": {}, "title": {"short": "x"}}), "")
        self.assertEqual(candidates.in_library({"doi": "10.1/other", "title": "Something else entirely"}, index), "")

    def test_a_broken_file_is_not_overwritten(self):
        path = self.lib.root / ".yanmo" / "candidates.json"
        path.parent.mkdir()
        path.write_text("{broken", encoding="utf-8")
        with self.assertRaises(ValueError):
            candidates.change(self.lib, {"action": "add", "work": self.work})
        self.assertEqual(path.read_text(encoding="utf-8"), "{broken")
        self.assertFalse(candidates.mark([self.work], [], self.lib.root)[0]["candidate"], "search still works")


if __name__ == "__main__":
    unittest.main()
