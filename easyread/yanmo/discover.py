"""研墨：找论文（科研看板的“查找论文”，参照 PaperRead 的研究探索重写）。

只把用户自己输入的搜索词（或 DOI、arXiv 编号）发出去，不发文献库里的任何内容。请求头只写软件名，不带邮箱。

先问 OpenAlex（公开的学术数据库，带开放获取标记和引用数）。OpenAlex 不填 Key 时，同一网络出口的人共用一份很小的
每日免费额度（UTC 零点重置），用完就回 429；用户可以自己去 openalex.org 免费申请 Key 填进来，Key 只存在本机
（应用配置旁边的 yanmo-openalex.json，不放文献库、不进 /api/config）。
OpenAlex 用不了（额度用完、Key 不对、连不上）时改用 Crossref 搜（不要 Key，但分不出能不能免费下载、arXiv 预印本收得少），
arXiv 编号改问 arXiv。页面上会说明这次的结果来自哪里。
同样的请求 10 分钟内直接用上次的结果；两次请求之间至少隔 0.15 秒。
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from ..app import config
from ..app.i18n import tr
from ..server import http

OPENALEX = "https://api.openalex.org"
CROSSREF = "https://api.crossref.org"
PER_PAGE = 20
CACHE_SECONDS = 600
UA = "YanMo/1 (paper reader)"
_FIELDS = ("id,doi,title,authorships,publication_year,primary_location,best_oa_location,locations,"
           "open_access,cited_by_count,abstract_inverted_index")
_SORTS = {"relevance": "relevance_score:desc", "date": "publication_date:desc", "cited": "cited_by_count:desc"}
_CR_SORTS = {"date": "published", "cited": "is-referenced-by-count"}
_ARXIV = re.compile(r"(?:arxiv:\s*|https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/)?(\d{4}\.\d{4,5})(v\d+)?(?:\.pdf)?", re.I)
_DOI = re.compile(r"(?:doi:\s*|https?://(?:dx\.)?doi\.org/)?(10\.\d{4,9}/\S+)", re.I)

_lock = threading.Lock()
_last = 0.0
_cache: dict[str, tuple[float, object]] = {}
_openalex_off = {"until": 0.0, "why": ""}  # 额度用完后先不再问 OpenAlex，免得每次都白等


class _Unavailable(Exception):
    """OpenAlex 这次用不了，改用 Crossref。why：budget / key / down。"""

    def __init__(self, why: str):
        super().__init__(why)
        self.why = why


# ---------- OpenAlex Key（只存本机） ----------
def _key_file() -> Path:
    return config.CONFIG_PATH.with_name("yanmo-openalex.json")


def _key() -> str:
    try:
        data = json.loads(_key_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ""
    key = data.get("api_key") if isinstance(data, dict) else ""
    return key.strip() if isinstance(key, str) else ""


def key_status() -> dict:
    key = _key()
    return {"has_key": bool(key), "hint": ("••••" + key[-4:]) if key else ""}


def set_key(key) -> dict:
    """填 Key（空字符串表示删掉）。"""
    key = (key or "").strip() if isinstance(key, str) else None
    if key is None or len(key) > 200 or (key and not re.fullmatch(r"[\w\-.]+", key)):
        raise ValueError(tr("OpenAlex Key 的格式不对"))
    path = _key_file()
    if key:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps({"api_key": key}), encoding="utf-8")
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    else:
        path.unlink(missing_ok=True)
    _openalex_off.update(until=0.0, why="")
    _cache.clear()
    return key_status()


# ---------- 请求 ----------
def _fetch(url: str, headers: dict) -> bytes:
    global _last
    with _lock:
        wait = 0.15 - (time.monotonic() - _last)
        if wait > 0:
            time.sleep(wait)
        _last = time.monotonic()
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json", **headers})
    with http.urlopen(request, timeout=15) as response:
        return response.read()


def _cached(url: str):
    hit = _cache.get(url)
    return hit[1] if hit and time.monotonic() - hit[0] < CACHE_SECONDS else None


def _remember(url: str, data):
    if len(_cache) > 200:
        _cache.clear()
    _cache[url] = (time.monotonic(), data)
    return data


def _openalex(path: str, params: dict) -> dict:
    """问 OpenAlex。找不到（404）返回 {}；用不了抛 _Unavailable；查询本身不对抛 ValueError。"""
    url = OPENALEX + path + "?" + urllib.parse.urlencode(params)
    hit = _cached(url)
    if hit is not None:
        return hit
    if time.monotonic() < _openalex_off["until"]:
        raise _Unavailable(_openalex_off["why"])
    key = _key()
    headers = {"Authorization": "Bearer " + key} if key else {}
    for attempt in range(2):
        try:
            return _remember(url, json.loads(_fetch(url, headers).decode("utf-8")))
        except urllib.error.HTTPError as e:
            try:
                text = e.read().decode("utf-8", "replace") if e.code == 429 else ""
            except OSError:
                text = ""
            finally:
                e.close()
            if e.code == 404:
                return _remember(url, {})
            if e.code in (401, 403):
                raise _Unavailable("key") from None
            if e.code == 429:
                try:
                    body = json.loads(text)
                except ValueError:
                    body = {}
                body = body if isinstance(body, dict) else {}
                if body.get("reason") == "daily_budget" or attempt:
                    retry = body.get("retryAfter")
                    _openalex_off.update(until=time.monotonic() + min(retry if isinstance(retry, int) else 600, 3600), why="budget")
                    raise _Unavailable("budget") from None
                time.sleep(1)
                continue
            if e.code >= 500:
                if attempt == 0:
                    time.sleep(1)
                    continue
                raise _Unavailable("down") from None
            raise ValueError(tr("OpenAlex 拒绝了这次查询（{code}）", code=e.code)) from None
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            if attempt == 0:
                time.sleep(0.5)
                continue
            raise _Unavailable("down") from None
    raise _Unavailable("down")


def _crossref(path: str, params: dict | None = None) -> dict:
    url = CROSSREF + path + ("?" + urllib.parse.urlencode(params) if params else "")
    hit = _cached(url)
    if hit is not None:
        return hit
    for attempt in range(2):
        try:
            return _remember(url, json.loads(_fetch(url, {}).decode("utf-8")))
        except urllib.error.HTTPError as e:
            e.close()
            if e.code == 404:
                return _remember(url, {})
            if (e.code == 429 or e.code >= 500) and attempt == 0:
                time.sleep(1)
                continue
            raise ValueError(tr("OpenAlex 和 Crossref 现在都查不了（{code}），过一会儿再试", code=e.code)) from None
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            if attempt == 0:
                time.sleep(0.5)
                continue
            raise ValueError(tr("连不上 OpenAlex 和 Crossref，检查网络后再试")) from None
    raise ValueError(tr("连不上 OpenAlex 和 Crossref，检查网络后再试"))


# ---------- 整理成统一的字段 ----------
def _key_of(doi: str, arxiv: str, other: str) -> str:
    """候选清单用的编号：有 DOI 用 DOI，其次 arXiv 编号；从哪里搜到的同一篇都对得上。"""
    if doi:
        return "doi:" + doi.lower()
    if arxiv:
        return "arxiv:" + arxiv
    return other


def _abstract(index) -> str:
    """OpenAlex 的摘要是“词 -> 位置”的倒排表，拼回原文。"""
    if not isinstance(index, dict):
        return ""
    words = {}
    for word, positions in index.items():
        for pos in positions if isinstance(positions, list) else []:
            if isinstance(pos, int):
                words[pos] = word
    return " ".join(words[k] for k in sorted(words))[:3000]


def work(raw: dict) -> dict:
    """OpenAlex 的一条论文 -> 页面和候选清单用的字段。"""
    locations = [x for x in raw.get("locations") or [] if isinstance(x, dict)]
    best = raw.get("best_oa_location") or {}
    primary = raw.get("primary_location") or {}
    pdf = best.get("pdf_url") or next((x.get("pdf_url") for x in locations if x.get("pdf_url")), "") or ""
    doi = re.sub(r"^https?://doi\.org/", "", raw.get("doi") or "", flags=re.I)
    arxiv = ""
    for x in locations:
        m = re.search(r"arxiv\.org/(?:abs|pdf)/(\d{4}\.\d{4,5})", (x.get("landing_page_url") or "") + " " + (x.get("pdf_url") or ""), re.I)
        if m:
            arxiv = m.group(1)
            break
    if not arxiv:
        m = re.fullmatch(r"10\.48550/arxiv\.(\d{4}\.\d{4,5})", doi, re.I)
        arxiv = m.group(1) if m else ""
    authors = [((a.get("author") or {}).get("display_name") or "") for a in raw.get("authorships") or [] if isinstance(a, dict)]
    oid = str(raw.get("id") or "").rstrip("/").split("/")[-1]
    return {
        "key": _key_of(doi, arxiv, "openalex:" + oid),
        "openalex": oid,
        "title": raw.get("title") or "",
        "authors": ", ".join(a for a in authors if a)[:1000],
        "year": raw.get("publication_year") or "",
        "venue": (primary.get("source") or {}).get("display_name") or (best.get("source") or {}).get("display_name") or "",
        "doi": doi,
        "arxiv": arxiv,
        "url": primary.get("landing_page_url") or (("https://doi.org/" + doi) if doi else "") or str(raw.get("id") or ""),
        "pdf_url": pdf,
        "is_oa": bool((raw.get("open_access") or {}).get("is_oa")),
        "cited": raw.get("cited_by_count") or 0,
        "abstract": _abstract(raw.get("abstract_inverted_index")),
    }


def crossref_work(raw: dict) -> dict:
    """Crossref 的一条论文 -> 同样的字段。Crossref 分不出能不能免费下载，is_oa 留空（None）。"""
    doi = raw.get("DOI") or ""
    authors = [" ".join(x for x in (a.get("given"), a.get("family")) if x) or a.get("name") or ""
               for a in raw.get("author") or [] if isinstance(a, dict)]
    year = ""
    for k in ("issued", "published", "published-print", "published-online"):
        parts = ((raw.get(k) or {}).get("date-parts") or [[None]])[0]
        if parts and isinstance(parts[0], int):
            year = parts[0]
            break
    abstract = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", raw.get("abstract") or "")).strip()
    abstract = re.sub(r"^Abstract\s+", "", abstract)
    return {
        "key": _key_of(doi, "", "crossref:" + doi),
        "openalex": "",
        "title": " ".join((raw.get("title") or [""])[0].split()),
        "authors": ", ".join(a for a in authors if a)[:1000],
        "year": year,
        "venue": (raw.get("container-title") or [""])[0],
        "doi": doi,
        "arxiv": "",
        "url": ("https://doi.org/" + doi) if doi else "",
        "pdf_url": "",
        "is_oa": None,
        "cited": raw.get("is-referenced-by-count") or 0,
        "abstract": abstract[:3000],
    }


def _arxiv_work(aid: str) -> dict | None:
    from ..pdf import sources
    meta = sources.arxiv_meta(aid)
    if not meta.get("title_en"):
        return None
    doi = meta.get("doi") or ""
    return {"key": _key_of(doi, aid, ""), "openalex": "", "title": meta["title_en"], "authors": meta.get("authors", ""),
            "year": int(meta["year"]) if str(meta.get("year", "")).isdigit() else "", "venue": "arXiv", "doi": doi, "arxiv": aid,
            "url": meta.get("url", ""), "pdf_url": f"https://arxiv.org/pdf/{aid}", "is_oa": True, "cited": None,
            "abstract": (meta.get("abstract_en") or "")[:3000]}


# ---------- 查找 ----------
def _notice(why: str, oa: bool = False) -> str:
    text = {
        "budget": tr("OpenAlex 今天的免费额度用完了（不填 Key 时同一网络的人共用，UTC 零点重置），这次结果来自 Crossref。去 openalex.org 免费申请一个 Key 填进来，就能接着用 OpenAlex。") if not _key() else
                  tr("这个 OpenAlex Key 今天的额度用完了，这次结果来自 Crossref。"),
        "key": tr("OpenAlex 不认这个 Key，这次结果来自 Crossref。检查 Key 是否填对、邮件里的确认链接是否点过。"),
        "down": tr("OpenAlex 暂时连不上，这次结果来自 Crossref。"),
    }.get(why, "")
    if oa:
        text += tr("Crossref 分不出哪些能免费下载，“只要能免费下载的”这次没起作用。")
    return text


def _exact(q: str) -> dict | None:
    """输入的是 DOI 或 arXiv 编号就直接取那一篇。arXiv 的论文在 OpenAlex 里有 10.48550/arXiv.编号 的 DOI。"""
    m = _ARXIV.fullmatch(q)
    aid = m.group(1) if m else ""
    doi = ("10.48550/arXiv." + aid) if aid else ""
    if not doi:
        m = _DOI.fullmatch(q)
        doi = m.group(1).rstrip(".,;") if m else ""
    if not doi:
        return None
    one = lambda w, source, notice="", why="": {"results": [w] if w else [], "total": 1 if w else 0, "page": 1,  # noqa: E731
                                                "exact": True, "source": source, "notice": notice, "why": why}
    try:
        raw = _openalex("/works/doi:" + urllib.parse.quote(doi, safe="/"), {"select": _FIELDS})
        return one(work(raw) if raw else None, "openalex")
    except _Unavailable as e:
        notice = _notice(e.why).replace("Crossref", "arXiv") if aid else _notice(e.why)
        if aid:
            return one(_arxiv_work(aid), "arxiv", notice, e.why)
        raw = (_crossref("/works/" + urllib.parse.quote(doi, safe="/")) or {}).get("message")
        return one(crossref_work(raw) if isinstance(raw, dict) else None, "crossref", notice, e.why)


def search(q: str, year_from="", year_to="", oa=False, sort="relevance", page=1) -> dict:
    q = (q or "").strip()[:300]
    if not q:
        raise ValueError(tr("输入主题、论文标题或作者名"))
    exact = _exact(q)
    if exact is not None:
        return exact
    years = []
    for v in (year_from, year_to):
        v = str(v or "").strip()
        if v and not (re.fullmatch(r"\d{4}", v) and 1800 <= int(v) <= 2100):
            raise ValueError(tr("年份要写成 1800 到 2100 之间的四位数"))
        years.append(v)
    if years[0] and years[1] and years[0] > years[1]:
        raise ValueError(tr("起始年份不能晚于结束年份"))
    try:
        page = max(1, min(50, int(page or 1)))
    except (TypeError, ValueError):
        page = 1
    filters = []
    if years[0]:
        filters.append(f"from_publication_date:{years[0]}-01-01")
    if years[1]:
        filters.append(f"to_publication_date:{years[1]}-12-31")
    if oa:
        filters.append("is_oa:true")
    params = {"search": q, "per-page": PER_PAGE, "page": page, "select": _FIELDS, "sort": _SORTS.get(sort, _SORTS["relevance"])}
    if filters:
        params["filter"] = ",".join(filters)
    try:
        data = _openalex("/works", params)
        results = [work(r) for r in data.get("results") or [] if isinstance(r, dict)]
        return {"results": results, "total": (data.get("meta") or {}).get("count") or len(results), "page": page,
                "source": "openalex", "notice": "", "why": ""}
    except _Unavailable as e:
        why = e.why
    # Crossref：只要论文类的条目（不要图表、章节里的小节这些）
    cr_filters = ["type:journal-article", "type:proceedings-article", "type:posted-content"]
    if years[0]:
        cr_filters.append(f"from-pub-date:{years[0]}-01-01")
    if years[1]:
        cr_filters.append(f"until-pub-date:{years[1]}-12-31")
    params = {"query.bibliographic": q, "rows": PER_PAGE, "offset": (page - 1) * PER_PAGE, "filter": ",".join(cr_filters),
              "select": "DOI,title,author,issued,published,container-title,is-referenced-by-count,abstract"}
    if sort in _CR_SORTS:
        params.update(sort=_CR_SORTS[sort], order="desc")
    msg = (_crossref("/works", params) or {}).get("message") or {}
    results = [crossref_work(r) for r in msg.get("items") or [] if isinstance(r, dict) and r.get("title")]
    return {"results": results, "total": msg.get("total-results") or len(results), "page": page, "source": "crossref",
            "notice": _notice(why, oa), "why": why}
