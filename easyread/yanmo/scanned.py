"""研墨：扫描件 PDF 检测与 MinerU 整理原文入口。

导入后的 PDF 如果几乎抽不出文字层（逐页拍的图片），且还没翻译、没有任何用户内容、
没有进行中的任务，就在文献库详情栏和阅读页轻提示用户用 MinerU 整理原文。
"""
from __future__ import annotations

from pathlib import Path

from ..app.i18n import tr
from ..library.store import DataReadError, Workspace, read_json, write_json_atomic
from . import local_only, mineru

CACHE_NAME = "yanmo-text-layer.json"
MIN_PAGE_CHARS = 20
ACTIVE_JOB_STATES = ("queued", "running", "confirm")


def _source_pdf(ws: Workspace) -> Path | None:
    try:
        pdf = ws.source_pdf
    except (ValueError, OSError, DataReadError):
        return None
    return pdf if pdf and pdf.is_file() else None


def _pdf_stamp(pdf: Path) -> str:
    st = pdf.stat()
    return f"{pdf.resolve()}:{st.st_size}:{st.st_mtime_ns}"


def _read_cache(path: Path, stamp: str, pages: int) -> dict | None:
    try:
        cached = read_json(path, None)
    except (OSError, ValueError):
        return None
    if not isinstance(cached, dict):
        return None
    if cached.get("stamp") != stamp or cached.get("pages") != pages:
        return None
    with_text = cached.get("with_text")
    if not isinstance(with_text, int) or isinstance(with_text, bool) or not (0 <= with_text <= pages):
        return None
    return {"pages": pages, "with_text": with_text}


def text_layer(ws: Workspace, *, paper: dict | None = None) -> dict | None:
    """统计 extract/page-NNN.txt 里有文字层的页数，并缓存在 extract/yanmo-text-layer.json。"""
    if paper is None:
        paper = ws.load("paper") or {}
    if not isinstance(paper, dict):
        return None
    meta = paper.get("meta") if isinstance(paper.get("meta"), dict) else {}
    if meta.get("source_type") == "web":
        return None
    n = meta.get("page_count")
    if not isinstance(n, int) or isinstance(n, bool) or n <= 0:
        return None
    pdf = _source_pdf(ws)
    if pdf is None:
        return None
    try:
        stamp = _pdf_stamp(pdf)
    except OSError:
        return None

    extract_dir = ws.root / "extract"
    cache_path = extract_dir / CACHE_NAME
    cached = _read_cache(cache_path, stamp, n)
    if cached is not None:
        return cached

    if not extract_dir.is_dir():
        return None
    page_files = [extract_dir / f"page-{i:03d}.txt" for i in range(1, n + 1)]
    if any(not p.is_file() for p in page_files):
        return None

    with_text = 0
    try:
        for path in page_files:
            text = path.read_text(encoding="utf-8", errors="replace")
            if len("".join(text.split())) >= MIN_PAGE_CHARS:
                with_text += 1
    except OSError:
        return None

    try:
        write_json_atomic(cache_path, {"stamp": stamp, "pages": n, "with_text": with_text})
    except OSError:
        pass
    return {"pages": n, "with_text": with_text}


def is_scanned(stats: dict | None) -> bool:
    """有文字页数不超过总页数的 10% 就算扫描件（允许封面一页有字）；总页数为 0 不算。"""
    if not isinstance(stats, dict):
        return False
    pages = stats.get("pages")
    with_text = stats.get("with_text")
    if not isinstance(pages, int) or isinstance(pages, bool) or pages <= 0:
        return False
    if not isinstance(with_text, int) or isinstance(with_text, bool) or with_text < 0:
        return False
    return with_text * 10 <= pages


def _has_user_content(reader: dict | None, disc: dict | None) -> bool:
    """检查用户是否已有划线、笔记、手写、贴纸、改过的译文、论文笔记或页边讨论。"""
    reader = reader if isinstance(reader, dict) else {}
    disc = disc if isinstance(disc, dict) else {}
    for name in ("notes", "ink", "stickers"):
        table = reader.get(name)
        if isinstance(table, dict) and any(isinstance(v, dict) and not v.get("deleted") for v in table.values()):
            return True
    edits = reader.get("edits")
    if isinstance(edits, dict) and any(
        isinstance(v, dict) and not v.get("reverted") and v.get("zh") is not None for v in edits.values()
    ):
        return True
    pnote = reader.get("paper_note")
    if isinstance(pnote, dict) and str(pnote.get("body") or "").strip():
        return True
    entries = disc.get("entries")
    if isinstance(entries, list) and any(isinstance(e, dict) for e in entries):
        return True
    return False


def _hint_reason(
    ws: Workspace,
    *,
    paper: dict | None = None,
    reader: dict | None = None,
    disc: dict | None = None,
    job: dict | None = None,
) -> str | None:
    """返回不能提示/整理的原因；全部条件满足时返回 None。"""
    if paper is None:
        paper = ws.load("paper") or {}
    if not isinstance(paper, dict):
        return tr("没有找到论文数据")
    meta = paper.get("meta") if isinstance(paper.get("meta"), dict) else {}
    if meta.get("source_type") == "web":
        return tr("网页文章不需要按扫描件整理")
    tl = paper.get("translation") if isinstance(paper.get("translation"), dict) else {}
    if tl.get("done_pages") or tl.get("en_pages"):  # 整理原文的页记在 en_pages：MinerU 整理完以后不再提示
        return tr("这篇论文已经有整理好的原文或译文，不能直接覆盖")
    if job is None:
        job = ws.load("job") or {}
    if isinstance(job, dict) and job.get("state") in ACTIVE_JOB_STATES:
        return tr("这篇论文已有任务在排队、运行或等待确认")
    if reader is None:
        reader = ws.load("reader") or {}
    if disc is None:
        disc = ws.load("discussion") or {}
    if _has_user_content(reader, disc):
        return tr("这篇论文已有笔记、划线、手写或讨论，不能直接重新整理")
    if _source_pdf(ws) is None:
        return tr("找不到原 PDF 文件")
    stats = text_layer(ws, paper=paper)
    if stats is None:
        return tr("原页文字尚未准备完成，请稍后再试")
    if not is_scanned(stats):
        return tr("这篇 PDF 已有文字层，不是扫描件")
    return None


def hint(ws: Workspace) -> bool:
    """这篇论文是否应显示扫描件轻提示（且允许用 MinerU 重新整理原文）。"""
    try:
        return _hint_reason(ws) is None
    except (DataReadError, OSError):
        return False


def summary_hint(ws: Workspace, paper: dict, reader: dict, disc: dict, job: dict) -> bool:
    """给文献库 summary() 用的廉价入口：复用已读数据，只读缓存，任何异常返回 False。"""
    try:
        return _hint_reason(ws, paper=paper, reader=reader, disc=disc, job=job) is None
    except Exception:  # noqa: BLE001
        return False


def _ready_status(ws: Workspace) -> tuple[bool, str]:
    try:
        settings = mineru.load_settings()
    except (DataReadError, OSError):
        return False, tr("读取 MinerU 设置失败")
    if not settings.get("enabled"):
        return False, tr("还没有在设置里开启 MinerU PDF 解析")
    services = [s for s in settings.get("services") or [] if isinstance(s, dict) and s.get("url")]
    if local_only.paper_local(ws):
        services = [s for s in services if s.get("local") is True]
        if not services:
            return False, tr("这篇论文仅用本地服务，还没有勾选“本地”的 MinerU 服务")
    if not services:
        return False, tr("还没有配置可用的 MinerU 服务地址")
    return True, ""


def ready(ws: Workspace) -> bool:
    """MinerU 已开启且至少有一个可用于这篇论文的服务（仅本地论文只算勾选本地的服务）。"""
    return _ready_status(ws)[0]


def status(ws: Workspace) -> dict:
    """GET /api/yanmo/mineru/scan 返回的状态。"""
    return {"hint": hint(ws), "ready": ready(ws)}


def start(ws: Workspace, jobs) -> dict:
    """POST /api/yanmo/mineru/scan：复查 hint 和 ready 后，对全部页排一个整理原文任务。"""
    try:
        reason = _hint_reason(ws)
    except DataReadError:
        raise ValueError(tr("无法读取论文数据")) from None
    if reason:
        raise ValueError(reason)
    ok, why = _ready_status(ws)
    if not ok:
        raise ValueError(why)
    paper = ws.load("paper") or {}
    n = (paper.get("meta") or {}).get("page_count")
    if not isinstance(n, int) or isinstance(n, bool) or n <= 0:
        raise ValueError(tr("原页文字尚未准备完成，请稍后再试"))
    jobs.enqueue(ws, pages=list(range(1, n + 1)), translate_after=True, scope="all", read=True)
    return {"ok": True}
