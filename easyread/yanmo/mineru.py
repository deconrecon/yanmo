"""研墨：MinerU PDF 版面解析接入（设置、客户端、缓存与翻译流程对接）；网页文章的图片也走这里（image_text.py）。

仅支持自建 MinerU 服务（MinerU 4.x V1 任务接口与 2.x/3.x /file_parse），不上传到第三方云端。
- 设置保存在应用配置旁边的 yanmo-mineru.json，密钥在返回给界面时打码。
- 仅本地的论文（local_only.paper_local）只发给用户勾选了“本地”的服务。
- 解析结果按页缓存在论文目录的 mineru/pages.json，PDF 内容或档位变化时作废。
"""
from __future__ import annotations

import copy
import hashlib
import http.client as http_client
import json
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import certifi

from ..app import config
from ..app.i18n import tr
from ..app.log import log
from ..engines import engines
from ..library.paperdata import merge_blocks
from ..library.store import DataReadError, Workspace, read_json, write_json_atomic
from ..pdf import figures, pdfwork
from ..pdf.figures import prepare_figures
from ..server import http
from ..translate.translator_checks import journal
from . import local_only, mineru_blocks, mineru_local

TIERS = ("standard", "advanced", "basic")
_TIER_FALLBACK_ORDER = ("standard", "basic", "flash")
DEFAULT_TIMEOUT = 300
GROUP_SIZE = 4
_POLL_INTERVAL = 1.0
_MAX_SERVICES = 20
_MASK_PREFIX = "••••"

DEFAULT_SETTINGS = {
    "enabled": False,
    "tier": "standard",
    "autostart": True,
    "services": [
        {"url": "http://127.0.0.1:18800", "local": True, "key": ""},
    ],
}

_settings_lock = threading.Lock()


class MinerUError(RuntimeError):
    """MinerU 解析或协议错误。"""


class MinerUConnectionError(MinerUError):
    """无法连接 MinerU 服务（网络、超时或服务未启动），可切换下一个服务。"""


class MinerUTierError(MinerUError):
    """MinerU 服务不支持请求的档位（HTTP 400 且 error.param == 'tier'）。"""


# ---------- 设置读写与密钥打码 ----------

def _settings_path() -> Path:
    return config.CONFIG_PATH.with_name("yanmo-mineru.json")


def _mask_key(key: str) -> str:
    return (_MASK_PREFIX + key[-4:]) if key else ""


def _is_masked(val: str) -> bool:
    return val.startswith(_MASK_PREFIX)


def _normalize_url(raw: object) -> str:
    url = str(raw or "").strip().rstrip("/")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(tr("MinerU 服务地址格式不对（需要 http:// 或 https://）"))
    return url


def _sanitize_service(item: object, old_by_url: dict[str, str], old_list: list[str], idx: int) -> dict:
    if not isinstance(item, dict):
        raise ValueError(tr("MinerU 服务项格式不对"))
    url = _normalize_url(item.get("url"))
    is_local = bool(item.get("local"))
    raw_key = str(item.get("key") or "").strip()
    if _is_masked(raw_key):
        key = old_by_url.get(url, "")
        if not key and idx < len(old_list) and old_list[idx] and _mask_key(old_list[idx]) == raw_key:
            key = old_list[idx]
    else:
        key = raw_key
    return {"url": url, "local": is_local, "key": key}


def load_settings() -> dict:
    """读取 yanmo-mineru.json；文件不存在时返回默认配置。"""
    path = _settings_path()
    try:
        raw = read_json(path, None)
    except (UnicodeError, ValueError):
        raise DataReadError(path) from None
    if not isinstance(raw, dict):
        return copy.deepcopy(DEFAULT_SETTINGS)

    tier = str(raw.get("tier") or "standard").strip().lower()
    if tier not in TIERS:
        tier = "standard"

    raw_services = raw.get("services")
    services: list[dict] = []
    if isinstance(raw_services, list):
        for item in raw_services[:_MAX_SERVICES]:
            if not isinstance(item, dict):
                continue
            url = str(item.get("url") or "").strip().rstrip("/")
            if not url:
                continue
            parsed = urllib.parse.urlparse(url)
            if parsed.scheme not in ("http", "https") or not parsed.netloc:
                continue
            services.append({
                "url": url,
                "local": bool(item.get("local")),
                "key": str(item.get("key") or "").strip(),
            })
    else:
        services = copy.deepcopy(DEFAULT_SETTINGS["services"])

    return {
        "enabled": bool(raw.get("enabled", False)),
        "tier": tier,
        "autostart": bool(raw.get("autostart", True)),
        "services": services,
    }


def public_settings(settings: dict | None = None) -> dict:
    """返回给前端的设置：所有服务密钥打码。"""
    s = copy.deepcopy(load_settings() if settings is None else settings)
    for svc in s.get("services") or []:
        key = str(svc.get("key") or "")
        svc["key"] = _mask_key(key)
        svc["has_key"] = bool(key)
    return s


def save_settings(patch: dict) -> dict:
    """局部更新并原子保存 yanmo-mineru.json；回传打码 Key 时保留原值。返回打码后的设置。"""
    if not isinstance(patch, dict):
        raise ValueError(tr("参数不对"))
    with _settings_lock:
        cur = load_settings()
        updated = copy.deepcopy(cur)
        if "enabled" in patch:
            if type(patch["enabled"]) is not bool:
                raise ValueError(tr("enabled 必须是布尔值"))
            updated["enabled"] = patch["enabled"]
        if "autostart" in patch:
            if type(patch["autostart"]) is not bool:
                raise ValueError(tr("autostart 必须是布尔值"))
            updated["autostart"] = patch["autostart"]
        if "tier" in patch:
            tier = str(patch["tier"] or "").strip().lower()
            if tier not in TIERS:
                raise ValueError(tr("MinerU 档位只能是 standard、advanced 或 basic"))
            updated["tier"] = tier
        if "services" in patch:
            raw_list = patch["services"]
            if not isinstance(raw_list, list):
                raise ValueError(tr("services 必须是列表"))
            if len(raw_list) > _MAX_SERVICES:
                raise ValueError(tr("MinerU 服务最多配置 {n} 个", n=_MAX_SERVICES))
            old_by_url = {s["url"]: s.get("key", "") for s in cur.get("services") or [] if s.get("url")}
            old_list = [s.get("key", "") for s in cur.get("services") or []]
            updated["services"] = [
                _sanitize_service(item, old_by_url, old_list, i)
                for i, item in enumerate(raw_list)
            ]
        path = _settings_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(path, updated)
        return public_settings(updated)


def resolve_service_key(service: dict) -> dict:
    """测试连接时，若前端传回打码 Key，则从已存设置补回真实 Key。"""
    if not isinstance(service, dict):
        raise ValueError(tr("参数不对"))
    cur = load_settings()
    old_by_url = {s["url"]: s.get("key", "") for s in cur.get("services") or [] if s.get("url")}
    url = str(service.get("url") or "").strip().rstrip("/")
    raw_key = str(service.get("key") or "").strip()
    key = old_by_url.get(url, "") if _is_masked(raw_key) else raw_key
    return {"url": url, "local": bool(service.get("local")), "key": key}


def ensure_local_service() -> bool:
    """若已配置的 MinerU 服务里没有本机地址，在末尾补一条默认本机地址并保存。返回是否新增。"""
    with _settings_lock:
        cur = load_settings()
        services = cur.get("services") or []
        if any(isinstance(s, dict) and mineru_local.is_local_url(s.get("url") or "") for s in services):
            return False
        services.append({"url": f"http://127.0.0.1:{mineru_local.DEFAULT_PORT}", "local": True, "key": ""})
        cur["services"] = services
        path = _settings_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(path, cur)
        return True


# ---------- HTTP 底层与协议判断 ----------

def _compat_ssl_context() -> ssl.SSLContext:
    """兼容部分代理/服务省略 close_notify 的 TLS 上下文。"""
    ctx = ssl.create_default_context(cafile=certifi.where())
    ctx.options |= getattr(ssl, "OP_IGNORE_UNEXPECTED_EOF", 0)
    return ctx


def _is_transient_ssl_or_conn(exc: BaseException) -> bool:
    if isinstance(exc, (ssl.SSLError, ConnectionResetError, BrokenPipeError, http_client.HTTPException)):
        return True
    if isinstance(exc, urllib.error.URLError) and isinstance(
        exc.reason, (ssl.SSLError, ConnectionResetError, BrokenPipeError, OSError)
    ):
        return True
    return False


def _urlopen(req: urllib.request.Request, timeout: int, context=None):
    """发往本机 HTTP 地址时绕过系统代理，其余走 easyread.server.http.urlopen。"""
    parsed = urllib.parse.urlparse(req.full_url)
    if parsed.scheme == "http" and (parsed.hostname or "").lower() in ("127.0.0.1", "localhost"):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        return opener.open(req, timeout=timeout)
    kwargs: dict = {"timeout": timeout}
    if context is not None:
        kwargs["context"] = context
    return http.urlopen(req, **kwargs)


def _is_tier_400(code: int, text: str) -> bool:
    if code != 400 or not text:
        return False
    try:
        obj = json.loads(text)
    except ValueError:
        return False
    if not isinstance(obj, dict):
        return False
    err = obj.get("error")
    if isinstance(err, dict) and str(err.get("param") or "").lower() == "tier":
        return True
    detail = obj.get("detail")
    if isinstance(detail, dict) and str(detail.get("param") or "").lower() == "tier":
        return True
    return False


def _http_request(
    url: str,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: int = 30,
    retries: int = 2,
) -> tuple[int, bytes]:
    last_exc: Exception | None = None
    attempts = max(1, retries + 1)
    for attempt in range(attempts):
        req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
        ctx = _compat_ssl_context() if attempt > 0 else None
        try:
            with _urlopen(req, timeout=timeout, context=ctx) as resp:
                return getattr(resp, "status", 200), resp.read()
        except urllib.error.HTTPError as exc:
            body = b""
            try:
                body = exc.read()
            except Exception:  # noqa: BLE001
                pass
            text = body.decode("utf-8", errors="replace").strip()
            msg = f"HTTP {exc.code}: {text[:250] or exc.reason}"
            if _is_tier_400(exc.code, text):
                raise MinerUTierError(msg) from exc
            raise MinerUError(msg) from exc
        except TimeoutError as exc:
            last_exc = exc
            if attempt == attempts - 1:
                raise MinerUConnectionError(f"Timeout: {exc}") from exc
        except urllib.error.URLError as exc:
            last_exc = exc
            if _is_transient_ssl_or_conn(exc) and attempt < attempts - 1:
                time.sleep(0.3 * (attempt + 1))
                continue
            raise MinerUConnectionError(f"{type(exc.reason).__name__}: {exc.reason}") from exc
        except (ssl.SSLError, http_client.HTTPException, ConnectionResetError, OSError) as exc:
            last_exc = exc
            if attempt < attempts - 1:
                time.sleep(0.3 * (attempt + 1))
                continue
            raise MinerUConnectionError(f"{type(exc).__name__}: {exc}") from exc
    raise MinerUConnectionError(f"{type(last_exc).__name__}: {last_exc}")


def _auth_headers(service: dict) -> dict[str, str]:
    key = str((service or {}).get("key") or "").strip()
    return {"Authorization": f"Bearer {key}"} if key else {}


def _fetch_v1_tiers(base_url: str, auth: dict[str, str]) -> list[str] | None:
    try:
        status, raw = _http_request(f"{base_url}/v1/tiers", headers={**auth, "Accept": "application/json"}, timeout=10, retries=0)
        if 200 <= status < 300:
            payload = json.loads(raw.decode("utf-8", errors="replace"))
            items = payload.get("data") if isinstance(payload, dict) else None
            if isinstance(items, list):
                tiers = [str(it.get("id")) for it in items if isinstance(it, dict) and it.get("id")]
                return tiers
    except (MinerUError, ValueError):
        pass
    return None


def _fetch_v1_version(base_url: str, auth: dict[str, str]) -> str | None:
    try:
        status, raw = _http_request(f"{base_url}/v1/health", headers={**auth, "Accept": "application/json"}, timeout=10, retries=0)
        if 200 <= status < 300:
            payload = json.loads(raw.decode("utf-8", errors="replace"))
            if isinstance(payload, dict) and payload.get("version"):
                return str(payload["version"]).strip()
    except (MinerUError, ValueError):
        pass
    return None


def _detect_flavor(base_url: str, auth: dict[str, str]) -> str:
    """通过 /openapi.json 的 paths 判断服务端是 4.x V1 任务接口还是旧版 /file_parse。"""
    try:
        status, raw = _http_request(f"{base_url}/openapi.json", headers={**auth, "Accept": "application/json"}, timeout=10, retries=0)
        if 200 <= status < 300:
            spec = json.loads(raw.decode("utf-8", errors="replace"))
            paths = spec.get("paths") if isinstance(spec, dict) else {}
            if isinstance(paths, dict):
                if "/v1/tasks" in paths:
                    return "v1"
                if "/file_parse" in paths:
                    return "legacy"
    except MinerUConnectionError:
        raise
    except (MinerUError, ValueError):
        pass
    # 兜底：若 /openapi.json 不可读，试一下 /v1/health
    try:
        status, _ = _http_request(f"{base_url}/v1/health", headers={**auth, "Accept": "application/json"}, timeout=10, retries=0)
        if 200 <= status < 300:
            return "v1"
    except MinerUConnectionError:
        raise
    except MinerUError:
        pass
    return "legacy"


def probe(service: dict) -> dict:
    """探测单个 MinerU 服务：返回 {ok, flavor, version, tiers, error}。"""
    try:
        resolved = resolve_service_key(service)
        base_url = _normalize_url(resolved.get("url"))
    except ValueError as exc:
        return {"ok": False, "flavor": None, "version": None, "tiers": None, "error": str(exc)}

    auth = _auth_headers(resolved)
    flavor: str | None = None
    try:
        status, raw = _http_request(f"{base_url}/openapi.json", headers={**auth, "Accept": "application/json"}, timeout=10, retries=0)
        if 200 <= status < 300:
            try:
                spec = json.loads(raw.decode("utf-8", errors="replace"))
                paths = spec.get("paths") if isinstance(spec, dict) else {}
                if isinstance(paths, dict):
                    if "/v1/tasks" in paths:
                        flavor = "v1"
                    elif "/file_parse" in paths:
                        flavor = "legacy"
            except ValueError:
                pass
    except MinerUConnectionError as exc:
        return {"ok": False, "flavor": None, "version": None, "tiers": None, "error": str(exc)}
    except MinerUError as exc:
        # 401/403 直接报错；404 再试 /v1/health
        if "HTTP 401" in str(exc) or "HTTP 403" in str(exc):
            return {"ok": False, "flavor": None, "version": None, "tiers": None, "error": str(exc)}

    if flavor is None:
        ver = _fetch_v1_version(base_url, auth)
        if ver is not None:
            flavor = "v1"
        else:
            return {
                "ok": False,
                "flavor": None,
                "version": None,
                "tiers": None,
                "error": tr("已连上服务，但未找到 /v1/tasks 或 /file_parse"),
            }

    if flavor == "v1":
        version = _fetch_v1_version(base_url, auth)
        tiers = _fetch_v1_tiers(base_url, auth)
        return {"ok": True, "flavor": "v1", "version": version, "tiers": tiers, "error": None}
    return {"ok": True, "flavor": "legacy", "version": None, "tiers": None, "error": None}


# ---------- V1 与旧版解析请求 ----------

def _encode_multipart(fields: dict[str, str], files: list[tuple[str, str, bytes, str]]) -> tuple[bytes, str]:
    boundary = f"----YanMoMinerU{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for k, v in fields.items():
        chunks.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode("utf-8")
        )
    for field_name, filename, content, ctype in files:
        chunks.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field_name}\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {ctype}\r\n\r\n".encode("utf-8")
        )
        chunks.append(content)
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _format_page_range(pages: list[int]) -> str:
    """把升序 1-based 页码列表格式化为 MinerU V1 page_range（如 '1-4' 或 '3'）。"""
    if not pages:
        return ""
    ranges: list[str] = []
    start = end = pages[0]
    for p in pages[1:]:
        if p == end + 1:
            end = p
        else:
            ranges.append(f"{start}-{end}" if start != end else str(start))
            start = end = p
    ranges.append(f"{start}-{end}" if start != end else str(start))
    return ",".join(ranges)


def same_origin(base_url: str, url: str) -> str:
    """服务端给的上传、结果链接指向服务自己（同一主机名）时，改用设置里的协议和端口。

    MinerU 放在 HTTPS 反向代理后面时，按自己收到的请求拼链接，会给出 http:// 开头、
    却是代理 TLS 端口的地址，直接用会失败（代理回 502）。相对链接照常拼到服务地址上。
    """
    full = urllib.parse.urljoin(base_url.rstrip("/") + "/", url)
    base, got = urllib.parse.urlsplit(base_url), urllib.parse.urlsplit(full)
    if got.hostname and base.hostname and got.hostname.lower() == base.hostname.lower():
        got = got._replace(scheme=base.scheme, netloc=base.netloc)
    return urllib.parse.urlunsplit(got)


def _cancel_v1_task(base_url: str, task_id: str, auth: dict[str, str]) -> None:
    try:
        _http_request(
            f"{base_url}/v1/tasks/{urllib.parse.quote(str(task_id))}/cancel",
            method="POST",
            data=b"",
            headers={**auth, "Accept": "application/json"},
            timeout=5,
            retries=0,
        )
    except MinerUError:
        pass


def _parse_v1_group(
    base_url: str,
    auth: dict[str, str],
    pdf_bytes: bytes,
    pdf_name: str,
    pdf_sha256: str,
    tier: str,
    group: list[int],
    cancel,
    timeout: int = DEFAULT_TIMEOUT,
) -> list[dict]:
    if cancel and cancel.is_set():
        raise engines.Cancelled()

    headers = {"Content-Type": "application/json", "Accept": "application/json", **auth}
    body = {
        "files": [{"file_name": pdf_name, "bytes": len(pdf_bytes), "sha256sum": pdf_sha256}],
        "tier": tier,
        "ocr_mode": "auto",
        "page_range": _format_page_range(group),
        "output_formats": ["default"],
    }
    _, raw = _http_request(
        f"{base_url}/v1/tasks",
        method="POST",
        data=json.dumps(body).encode("utf-8"),
        headers=headers,
        timeout=30,
    )
    created = json.loads(raw.decode("utf-8", errors="replace"))
    task_id = created.get("task_id")
    files = created.get("files") or []
    if not task_id or not files:
        raise MinerUError(tr("MinerU 未返回任务信息"))

    # 同一 sha256 第二次提交时，服务端可能跳过 upload 直接复用已上传文件
    up = files[0].get("upload") if isinstance(files[0], dict) else None
    if isinstance(up, dict) and up.get("url"):
        if cancel and cancel.is_set():
            _cancel_v1_task(base_url, str(task_id), auth)
            raise engines.Cancelled()
        up_url = same_origin(base_url, str(up["url"]))
        up_headers = dict(up.get("headers") or {"Content-Type": "application/octet-stream"})
        for k, v in auth.items():
            up_headers.setdefault(k, v)
        _http_request(up_url, method="PUT", data=pdf_bytes, headers=up_headers, timeout=max(60, timeout // 2))

    poll_headers = {"Accept": "application/json", **auth}
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if cancel and cancel.is_set():
            _cancel_v1_task(base_url, str(task_id), auth)
            raise engines.Cancelled()
        _, poll_raw = _http_request(
            f"{base_url}/v1/tasks/{urllib.parse.quote(str(task_id))}",
            headers=poll_headers,
            timeout=30,
        )
        st = json.loads(poll_raw.decode("utf-8", errors="replace"))
        status = st.get("status")
        f_detail = (st.get("files") or [{}])[0]
        if status in ("completed", "partial") or f_detail.get("status") == "completed":
            rurl = f_detail.get("result_url")
            if not rurl:
                raise MinerUError(tr("MinerU 解析完成但缺少结果链接"))
            full_rurl = same_origin(base_url, str(rurl))
            _, res_bytes = _http_request(full_rurl, headers=poll_headers, timeout=60)
            try:
                if res_bytes[:2] == b"PK":
                    return mineru_blocks.extract_zip_content_list(res_bytes)
                return mineru_blocks.extract_json_content_list(json.loads(res_bytes.decode("utf-8", errors="replace")))
            except (mineru_blocks.ParseFormatError, ValueError) as exc:
                raise MinerUError(str(exc)) from exc
        if status in ("failed", "canceled") or f_detail.get("status") in ("failed", "canceled"):
            err = f_detail.get("error") or st.get("error") or {}
            if isinstance(err, dict):
                msg = f"{err.get('code', 'failed')}: {err.get('message', 'MinerU task failed')}".strip(": ")
            else:
                msg = str(err or "MinerU task failed")
            raise MinerUError(msg)
        time.sleep(_POLL_INTERVAL)
    _cancel_v1_task(base_url, str(task_id), auth)
    raise MinerUError(tr("MinerU 解析超时"))


def _error_text(err) -> str:
    if isinstance(err, dict):
        return f"{err.get('code', 'failed')}: {err.get('message', 'MinerU task failed')}".strip(": ")
    return str(err or "MinerU task failed")


def _fetch_result(base_url: str, auth: dict[str, str], rurl: str) -> list[dict]:
    _, res_bytes = _http_request(same_origin(base_url, rurl), headers={"Accept": "application/json", **auth}, timeout=60)
    try:
        if res_bytes[:2] == b"PK":
            return mineru_blocks.extract_zip_content_list(res_bytes)
        return mineru_blocks.extract_json_content_list(json.loads(res_bytes.decode("utf-8", errors="replace")))
    except (mineru_blocks.ParseFormatError, ValueError) as exc:
        raise MinerUError(str(exc)) from exc


def parse_files_v1(
    base_url: str,
    auth: dict[str, str],
    files: list[tuple[str, bytes, str]],
    tier: str,
    cancel,
    on_file,
    timeout: int = DEFAULT_TIMEOUT,
) -> None:
    """研墨：把几个整份解析的文件（图片）作为一个 V1 任务提交，不带 page_range（只有 PDF 支持）。

    files 是 [(文件名, 内容, sha256)]；每个文件做完或失败时回调 on_file(下标, 条目列表或 None, 错误说明)。
    服务端按顺序逐个处理，总时限按文件数放宽。
    """
    if not files:
        return
    if cancel and cancel.is_set():
        raise engines.Cancelled()
    headers = {"Content-Type": "application/json", "Accept": "application/json", **auth}
    body = {
        "files": [{"file_name": name, "bytes": len(data), "sha256sum": sha} for name, data, sha in files],
        "tier": tier,
        "ocr_mode": "auto",
        "output_formats": ["default"],
    }
    _, raw = _http_request(f"{base_url}/v1/tasks", method="POST", data=json.dumps(body).encode("utf-8"),
                           headers=headers, timeout=30)
    created = json.loads(raw.decode("utf-8", errors="replace"))
    task_id = created.get("task_id")
    entries = created.get("files") or []
    if not task_id or len(entries) != len(files):
        raise MinerUError(tr("MinerU 未返回任务信息"))
    index_of = {str(e.get("file_id")): i for i, e in enumerate(entries) if isinstance(e, dict) and e.get("file_id")}
    for entry, (_name, data, _sha) in zip(entries, files):
        up = entry.get("upload") if isinstance(entry, dict) else None
        if isinstance(up, dict) and up.get("url"):
            if cancel and cancel.is_set():
                _cancel_v1_task(base_url, str(task_id), auth)
                raise engines.Cancelled()
            up_headers = dict(up.get("headers") or {"Content-Type": "application/octet-stream"})
            for k, v in auth.items():
                up_headers.setdefault(k, v)
            _http_request(same_origin(base_url, str(up["url"])), method="PUT", data=data, headers=up_headers,
                          timeout=max(60, timeout // 2))

    poll_headers = {"Accept": "application/json", **auth}
    deadline = time.monotonic() + timeout + 120 * len(files)
    reported: set[int] = set()
    while time.monotonic() < deadline:
        if cancel and cancel.is_set():
            _cancel_v1_task(base_url, str(task_id), auth)
            raise engines.Cancelled()
        _, poll_raw = _http_request(f"{base_url}/v1/tasks/{urllib.parse.quote(str(task_id))}",
                                    headers=poll_headers, timeout=30)
        st = json.loads(poll_raw.decode("utf-8", errors="replace"))
        for pos, f in enumerate(st.get("files") or []):
            if not isinstance(f, dict):
                continue
            i = index_of.get(str(f.get("file_id")), pos)
            if i in reported or i >= len(files):
                continue
            fstatus = f.get("status")
            if fstatus == "completed":
                if not f.get("result_url"):
                    reported.add(i)
                    on_file(i, None, tr("MinerU 解析完成但缺少结果链接"))
                    continue
                items = _fetch_result(base_url, auth, str(f["result_url"]))
                reported.add(i)
                on_file(i, items, "")
            elif fstatus in ("failed", "canceled"):
                reported.add(i)
                on_file(i, None, _error_text(f.get("error")))
        if len(reported) >= len(files):
            return
        if st.get("status") in ("failed", "canceled", "completed", "partial"):
            err = _error_text(st.get("error")) if st.get("status") in ("failed", "canceled") else tr("MinerU 未返回这张图的结果")
            for i in range(len(files)):
                if i not in reported:
                    reported.add(i)
                    on_file(i, None, err)
            return
        time.sleep(_POLL_INTERVAL)
    _cancel_v1_task(base_url, str(task_id), auth)
    raise MinerUError(tr("MinerU 解析超时"))


def parse_file_legacy(base_url: str, auth: dict[str, str], data: bytes, name: str, cancel,
                      timeout: int = DEFAULT_TIMEOUT) -> list[dict]:
    """研墨：旧版 /file_parse 整份解析一个文件（图片），中英文都认。"""
    if cancel and cancel.is_set():
        raise engines.Cancelled()
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    ctype = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp",
             "gif": "image/gif", "bmp": "image/bmp"}.get(ext, "application/octet-stream")
    fields = {"return_content_list": "true", "return_middle_json": "false", "return_md": "false",
              "parse_method": "auto", "lang_list": "ch", "formula_enable": "true", "table_enable": "true"}
    body, content_type = _encode_multipart(fields, [("files", name, data, ctype)])
    _, raw = _http_request(f"{base_url}/file_parse", method="POST", data=body,
                           headers={"Content-Type": content_type, "Accept": "application/json", **auth}, timeout=timeout)
    try:
        if raw[:2] == b"PK":
            return mineru_blocks.extract_zip_content_list(raw)
        return mineru_blocks.extract_json_content_list(json.loads(raw.decode("utf-8", errors="replace")))
    except (mineru_blocks.ParseFormatError, ValueError) as exc:
        raise MinerUError(str(exc)) from exc


def _parse_legacy_group(
    base_url: str,
    auth: dict[str, str],
    pdf_bytes: bytes,
    pdf_name: str,
    group: list[int],
    cancel,
    timeout: int = DEFAULT_TIMEOUT,
) -> list[dict]:
    if cancel and cancel.is_set():
        raise engines.Cancelled()
    fields = {
        "return_content_list": "true",
        "return_middle_json": "false",
        "return_md": "false",
        "parse_method": "auto",
        "lang_list": "en",
        "formula_enable": "true",
        "table_enable": "true",
        "start_page_id": str(group[0] - 1),
        "end_page_id": str(group[-1] - 1),
    }
    body, content_type = _encode_multipart(fields, [("files", pdf_name, pdf_bytes, "application/pdf")])
    headers = {"Content-Type": content_type, "Accept": "application/json", **auth}
    _, raw = _http_request(f"{base_url}/file_parse", method="POST", data=body, headers=headers, timeout=timeout)
    try:
        if raw[:2] == b"PK":
            return mineru_blocks.extract_zip_content_list(raw)
        return mineru_blocks.extract_json_content_list(json.loads(raw.decode("utf-8", errors="replace")))
    except (mineru_blocks.ParseFormatError, ValueError) as exc:
        raise MinerUError(str(exc)) from exc


def _pick_fallback_tier(current_tier: str, supported: list[str] | None) -> str | None:
    """从服务支持的档位里选一个低于或不同于 current_tier 的最高档（standard -> basic -> flash）。"""
    if supported:
        for cand in _TIER_FALLBACK_ORDER:
            if cand != current_tier and cand in supported:
                return cand
        for cand in supported:
            if cand != current_tier:
                return cand
        return None
    for cand in _TIER_FALLBACK_ORDER:
        if cand != current_tier:
            return cand
    return None


# ---------- 页码分组、映射与缓存 ----------

def _group_pages(pages: list[int], size: int = GROUP_SIZE) -> list[list[int]]:
    """把页码按连续且最多 size 页分成一组。"""
    ordered = sorted(set(pages))
    groups: list[list[int]] = []
    for p in ordered:
        if groups and p == groups[-1][-1] + 1 and len(groups[-1]) < size:
            groups[-1].append(p)
        else:
            groups.append([p])
    return groups


def _map_group_items(items: list[dict], group: list[int]) -> dict[int, list[dict]]:
    """把 MinerU 返回条目的 0-based page_idx 对齐到原 PDF 的 1-based 页码。

    兼容两种常见返回：
    1) page_idx 为原 PDF 的 0-based 页码（如请求 page_range='5-8' 返回 page_idx 4..7）；
    2) page_idx 为结果切片内的相对序号 0..len(group)-1。
    """
    group_set = set(group)
    raw_idxs: list[int] = []
    for it in items:
        if not isinstance(it, dict):
            continue
        try:
            raw_idxs.append(int(it.get("page_idx", 0)))
        except (TypeError, ValueError):
            continue

    direct_hits = sum(1 for idx in raw_idxs if (idx + 1) in group_set)
    use_relative = bool(raw_idxs) and direct_hits == 0 and all(0 <= idx < len(group) for idx in raw_idxs)

    grouped: dict[int, list[dict]] = {p: [] for p in group}
    for it in items:
        if not isinstance(it, dict):
            continue
        try:
            idx = int(it.get("page_idx", 0))
        except (TypeError, ValueError):
            continue
        real_page = group[idx] if (use_relative and 0 <= idx < len(group)) else (idx + 1)
        if real_page in grouped:
            grouped[real_page].append(it)
    return grouped


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _cache_path(ws: Workspace) -> Path:
    return ws.root / "mineru" / "pages.json"


def _load_cache(ws: Workspace, pdf_sha256: str, tier: str) -> dict[str, list[dict]]:
    cached = read_json(_cache_path(ws), None)
    if not isinstance(cached, dict):
        return {}
    if cached.get("sha256") != pdf_sha256 or cached.get("tier") != tier:
        return {}
    pages = cached.get("pages")
    return dict(pages) if isinstance(pages, dict) else {}


def _save_cache(ws: Workspace, pdf_sha256: str, tier: str, stored_pages: dict[str, list[dict]]) -> None:
    path = _cache_path(ws)
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json_atomic(path, {"sha256": pdf_sha256, "tier": tier, "pages": stored_pages})


# ---------- 接入翻译流程 ----------

def _fetch_missing_pages(
    ws: Workspace,
    settings: dict,
    services: list[dict],
    missing: list[int],
    pdf_bytes: bytes,
    pdf_name: str,
    pdf_sha256: str,
    stored_pages: dict[str, list[dict]],
    total_target: int,
    already_cached: int,
    cancel,
    report,
) -> None:
    groups = _group_pages(missing, GROUP_SIZE)
    svc_idx = 0
    flavors: dict[int, str] = {}
    tiers_by_svc: dict[int, str] = {}
    target_tier = settings["tier"]
    done_so_far = already_cached

    for grp in groups:
        if cancel and cancel.is_set():
            raise engines.Cancelled()
        if svc_idx >= len(services):
            break
        if len(grp) > 1:
            report(done_so_far, total_target, tr("MinerU 正在解析第 {a}–{b} 页…", a=grp[0], b=grp[-1]))
        else:
            report(done_so_far, total_target, tr("MinerU 正在解析第 {page} 页…", page=grp[0]))

        parsed_group: list[dict] | None = None
        while svc_idx < len(services):
            if cancel and cancel.is_set():
                raise engines.Cancelled()
            svc = services[svc_idx]
            base_url = svc["url"].rstrip("/")
            auth = _auth_headers(svc)
            try:
                if mineru_local.is_local_url(base_url):
                    mineru_local.ensure(svc, settings, cancel=cancel)
                flavor = flavors.get(svc_idx)
                if flavor is None:
                    flavor = _detect_flavor(base_url, auth)
                    flavors[svc_idx] = flavor
                eff_tier = tiers_by_svc.get(svc_idx, target_tier)

                if flavor == "v1":
                    try:
                        parsed_group = _parse_v1_group(
                            base_url, auth, pdf_bytes, pdf_name, pdf_sha256, eff_tier, grp, cancel
                        )
                    except MinerUTierError:
                        supported = _fetch_v1_tiers(base_url, auth)
                        fb_tier = _pick_fallback_tier(eff_tier, supported)
                        if not fb_tier:
                            raise
                        journal(ws, tr("MinerU 不支持 {old} 档位，改用 {new} 重试", old=eff_tier, new=fb_tier))
                        tiers_by_svc[svc_idx] = fb_tier
                        parsed_group = _parse_v1_group(
                            base_url, auth, pdf_bytes, pdf_name, pdf_sha256, fb_tier, grp, cancel
                        )
                else:
                    parsed_group = _parse_legacy_group(base_url, auth, pdf_bytes, pdf_name, grp, cancel)
                if mineru_local.is_local_url(base_url):
                    mineru_local.touch()
                break
            except engines.Cancelled:
                raise
            except MinerUConnectionError as exc:
                journal(ws, tr("MinerU 服务 {url} 连接失败，尝试下一个服务：{err}", url=base_url, err=str(exc)[:200]))
                log.warning("MinerU 服务连接失败 %s: %s", base_url, exc)
                svc_idx += 1
                continue
            except MinerUError as exc:
                # 单组解析失败只让这一组回退内置流程，不影响其他组
                journal(ws, tr("MinerU 第 {a}–{b} 页解析失败，改用内置流程：{err}", a=grp[0], b=grp[-1], err=str(exc)[:240]))
                log.warning("MinerU 组解析失败 %s %s: %s", ws.id, grp, exc)
                parsed_group = None
                break

        if parsed_group is not None:
            mapped = _map_group_items(parsed_group, grp)
            changed = False
            for p, page_items in mapped.items():
                if page_items:
                    stored_pages[str(p)] = page_items
                    changed = True
            if changed:
                _save_cache(ws, pdf_sha256, target_tier, stored_pages)
        done_so_far += len(grp)


def prepare_pages(
    ws: Workspace,
    cfg: dict,
    pages: list[int],
    read: bool,
    cancel,
    report,
    total_pages: int,
    en_pages: set[int],
) -> tuple[list[int], set[int], dict]:
    """在 translate_pages 正式调用模型前运行 MinerU：做成仅原文块并并入 paper.json。

    返回更新后的 (pages, en_pages, paper)：
    - read=True 时，MinerU 做成的页从 pages 中移除（若全部做成则直接收尾）；
    - read=False 时，做成的页进入 en_pages，后续由 _fill_batch 只翻文字；
      整页只有参考文献条目的续页直接标完成并移出 pages，不白调模型。
    """
    paper = ws.load("paper") or {}
    if not pages or paper.get("meta", {}).get("source_type") == "web":
        return pages, en_pages, paper

    try:
        settings = load_settings()
    except (DataReadError, OSError) as exc:
        log.warning("读取 MinerU 设置失败，跳过：%s", exc)
        return pages, en_pages, paper

    if not settings.get("enabled"):
        return pages, en_pages, paper

    pending = list(pages) if read else [n for n in pages if n not in en_pages]
    if not pending:
        return pages, en_pages, paper

    if cancel and cancel.is_set():
        raise engines.Cancelled()

    services = [s for s in settings.get("services") or [] if isinstance(s, dict) and s.get("url")]
    if local_only.paper_local(ws):
        services = [s for s in services if s.get("local") is True]
        if not services:
            journal(ws, tr("这篇论文仅用本地服务，没有勾选“本地”的 MinerU 服务，跳过 MinerU 改用内置流程"))
            return pages, en_pages, paper
    if not services:
        return pages, en_pages, paper

    try:
        pdf_path = ws.source_pdf
        if not pdf_path.is_file():
            return pages, en_pages, paper
        pdf_sha256 = _sha256_file(pdf_path)
        stored_pages = _load_cache(ws, pdf_sha256, settings["tier"])
        missing = [p for p in pending if str(p) not in stored_pages]
        if missing:
            pdf_bytes = pdf_path.read_bytes()
            pdf_name = pdf_path.name or "paper.pdf"
            _fetch_missing_pages(
                ws=ws,
                settings=settings,
                services=services,
                missing=missing,
                pdf_bytes=pdf_bytes,
                pdf_name=pdf_name,
                pdf_sha256=pdf_sha256,
                stored_pages=stored_pages,
                total_target=len(pending),
                already_cached=len(pending) - len(missing),
                cancel=cancel,
                report=report,
            )

        if cancel and cancel.is_set():
            raise engines.Cancelled()

        by_page = {p: list(stored_pages.get(str(p)) or []) for p in pending}
        ready_pages = [p for p in pending if by_page[p]]
        if not ready_pages:
            return pages, en_pages, paper

        ok_pages, data = mineru_blocks.build_blocks(ws, by_page, ready_pages)
        if not ok_pages:
            return pages, en_pages, paper

        from ..translate import translate as _tl

        # 翻译模式下，整页仅有参考文献条目而无块的续页无需补译文，直接标完成避免空页校验误报
        pages_with_blocks = {b.get("page") for b in data["blocks"]}
        direct_done = [] if read else [p for p in ok_pages if p not in pages_with_blocks]
        en_only_pages = ok_pages if read else [p for p in ok_pages if p in pages_with_blocks]

        with _tl._merge_lock:
            prepare_figures(ws.root, data["blocks"], total_pages)
            drop = _tl._one_references(ws, data, ok_pages)
            if en_only_pages:
                merge_blocks(
                    ws,
                    data,
                    done=en_only_pages,
                    replace_pages=ok_pages,
                    en_only=True,
                    drop_ids=drop,
                )
                if direct_done:
                    merge_blocks(ws, {"blocks": []}, done=direct_done, en_only=False)
            elif direct_done:
                merge_blocks(
                    ws,
                    data,
                    done=direct_done,
                    replace_pages=ok_pages,
                    en_only=False,
                    drop_ids=drop,
                )
            try:
                pdfwork.locate(ws.root)
                figures.fill(ws)
            except Exception:  # noqa: BLE001 —— 定位失败不影响阅读
                log.exception("MinerU 后置定位失败 %s", ws.id)

        journal(ws, tr("MinerU 已解析 {n} 页（档位 {tier}）", n=len(ok_pages), tier=settings["tier"]))
        paper = ws.load("paper") or {}
        if read:
            orig_len = len(pages)
            done_set = set(ok_pages)
            pages = [n for n in pages if n not in done_set]
            if not pages:
                report(orig_len, orig_len, tr("结束，全部成功"))
                journal(ws, tr("结束，全部成功"))
        else:
            if direct_done:
                direct_set = set(direct_done)
                pages = [n for n in pages if n not in direct_set]
                if not pages:
                    report(len(ok_pages), len(ok_pages), tr("结束，全部成功"))
                    journal(ws, tr("结束，全部成功"))
            en_pages = set(paper.get("translation", {}).get("en_pages", []))
        return pages, en_pages, paper
    except engines.Cancelled:
        raise
    except Exception as exc:  # noqa: BLE001 —— MinerU 异常时自动回退内置流程
        log.warning("MinerU 解析失败 %s，回退内置流程：%s", ws.id, exc)
        journal(ws, tr("MinerU 不可用，改用内置流程：{err}", err=str(exc)[:300]))
        return pages, en_pages, ws.load("paper") or paper
