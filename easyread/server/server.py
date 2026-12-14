"""本地服务：只监听 127.0.0.1。文献库页、阅读页、数据接口、导入、后台任务。"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import sys
import threading

from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

from .. import __version__
from ..chat import answer_styles, chat, chat_models, chat_store, notehelp
from ..pdf import figures, pdfwork
from ..app import cli_models, config, i18n, open_link, prefs, updates
from ..engines import detect, engines, usage
from ..translate import langs
from ..library import citations, trash
from . import citation_import, settings_api, library_api, jobs_api, paper_api, wsock
from .babeldoc_api import BabelDocJobs
from ..app.log import log, tail
from ..bulk import api as bulk_api
from ..bulk.folder_watch import FolderWatch
from .jobs import Jobs
from ..library.library import Library, sha256_bytes
from ..app.i18n import tr
from ..library.store import now_iso
from ..library.reader_files import prepare_later as _prepare_later

WEB = config.WEB
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("text/javascript", ".js")
MAX_UPLOAD = 200 * 1024 * 1024


def _safe(base: Path, rel: str) -> Path | None:
    target = (base / rel).resolve()
    return target if target.is_relative_to(base.resolve()) and target.is_file() else None


def _yanmo_research():  # 研墨：科研看板（用到时再导入）
    from ..yanmo import research
    return research


class App:
    def __init__(self, cfg: dict):
        self.lib = Library(config.library_dir(cfg))
        self.jobs = Jobs(self.lib)
        self.babeldoc = BabelDocJobs()
        self.token = os.urandom(12).hex()
        self.location = library_api.LibraryLocation(self)
        self.folder_watch = FolderWatch(self)
        self.presence = None  # presence.Presence，serve() 里设


class Handler(BaseHTTPRequestHandler):
    app: App
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if args and str(args[1]).startswith(("4", "5")):
            sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    # ---------- 输出 ----------
    def _send(self, code: int, body: bytes, ctype: str, cache: bool = False):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=86400" if cache else "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code: int, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _file(self, path: Path | None, cache=False, ctype=None):
        if not path:
            return self._json(404, {"error": "not found"})
        ctype = ctype or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        self._send(200, path.read_bytes(), ctype, cache)

    def _redirect(self, location: str):
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def _page(self, path: Path):
        self._send(200, i18n.inject(path.read_text(encoding="utf-8")).encode("utf-8"), "text/html; charset=utf-8")

    def _download(self, body: bytes, filename: str, ctype: str):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Disposition", f"attachment; filename=\"export.html\"; filename*=UTF-8''{quote(filename)}")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _chat(self, ws, body):
        from .chat_handler import handle
        return handle(self, ws, body)

    def _body(self) -> bytes:
        n = int(self.headers.get("Content-Length", "0"))
        if n > MAX_UPLOAD:
            raise ValueError(tr("文件太大"))
        return self.rfile.read(n) if n else b""

    def _import_result(self, ws, fresh, translate_after, scope, read=False, model="", target="", translation_extra="", citation=None, category="", interactive=False):
        fw = getattr(self.app, "folder_watch", None)
        added_cat = fw.apply_import_category(ws, category) if fw else False
        # A failed first preparation still leaves a library entry. Re-importing
        # that PDF must retry preparation instead of silently skipping it.
        paper = ws.load("paper") or {}
        job = ws.load("job") or {}
        active = job.get("state") in ("queued", "running")
        queued = fresh or (not paper.get("meta", {}).get("pages") and not active)
        if not queued and added_cat and translate_after and not read and fw and fw.maybe_translate_joined(ws, [category]):
            return self._json(200, {"id": ws.id, "new": fresh, "queued": True})
        translation = None
        if citation and translate_after:
            translation = citation_import.translation_state(paper, job)
            queued = translation == "queued"
        elif interactive and translate_after and not read and not active:
            # 已导入的互动网页可能只保存了原文，勾选翻译时仍需排队。
            queued = queued or bool((paper.get("translation") or {}).get("en_pages"))
        skipped_lang = None
        if queued:
            is_web = paper.get("meta", {}).get("source_type") == "web"
            if is_web and translate_after and not read:  # 研墨：网页导入已有正文，原文已是目标语言就不翻译
                from ..translate import translate as _translate
                from ..yanmo import source_lang
                skipped, src, note = source_lang.skip_if_same(ws, target)
                if skipped:
                    skipped_lang = src
                    queued = False
                    try:
                        _translate.journal(ws, note)
                    except OSError:
                        pass
                    ws.update("job", lambda j: j.update(
                        type="prepare", state="done", message=note, translate=False, read=False,
                        skipped="same_language", source_lang=src, done=0, total=0, error="", failed={}, updated=now_iso()))
            if queued:
                if translate_after and not read:
                    langs.remember(ws, target)  # 导入框里选的译文语言
                if is_web:
                    scope = "all"
                self.app.jobs.enqueue(ws, translate_after=translate_after, scope=scope, read=read, model=model,
                                      translation_extra=translation_extra,
                                      **({"from_import": True} if translate_after and not read else {}))  # 研墨：只有导入并翻译时才要判断原文语言
        result = {"id": ws.id, "new": fresh, "queued": queued}
        if skipped_lang:  # 研墨：告诉前端原文已是目标语言、没排翻译
            result["skipped"] = "same_language"
            result["source_lang"] = skipped_lang
        if translation:
            result["translation"] = translation
        if citation:
            try:
                citations.link_reference(self.app.lib, citation[0], citation[1], citation[2], ws.id)
            except (ValueError, OSError) as e:
                result["citation_error"] = str(e)
        return self._json(200, result)

    # ---------- GET ----------
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            with self.app.location.request(self.command, self.path):
                self._get()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            # Back/close/timeout can cancel a read after headers are sent. The
            # client is gone; a second error response only raises again.
            self.close_connection = True
        except ValueError as e:
            self._json(409, {"error": str(e), "library_status": self.app.location.status})
        except Exception as e:  # noqa: BLE001
            log.exception("请求出错 %s", self.path)
            self._json(500, {"error": f"{type(e).__name__}: {e}"})

    def _get(self):
        url = urlparse(self.path)
        path = unquote(url.path)
        app, lib = self.app, self.app.lib
        if path in ("/", "/index.html"):
            return self._page(WEB / "library.html")
        if path in ("/babeldoc", "/web/babeldoc.html"):
            return self._redirect("/")
        if path == "/web/tabs.html":
            return self._page(WEB / "tabs.html")
        if path.startswith("/read/"):
            return self._page(WEB / "reader.html")
        if path == "/research":  # 研墨：科研看板
            return self._page(WEB / "research.html")
        if path == "/open":  # 外部工具打开指定论文/段落；桌面版的 yanmo://open 也转到这里
            return self._redirect(open_link.target(lib, parse_qs(url.query)))
        if path == "/api/version":
            return self._json(200, open_link.version())
        if path.startswith("/web/"):
            return self._file(_safe(WEB, path[5:]), cache=path.startswith("/web/vendor/"))
        if path == "/api/presence" and wsock.is_upgrade(self.headers):
            return self._presence()
        location = library_api.get(app, path)
        if location is not None:
            return self._json(200, location)
        if path in bulk_api.GET:
            return self._json(200, bulk_api.get(app, path))
        if path == "/api/library":
            cfg = config.load()
            return self._json(200, {"items": lib.list(), "projects": app.folder_watch.projects(), "token": app.token, "jobs": app.jobs.small_status(),
                                    "library_status": app.location.status, "other_device": app.location.marker.other_device(),
                                    "engine": cfg.get("engine"), "engine_label": cli_models.engine_label(cfg),
                                    "import_after": cfg.get("import_after", "none"),  # 研墨：导入后默认动作
                                    "first_run": config.is_first_run(), "version": __version__, "trash": len(trash.items(lib.root)),
                                    "statuses": _yanmo_research().statuses(lib.root)})  # 研墨：阅读状态（科研看板的列）
        if path == "/api/update":  # 有没有新版本（一天最多问一次 GitHub）
            return self._json(200, updates.check(force=parse_qs(url.query).get("force") == ["1"]))
        if path == "/api/trash":
            return self._json(200, {"items": trash.items(lib.root)})
        if path == "/api/config":
            return self._json(200, {"config": config.public(config.load()), "presets": config.PRESETS, "groups": config.PRESET_GROUPS})
        if path == "/api/engines":
            cfg = config.load()
            query = parse_qs(url.query)
            fresh = query.get("fresh") == ["1"]
            found = detect.detect(cfg, fresh=fresh)
            options = cfg["codex"] if fresh or query.get("catalog") == ["1"] else None
            return self._json(200, {"found": found, "sources": detect.cli_sources(found), "ready": detect.ready(cfg, found), "engine": cfg.get("engine"), "models": cli_models.listing(options, fresh)})
        if path == "/api/fonts":
            from ..app import fonts
            return self._json(200, {"fonts": fonts.list_families(fresh=parse_qs(url.query).get("fresh") == ["1"])})
        if path == "/api/prefs":
            return self._json(200, prefs.load())
        if path == "/api/chat/models":
            return self._json(200, chat_models.listing(config.load()))
        if path == "/api/yanmo/local-only":  # 研墨：仅本地模型的标记
            from ..yanmo import local_only
            return self._json(200, local_only.status(lib, config.load()))
        if path == "/api/yanmo/discover":  # 研墨：在 OpenAlex 找论文（只发搜索词）
            from ..yanmo import candidates, discover
            q = {k: v[0] for k, v in parse_qs(url.query).items()}
            try:
                found = discover.search(q.get("q", ""), q.get("year_from", ""), q.get("year_to", ""), q.get("oa") == "1", q.get("sort", ""), q.get("page", 1))
            except ValueError as e:
                return self._json(400, {"error": str(e)})
            found["results"] = candidates.mark(found["results"], lib.list(), lib.root)
            return self._json(200, {**found, "key": discover.key_status()})
        if path == "/api/yanmo/discover/key":  # 研墨：OpenAlex Key 填了没有（只给后四位）
            from ..yanmo import discover
            return self._json(200, discover.key_status())
        if path == "/api/yanmo/candidates":  # 研墨：候选清单
            from ..yanmo import candidates
            return self._json(200, {"items": candidates.listing(lib)})
        if path == "/api/yanmo/paths":  # 研墨：阅读路径（列表，或 ?id= 取一份）
            from ..yanmo import paths
            pid = parse_qs(url.query).get("id", [""])[0]
            try:
                return self._json(200, paths.get(lib, pid) if pid else {"paths": paths.listing(lib)})
            except ValueError as e:
                return self._json(404, {"error": str(e)})
        if path == "/api/yanmo/obsidian":  # 研墨：导出到 Obsidian 的设置和 Vault 状态
            from ..yanmo import obsidian
            return self._json(200, obsidian.public(lib))
        if path == "/api/yanmo/mineru":  # 研墨：MinerU 解析设置、本机服务与安装状态
            from ..yanmo import mineru, mineru_install, mineru_local
            return self._json(200, {"settings": mineru.public_settings(), "local": mineru_local.status(), "install": mineru_install.status()})
        if path == "/api/yanmo/mineru/install":  # 研墨：轮询本机 MinerU 一键安装状态
            from ..yanmo import mineru_install, mineru_local
            return self._json(200, {"install": mineru_install.status(), "local": mineru_local.status()})
        if path == "/api/yanmo/image-text":  # 研墨：网页文章图中文字的状态（几张图、要不要提示、MinerU 能不能用）
            from ..yanmo import image_text
            ws = lib.ws(parse_qs(url.query).get("id", [""])[0])
            if not ws:
                return self._json(404, {"error": tr("没有这篇论文")})
            return self._json(200, image_text.status(ws))
        if path == "/api/yanmo/mineru/scan":  # 研墨：扫描件提示状态与 MinerU 可用性
            from ..yanmo import scanned
            ws = lib.ws(parse_qs(url.query).get("id", [""])[0])
            if not ws:
                return self._json(404, {"error": tr("没有这篇论文")})
            return self._json(200, scanned.status(ws))
        if path == "/api/yanmo/web/settings":  # 研墨：网页文章的设置（FxTwitter 开关，默认关）
            from ..yanmo import web_x
            return self._json(200, web_x.settings())
        if path in ("/api/yanmo/compare", "/api/yanmo/compare/papers"):  # 研墨：跨论文比较（列表、?id= 取一份、能选的论文）
            from ..yanmo import compare
            if path.endswith("/papers"):
                return self._json(200, {"papers": compare.papers(lib)})
            cid = parse_qs(url.query).get("id", [""])[0]
            try:
                return self._json(200, compare.get(lib, cid) if cid else {"comparisons": compare.listing(lib)})
            except ValueError as e:
                return self._json(404, {"error": str(e)})
        if path == "/api/yanmo/ask":  # 研墨：问文献库（对话列表，或 ?id= 取一个对话）
            from ..yanmo import ask
            tid = parse_qs(url.query).get("id", [""])[0]
            try:
                return self._json(200, ask.get(lib, tid) if tid else {"threads": ask.listing(lib)})
            except ValueError as e:
                return self._json(404, {"error": str(e)})
        if path == "/api/yanmo/tasks":  # 研墨：任务监控（顶栏的“任务”按钮）
            from ..yanmo import tasks
            return self._json(200, tasks.overview(lib, app.jobs))
        if path == "/api/agy/usage":  # 研墨：Antigravity 额度
            from ..yanmo import agy_models
            return self._json(200, agy_models.usage(config.load(), fresh=parse_qs(url.query).get("fresh") == ["1"]))
        if path == "/api/log":
            return self._json(200, {"text": tail(config.LOG_PATH, 200), "path": str(config.LOG_PATH)})
        if path == "/api/jobs":
            return self._json(200, {"jobs": app.jobs.small_status(parse_qs(url.query).get("pid", [None])[0])})
        if path.startswith("/api/p/"):
            parts = path.split("/")  # ['', 'api', 'p', id, action, name?]
            ws = lib.ws(parts[3]) if len(parts) > 4 else None
            if not ws:
                return self._json(404, {"error": tr("没有这篇论文")})
            action = parts[4]
            if action == "babeldoc":
                if len(parts) == 5:
                    return self._json(200, app.babeldoc.status(ws))
                if len(parts) == 7:
                    return self._file(app.babeldoc.file(ws, parts[5], parts[6]), ctype="application/pdf")
            if action == "citations":
                return self._json(200, citations.graph_for(lib, ws.id))
            if action == "yanmo-analysis":  # 研墨：AI 剖析面板（深度剖析、AI 导图、运行情况、可选的模型）
                from ..yanmo import analysis
                return self._json(200, analysis.panel(ws, config.load()))
            if action == "yanmo-marks":  # 研墨：智能划线（待确认的划线、运行情况、各强度要调用几次）
                from ..yanmo import marks
                return self._json(200, marks.panel(ws, config.load()))
            if action == "yanmo-convert" and len(parts) == 5:  # 研墨：最近一次简繁转换的可还原备份
                from ..yanmo import zhconv
                return self._json(200, {"backup": zhconv.latest_backup(ws)})
            if action == "state":
                opened = {"last_opened": now_iso()}
                if (ws.load("item") or {}).get("status", "unread") == "unread":  # 打开过就算在读
                    opened["status"] = "reading"
                if app.location.status == "idle":
                    ws.patch_item(opened)
                    from ..yanmo import web_x  # 研墨：X 帖子记下评论区从哪段开始（阅读页“隐藏评论”）
                    web_x.backfill_comments(ws)
                # Take versions before reading content: concurrent preparation
                # can then trigger a later poll, never tag old data as current.
                versions = ws.versions()
                cfg = config.load()
                state = {**{n: ws.load(n) for n in ("paper", "discussion", "reader", "layout", "item", "job")},
                         "versions": versions, "token": app.token, "id": ws.id, "library_status": app.location.status,
                         "engine": cfg.get("engine"), "figure_images_enabled": (cfg.get("figure_images") or {}).get("enabled") is True}
                self._json(200, state)
                # Existing layout is usable immediately. Upgrade only after the
                # response has been sent; polling picks up the new layout/crops.
                if app.location.status == "idle" and (state["job"] or {}).get("state") not in ("queued", "running"):
                    try:
                        _prepare_later(ws, app.location)
                    except Exception:  # noqa: BLE001
                        # The 200 response is already sent; do not append a 500
                        # response if migration or thread registration now fails.
                        log.exception("启动阅读页准备失败 %s", ws.root)
                return
            if action == "versions":
                return self._json(200, {**ws.versions(), "library_status": app.location.status,
                                        "figure_images_enabled": (config.load().get("figure_images") or {}).get("enabled") is True})
            if action == "chat":
                from ..yanmo import local_only  # 研墨：仅本地的论文只列本地模型
                cfg = config.load()
                return self._json(200, {"threads": chat_store.threads(ws), **local_only.chat_listing(ws, chat_models.listing(cfg), cfg), "limits": usage.latest()})
            if action == "answer-templates":
                meta = (ws.load("paper") or {}).get("meta")
                return self._json(200, {key: answer_styles.builtin_prompt(key, meta) for key in answer_styles.VALUES})
            if action == "log":
                return self._json(200, {"text": tail(ws.root / "job.log", 300)})
            if action == "export":
                if app.location.status != "idle":
                    raise app.location._error()
                from ..export.build import build
                out = build(ws, mobile=parse_qs(url.query).get("mobile") == ["1"])
                return self._download(out.read_bytes(), out.name, "text/html; charset=utf-8")
            if action == "part" and len(parts) > 5 and parts[5] in ("paper", "discussion", "reader", "layout", "job"):
                version = ws.versions()[parts[5]]
                return self._json(200, {"data": ws.load(parts[5]), "version": version})
        if path.startswith("/p/"):
            _, _, pid, rel = path.split("/", 3)
            ws = lib.ws(pid)
            if ws and rel == "source.html" and (ws.load("paper") or {}).get("meta", {}).get("source_type") == "web":
                return self._file(ws.root / "source.html", ctype="text/html; charset=utf-8")
            if ws and re.fullmatch(r"extract/page-[0-9]{3,6}\.chars\.json", rel):
                if parse_qs(url.query).get("selection") == ["2"]:
                    from ..pdf.selectable_text import page_file
                    return self._file(page_file(ws.root, ws.source_pdf, int(rel[13:-11])))
                return self._file(_safe(ws.root, rel), cache=True)
            if ws and app.location.status == "idle" and rel.startswith("pages/") and "w=" in url.query:  # 原页面板用的小一号图，第一次请求时生成
                try:
                    w = int(parse_qs(url.query)["w"][0])
                except (KeyError, IndexError, ValueError):
                    w = 1000
                variant = pdfwork.page_variant(ws.root, rel, w)
                return self._file(variant or _safe(ws.root, rel), cache=True)
            if ws and re.fullmatch(r"chat-media/[0-9a-f]{32}\.png", rel):
                return self._file(_safe(ws.root, rel), cache=True)
            if ws and (rel.split("/", 1)[0] in ("pages", "figures") or rel == "source.pdf"):
                source = ws.source_pdf if rel == "source.pdf" else _safe(ws.root, rel)
                return self._file(source if source and source.is_file() else None, cache=rel != "source.pdf",
                                  ctype="application/pdf" if rel == "source.pdf" else None)
        return self._json(404, {"error": "not found"})

    # ---------- POST ----------
    def do_POST(self):
        if self.headers.get("X-Token") != self.app.token:  # 挡住别的网页跨站写
            return self._json(403, {"error": "bad token"})
        try:
            with self.app.location.request("POST", self.path):
                self._post()
        except (ValueError, KeyError) as e:
            body = {"error": str(e)}
            if isinstance(getattr(e, "code", None), str):  # 研墨：透传错误码给前端（如网页被拦）
                body["code"] = e.code
            self._json(400, body)
        except Exception as e:  # noqa: BLE001
            log.exception("请求出错 %s", self.path)
            self._json(500, {"error": f"{type(e).__name__}: {e}"})

    def _presence(self):
        """页面开着就一直连着这条 WebSocket；断开就是页面关了（见 presence.py）。"""
        host = self.headers.get("Host") or ""
        if self.headers.get("Origin") not in (None, f"http://{host}"):  # 别的网站不能来占着
            self.close_connection = True
            return self._json(403, {"error": "bad origin"})
        p = self.app.presence
        self.app.location.enter_page()
        try:
            wsock.accept(self)
            self.close_connection = True
            wsock.hold(self)
        finally:
            if p:
                p.leave()

    def _post(self):
        url = urlparse(self.path)
        path = unquote(url.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        app, lib = self.app, self.app.lib

        if path in library_api.POST:
            return self._json(200, library_api.post(app, path, json.loads(self._body() or b"{}")))
        if path in jobs_api.POST:  # 一键停止翻译
            return self._json(200, jobs_api.post(app, path, json.loads(self._body() or b"{}")))
        if path in bulk_api.POST:  # 从 Zotero 迁移、导入文件夹
            return self._json(200, bulk_api.post(app, path, json.loads(self._body() or b"{}")))
        if path == "/api/yanmo/local-only":  # 研墨：给论文或分类打“仅本地模型”
            from ..yanmo import local_only
            return self._json(200, local_only.change(lib, config.load(), json.loads(self._body() or b"{}")))
        if path == "/api/yanmo/statuses":  # 研墨：科研看板的列
            body = json.loads(self._body() or b"{}")
            return self._json(200, {"statuses": _yanmo_research().save(lib, body.get("statuses"), body.get("moves"))})
        if path == "/api/yanmo/discover/key":  # 研墨：填或删 OpenAlex Key（只存本机）
            from ..yanmo import discover
            return self._json(200, discover.set_key(json.loads(self._body() or b"{}").get("key")))
        if path == "/api/yanmo/discover/mark":  # 研墨：从文献库导入完回来，重新对一下搜索结果哪些已在文献库、已在候选
            from ..yanmo import candidates
            works = json.loads(self._body() or b"{}").get("works")
            works = [w for w in works if isinstance(w, dict)][:1000] if isinstance(works, list) else []
            return self._json(200, {"results": candidates.mark(works, lib.list(), lib.root)})
        if path == "/api/yanmo/candidates":  # 研墨：候选清单的加入、移出、备注
            from ..yanmo import candidates
            return self._json(200, {"items": candidates.change(lib, json.loads(self._body() or b"{}"))})
        if path in ("/api/yanmo/paths", "/api/yanmo/paths/edit", "/api/yanmo/paths/cancel"):  # 研墨：生成、手动调、取消阅读路径
            from ..yanmo import paths
            body = json.loads(self._body() or b"{}")
            if path.endswith("/cancel"):
                return self._json(200, paths.cancel(lib, str(body.get("id") or "")))
            return self._json(200, paths.edit(lib, body) if path.endswith("/edit") else paths.start(lib, body))
        if path in ("/api/yanmo/obsidian", "/api/yanmo/obsidian/export", "/api/yanmo/obsidian/check", "/api/yanmo/obsidian/open"):  # 研墨：保存 Obsidian 设置；导出（dry 只看会怎样）；查 Vault 位置；在 Obsidian 里打开
            from ..yanmo import obsidian
            body = json.loads(self._body() or b"{}")
            if not isinstance(body, dict):
                raise ValueError(i18n.tr("参数不对"))
            if path.endswith("/check"):
                return self._json(200, obsidian.check(str(body.get("vault") or ""), lib))
            if path.endswith("/open"):
                return self._json(200, obsidian.open_note(lib, body))
            return self._json(200, obsidian.export(lib, body) if path.endswith("/export") else obsidian.save(lib, body))
        if path in ("/api/yanmo/mineru", "/api/yanmo/mineru/test", "/api/yanmo/mineru/local/start", "/api/yanmo/mineru/local/stop",
                    "/api/yanmo/mineru/local/install", "/api/yanmo/mineru/local/install/cancel"):  # 研墨：保存 MinerU 设置、测试服务、启停与一键安装本机服务
            from ..yanmo import mineru, mineru_install, mineru_local
            body = json.loads(self._body() or b"{}")
            if not isinstance(body, dict):
                raise ValueError(i18n.tr("参数不对"))
            if path.endswith("/test"):
                return self._json(200, mineru.probe(body.get("service")))
            if path.endswith("/local/start"):
                return self._json(200, mineru_local.start())
            if path.endswith("/local/stop"):
                return self._json(200, mineru_local.stop())
            if path.endswith("/local/install"):
                return self._json(200, {"install": mineru_install.start(), "local": mineru_local.status()})
            if path.endswith("/local/install/cancel"):
                return self._json(200, {"install": mineru_install.cancel(), "local": mineru_local.status()})
            return self._json(200, {"settings": mineru.save_settings(body), "local": mineru_local.status(), "install": mineru_install.status()})
        if path == "/api/yanmo/image-text":  # 研墨：网页文章用 MinerU 识别图中文字，再翻译
            from ..yanmo import image_text
            body = json.loads(self._body() or b"{}")
            if not isinstance(body, dict):
                raise ValueError(i18n.tr("参数不对"))
            ws = lib.ws(str(body.get("id") or ""))
            if not ws:
                return self._json(404, {"error": tr("没有这篇论文")})
            return self._json(200, image_text.start(ws, app.jobs, body))
        if path == "/api/yanmo/mineru/scan":  # 研墨：扫描件用 MinerU 整理原文
            from ..yanmo import scanned
            body = json.loads(self._body() or b"{}")
            if not isinstance(body, dict):
                raise ValueError(i18n.tr("参数不对"))
            ws = lib.ws(str(body.get("id") or ""))
            if not ws:
                return self._json(404, {"error": tr("没有这篇论文")})
            return self._json(200, scanned.start(ws, app.jobs))
        if path == "/api/yanmo/web/settings":  # 研墨：保存网页文章的设置
            from ..yanmo import web_x
            return self._json(200, web_x.save(json.loads(self._body() or b"{}")))
        if path in ("/api/yanmo/web/paste", "/api/yanmo/web/page"):  # 研墨：粘贴网页正文导入；桌面版登录后导入这一页
            from ..yanmo import web_import
            body = json.loads(self._body() or b"{}")
            if not isinstance(body, dict):
                raise ValueError(i18n.tr("参数不对"))
            ws, fresh = (web_import.paste if path.endswith("/paste") else web_import.page)(lib, body)
            return self._import_result(ws, fresh, bool(body.get("translate", True)), "all", read=bool(body.get("read")),
                                       model=str(body.get("model") or ""), target=str(body.get("target") or ""),
                                       translation_extra=body.get("translation_extra", ""))
        if path in ("/api/yanmo/compare", "/api/yanmo/compare/edit", "/api/yanmo/compare/cancel"):  # 研墨：开始（或继续）、改名删除、取消跨论文比较
            from ..yanmo import compare
            body = json.loads(self._body() or b"{}")
            if path.endswith("/cancel"):
                return self._json(200, compare.cancel(lib, str(body.get("id") or "")))
            return self._json(200, compare.edit(lib, body) if path.endswith("/edit") else compare.start(lib, body))
        if path == "/api/yanmo/ask/chat":  # 研墨：问文献库流式问答
            from ..yanmo import ask
            ws, clean = ask.prepare_chat(lib, json.loads(self._body() or b"{}"))
            return self._chat(ws, clean)
        if path == "/api/yanmo/ask/edit":  # 研墨：问文献库对话改名、删除
            from ..yanmo import ask
            return self._json(200, ask.edit(lib, json.loads(self._body() or b"{}")))
        if path == "/api/yanmo/tasks/cancel":  # 研墨：在任务监控里取消阅读路径、停翻译
            from ..yanmo import tasks
            body = json.loads(self._body() or b"{}")
            return self._json(200, tasks.cancel(lib, app.jobs, str(body.get("kind") or ""), str(body.get("id") or "")))
        if path == "/api/update":  # 开关“自动检查新版本”
            config.save({"check_updates": bool(json.loads(self._body() or b"{}").get("enabled"))})
            return self._json(200, updates.check())
        if path == "/api/presence/keep":  # easyread serve 复用了关页会退出的服务：改成常驻
            if app.presence:
                app.presence.keep()
            return self._json(200, {"ok": True})
        if path == "/api/import":  # 请求体就是 PDF 文件
            data = self._body()
            if q.get("babeldoc") == "1" and sha256_bytes(data)[:12] in app.babeldoc.running:
                raise ValueError("这篇文献正在生成 PDF，不能重复上传")
            ws, fresh = lib.create_from_pdf(data, q.get("name", "paper.pdf"), keep_filename=q.get("keep_filename") == "1")
            return self._import_result(ws, fresh, q.get("translate", "1") == "1", q.get("scope"),
                                       read=q.get("read") == "1", model=q.get("model", ""), target=q.get("target", ""),
                                       translation_extra=q.get("translation_extra", ""), category=q.get("category", "") if q.get("babeldoc") != "1" else "")
        if path in ("/api/import-url", "/api/import-arxiv"):
            body = json.loads(self._body() or b"{}")
            kind = body.get("kind", "auto")
            ws, fresh = lib.import_reference(body.get("ref", ""), kind)
            return self._import_result(ws, fresh, bool(body.get("translate", True)), body.get("scope"),
                                       read=bool(body.get("read")), model=str(body.get("model") or ""), target=str(body.get("target") or ""),
                                       translation_extra=body.get("translation_extra", ""), category=str(body.get("category") or ""), interactive=kind == "interactive")
        if path in settings_api.POST:  # 设置页：保存配置、模型名单、试一下、取模型列表
            return self._json(200, settings_api.POST[path](json.loads(self._body() or b"{}")))
        if path == "/api/prefs":
            return self._json(200, prefs.save(json.loads(self._body() or b"{}")))
        if path == "/api/trash":  # 回收站：restore 恢复一篇 / purge 彻底删一篇 / empty 清空
            body = json.loads(self._body() or b"{}")
            act, name = body.get("action"), body.get("name", "")
            if act not in ("restore", "purge", "empty"):
                raise ValueError(tr("action 只能是 restore / purge / empty"))
            if act == "restore":
                return self._json(200, {"id": trash.restore(lib.root, name)})
            return self._json(200, {"deleted": trash.purge(lib.root, name) if act == "purge" else trash.empty(lib.root)})

        if path.startswith("/api/p/"):
            parts = path.split("/")
            ws = lib.ws(parts[3]) if len(parts) > 4 else None
            if not ws:
                return self._json(404, {"error": tr("没有这篇论文")})
            if parts[4] in ("citation-import", "citation-import-pdf"):
                return citation_import.handle(self, ws, parts[4], q)
            body = json.loads(self._body() or b"{}")
            if parts[4] == "babeldoc" and len(parts) == 5:
                return self._json(200, app.babeldoc.start(ws, model=str(body.get("model") or ""),
                                  output_dir=str(body.get("output_dir") or ""), regenerate=bool(body.get("regenerate"))))
            if parts[4] == "babeldoc" and len(parts) == 6 and parts[5] == "delete":
                return self._json(200, app.babeldoc.delete(ws))
            if parts[4] == "chat" and len(parts) == 5:
                return self._chat(ws, body)
            if parts[4] == "notehelp":
                return notehelp.handle(self, ws, body)
            if parts[4] == "yanmo-analysis" and len(parts) == 6:  # 研墨：深度剖析、AI 导图 start / cancel / delete，body 里 kind 分 deep|map
                from ..yanmo import analysis
                kind = (body or {}).get("kind") if isinstance(body, dict) else None
                act = {"start": lambda: analysis.start(lib, ws.id, body), "cancel": lambda: analysis.cancel(lib, ws.id, kind),
                       "delete": lambda: analysis.delete(lib, ws.id, kind)}.get(parts[5])
                if act:
                    return self._json(200, act())
            if parts[4] == "yanmo-marks" and len(parts) == 6:  # 研墨：智能划线 start / cancel / mark
                from ..yanmo import marks
                act = {"start": lambda: marks.start(lib, ws.id, body), "cancel": lambda: marks.cancel(lib, ws.id),
                       "mark": lambda: marks.mark(lib, ws.id, body)}.get(parts[5])
                if act:
                    return self._json(200, act())
            if parts[4] == "yanmo-convert" and len(parts) == 5:  # 研墨：译文简体、繁体直接互转（OpenCC）
                from ..yanmo import zhconv
                return self._json(200, zhconv.convert(ws, body))
            if parts[4] == "yanmo-convert" and len(parts) == 6 and parts[5] == "restore":  # 研墨：一键还原最近一次简繁转换
                from ..yanmo import zhconv
                return self._json(200, zhconv.restore(ws, body))
            res = paper_api.post(app, ws, parts, body)
            if res is not None:
                return self._json(200, res)
        return self._json(404, {"error": "not found"})

