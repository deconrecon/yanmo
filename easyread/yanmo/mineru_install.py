"""研墨：本机 MinerU 一键后台安装（uv → MinerU 程序 → 模型）。

安装分三步，已有的跳过：
1. uv：优先用本机已有的 uv；没有则从 GitHub 官方发布页下载压缩包并核对 SHA-256，只解压 uv 到 ~/.local/bin/uv。
2. MinerU 程序：mineru_local.find() 找到就跳过；否则 uv tool install --python 3.13 "mineru>=4.3,<5"。
3. 模型：运行 <mineru-kit> models download --tier <basic|standard>。

所有子进程在 posix 上复用 mineru_local._WATCH，研墨退出时一并停止；取消时按进程组发 SIGTERM/SIGKILL。
"""
from __future__ import annotations

import codecs
import hashlib
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath

from ..app import config
from ..app.i18n import tr
from ..app.log import log
from ..library.store import now_iso, read_json, write_json_atomic
from . import mineru_local

_MIN_FREE_BYTES = 6 * 1024 * 1024 * 1024  # 6 GB：实测全新安装后占约 5 GB（程序 1.3 GB、uv 缓存 1.4 GB、模型 2 GB）
_CURL_PATH = "/usr/bin/curl"
_SYSTEM_UV_PATHS = (Path("/opt/homebrew/bin/uv"), Path("/usr/local/bin/uv"))
_UV_RELEASE_BASE = "https://github.com/astral-sh/uv/releases/latest/download"
_ANSI_RE = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")
_VALID_STATES = ("idle", "running", "done", "failed", "cancelled")
# 输出不是终端时 mineru-kit（rich）按 80 列折行，错误只剩半句；设宽一点让一条消息留在一行
_WIDE = "1000"

_lock = threading.RLock()
_run_id = 0
_thread: threading.Thread | None = None
_cancel_event: threading.Event | None = None
_proc = None
_state: str = "idle"
_steps: list[str] = []
_step: str | None = None
_line: str = ""
_error: str = ""
_loaded_path: Path | None = None


class _Cancelled(Exception):
    """用户取消了当前安装。"""


class _StepError(RuntimeError):
    """某一步安装失败，携带面向用户的错误说明。"""


def _state_path() -> Path:
    return config.CONFIG_PATH.with_name("yanmo-mineru-install.json")


def _log_path() -> Path:
    return config.LOG_PATH.with_name("mineru-install.log")


def _uv_target() -> str | None:
    """返回当前平台对应的 uv 发布包目标名；不支持的平台返回 None。"""
    plat = sys.platform
    arch = (platform.machine() or "").lower()
    if plat == "darwin":
        if arch in ("arm64", "aarch64"):
            return "aarch64-apple-darwin"
        if arch in ("x86_64", "amd64"):
            return "x86_64-apple-darwin"
        return None
    if plat.startswith("linux"):
        if arch in ("arm64", "aarch64"):
            return "aarch64-unknown-linux-gnu"
        if arch in ("x86_64", "amd64"):
            return "x86_64-unknown-linux-gnu"
        return None
    return None


def is_supported() -> bool:
    return _uv_target() is not None


def find_uv() -> str | None:
    """依次在 PATH 和常见安装目录查找可执行的 uv。"""
    hit = shutil.which("uv")
    if hit:
        return hit
    home = Path.home()
    for cand in (
        home / ".local" / "bin" / "uv",
        home / ".cargo" / "bin" / "uv",
        *_SYSTEM_UV_PATHS,
    ):
        if cand.is_file() and os.access(cand, os.X_OK):
            return str(cand)
    return None


def _download_tier(settings: dict | None) -> str:
    """mineru-kit models download 只认 basic 和 standard，advanced 按 standard 下载。"""
    tier = str((settings or {}).get("tier") or "standard").strip().lower()
    return "basic" if tier == "basic" else "standard"


def _step_label(step: str) -> str:
    if step == "uv":
        return tr("下载安装工具 uv")
    if step == "mineru":
        return tr("安装 MinerU 程序")
    return tr("下载模型（约 2 GB）")


def _estimate_steps(has_uv: bool, has_mineru: bool) -> list[str]:
    steps: list[str] = []
    if not has_mineru:
        if not has_uv:
            steps.append("uv")
        steps.append("mineru")
    steps.append("models")
    return steps


def _read_state_file() -> dict | None:
    path = _state_path()
    if not path.is_file():
        return None
    try:
        data = read_json(path, None)
    except (ValueError, OSError):
        return None
    return data if isinstance(data, dict) else None


def _write_state_file(data: dict) -> None:
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json_atomic(path, data)


def _is_running_locked() -> bool:
    return _state == "running" and _thread is not None and _thread.is_alive()


def _recover_persisted_locked() -> dict | None:
    """非运行中时读取磁盘状态；若上次记录是 running（进程重启中断），改为 failed 并回写。"""
    persisted = _read_state_file()
    if persisted is None:
        return None
    if persisted.get("state") == "running":
        persisted = {
            "state": "failed",
            "steps": persisted.get("steps") if isinstance(persisted.get("steps"), list) else [],
            "step": persisted.get("step"),
            "error": tr("上次安装没装完，点“继续安装”接着装。"),
            "updated": now_iso(),
        }
        try:
            _write_state_file(persisted)
        except OSError:
            pass
    return persisted


def _models_dir() -> Path:
    """mineru-kit 默认把模型下到 ~/.mineru/models（下载中的临时文件也在里面）。"""
    return Path.home() / ".mineru" / "models"


_size_cache: tuple[float, int] = (0.0, 0)


def _models_size() -> int:
    """模型目录现有多少字节，给“下载模型”那一步显示进度；1 秒内重复问直接用上次的数。"""
    global _size_cache
    now = time.monotonic()
    if now - _size_cache[0] < 1.0:
        return _size_cache[1]
    total = 0
    stack = [_models_dir()]
    while stack:
        try:
            with os.scandir(stack.pop()) as it:
                for entry in it:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                        elif entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                    except OSError:
                        continue
        except OSError:
            continue
    _size_cache = (now, total)
    return total


def _status_locked() -> dict:
    supported = is_supported()
    has_uv = bool(find_uv())
    log_str = str(_log_path())
    cur_path = _state_path()

    if _is_running_locked():
        steps = list(_steps)
        step = _step
        idx = (steps.index(step) + 1) if step in steps else 1
        return {
            "supported": supported,
            "state": "running",
            "steps": steps,
            "step": step,
            "index": idx,
            "line": _line,
            "error": "",
            "has_uv": has_uv,
            "incomplete": True,
            "log": log_str,
            "downloaded": _models_size() if step == "models" else 0,
        }

    persisted = _recover_persisted_locked()
    if persisted is None:
        has_mineru = bool(mineru_local.find())
        return {
            "supported": supported,
            "state": "idle",
            "steps": _estimate_steps(has_uv, has_mineru),
            "step": None,
            "index": 0,
            "line": "",
            "error": "",
            "has_uv": has_uv,
            "incomplete": False,
            "log": log_str,
        }

    st = str(persisted.get("state") or "idle")
    if st not in _VALID_STATES:
        st = "failed"
    raw_steps = persisted.get("steps")
    if isinstance(raw_steps, list) and raw_steps:
        steps = [str(x) for x in raw_steps]
    else:
        steps = _estimate_steps(has_uv, bool(mineru_local.find()))
    step = None if st == "done" else persisted.get("step")
    if step in steps:
        idx = steps.index(step) + 1
    elif st == "done":
        idx = len(steps)
    else:
        idx = 0
    line = _line if (_loaded_path == cur_path and st != "idle") else ""
    return {
        "supported": supported,
        "state": st,
        "steps": steps,
        "step": step,
        "index": idx,
        "line": line,
        "error": str(persisted.get("error") or ""),
        "has_uv": has_uv,
        "incomplete": st != "done",
        "log": log_str,
    }


def status() -> dict:
    """返回本机 MinerU 一键安装的当前状态。"""
    with _lock:
        return _status_locked()


def _terminate_proc(proc) -> None:
    if proc is None or proc.poll() is not None:
        return
    try:
        mineru_local._signal(proc, signal.SIGTERM)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        if proc.poll() is None or not mineru_local._group_gone(proc, 5):
            mineru_local._signal(proc, signal.SIGKILL)
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                pass
            mineru_local._group_gone(proc, 3)
    except OSError:
        pass


def _clean_line(raw: str) -> str:
    return _ANSI_RE.sub("", raw).strip()


def _append_log(fh, text: str) -> None:
    try:
        fh.write(text)
        fh.flush()
    except OSError:
        pass


def _run_cmd(
    cmd: list[str],
    env: dict[str, str],
    step: str,
    run_id: int,
    cancel_event: threading.Event,
    log_fh,
) -> None:
    """在子进程组里跑一条命令，逐块读合并输出、去颜色码并记日志。"""
    global _proc, _line
    if cancel_event.is_set():
        raise _Cancelled()

    full_cmd = list(cmd)
    run_env = dict(env)
    if os.name == "posix":
        run_env["YANMO_PID"] = str(os.getpid())
        full_cmd = ["/bin/sh", "-c", mineru_local._WATCH, "sh", *full_cmd]

    try:
        proc = subprocess.Popen(
            full_cmd,
            env=run_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    except OSError as exc:
        raise _StepError(tr("{step}没成功：{err}", step=_step_label(step), err=str(exc))) from exc

    with _lock:
        if cancel_event.is_set() or _run_id != run_id:
            kill_now = True
        else:
            _proc = proc
            kill_now = False
    if kill_now:
        _terminate_proc(proc)
        raise _Cancelled()

    last_line = ""
    pending = {"buf": "", "seg": ""}  # seg：这一行里最近一次 \r 刷新后的样子

    def record(raw_line: str, to_log: bool) -> None:
        nonlocal last_line
        global _line
        cleaned = _clean_line(raw_line)
        if not cleaned:
            return
        if to_log:
            _append_log(log_fh, cleaned + "\n")
        short = cleaned[:200]
        last_line = short
        with _lock:
            if _run_id == run_id and not cancel_event.is_set():
                _line = short

    def last_seg(text: str) -> str:
        segs = [s for s in text.split("\r") if _clean_line(s)]
        return segs[-1] if segs else ""

    def feed(text: str) -> None:
        # 研墨：进度条用 \r 原地刷新，界面上每次都更新，日志里每行只记最后的样子，免得下几 GB 时日志刷成几千行
        buf = pending["buf"] + text
        while "\n" in buf:
            line, buf = buf.split("\n", 1)
            final = last_seg(line) or pending["seg"]
            pending["seg"] = ""
            if final:
                record(final, to_log=True)
        if "\r" in buf:
            parts = buf.split("\r")
            buf = parts[-1]
            seg = last_seg("\r".join(parts[:-1]))
            if seg:
                pending["seg"] = seg
                record(seg, to_log=False)
        pending["buf"] = buf

    try:
        stream = proc.stdout
        if stream is not None:
            decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
            read_fn = getattr(stream, "read1", None) or stream.read
            while True:
                if cancel_event.is_set():
                    break
                chunk = read_fn(4096)
                if not chunk:
                    break
                feed(decoder.decode(chunk) if isinstance(chunk, (bytes, bytearray)) else str(chunk))
            tail = pending["buf"] + decoder.decode(b"", final=True)
            final = last_seg(tail) or pending["seg"]
            if final:
                record(final, to_log=True)
            try:
                stream.close()
            except OSError:
                pass
        code = proc.wait()
    finally:
        with _lock:
            if _proc is proc:
                _proc = None

    if cancel_event.is_set():
        raise _Cancelled()

    if code != 0:
        if last_line:
            raise _StepError(
                tr("{step}没成功（退出码 {code}）：{line}", step=_step_label(step), code=code, line=last_line)
            )
        raise _StepError(tr("{step}没成功（退出码 {code}）", step=_step_label(step), code=code))


def _has_curl() -> bool:
    p = Path(_CURL_PATH)
    return p.is_file() and os.access(p, os.X_OK)


def _download_file(url: str, dest: Path, run_id: int, cancel_event: threading.Event, log_fh) -> None:
    """下载单个文件：优先用 /usr/bin/curl（走系统证书且可按进程组取消），没有 curl 再用 urllib。"""
    if cancel_event.is_set():
        raise _Cancelled()
    if _has_curl():
        # uv 只有十几 MB，几秒下完；-sS 不出进度（默认进度表和不知道大小时的进度条在界面上都看不懂），出错照样有一行原因
        cmd = [_CURL_PATH, "-fsSL", "--retry", "2", "--connect-timeout", "20", "-o", str(dest), url]
        _run_cmd(cmd, os.environ.copy(), "uv", run_id, cancel_event, log_fh)
        return

    req = urllib.request.Request(url, headers={"User-Agent": "YanMo"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp, open(dest, "wb") as out:
            while True:
                if cancel_event.is_set():
                    raise _Cancelled()
                chunk = resp.read(65536)
                if not chunk:
                    break
                out.write(chunk)
    except _Cancelled:
        raise
    except (urllib.error.URLError, OSError) as exc:
        raise _StepError(tr("{step}没成功：{err}", step=_step_label("uv"), err=str(exc))) from exc


def _parse_sha256(text: str, filename: str) -> str:
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        parts = line.split()
        digest = parts[0].lower()
        if len(digest) == 64 and all(c in "0123456789abcdef" for c in digest):
            if len(parts) == 1:
                return digest
            name = parts[-1].lstrip("*")
            if name == filename or name.endswith("/" + filename):
                return digest
    return ""


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _install_uv(run_id: int, cancel_event: threading.Event, log_fh) -> str:
    """下载官方 uv 压缩包，校验 SHA-256，只解压 <dir>/uv 到 ~/.local/bin/uv。"""
    target = _uv_target()
    if not target:
        raise _StepError(tr("当前系统暂不支持一键安装 MinerU"))

    archive_name = f"uv-{target}.tar.gz"
    archive_url = f"{_UV_RELEASE_BASE}/{archive_name}"
    sha_url = f"{archive_url}.sha256"

    config.CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="yanmo-mineru-uv-", dir=config.CONFIG_PATH.parent))
    try:
        archive_path = tmp_dir / archive_name
        sha_path = tmp_dir / f"{archive_name}.sha256"
        _download_file(archive_url, archive_path, run_id, cancel_event, log_fh)
        _download_file(sha_url, sha_path, run_id, cancel_event, log_fh)

        if cancel_event.is_set():
            raise _Cancelled()

        expected = _parse_sha256(sha_path.read_text(encoding="utf-8", errors="replace"), archive_name)
        actual = _sha256_file(archive_path)
        if not expected or actual.lower() != expected.lower():
            raise _StepError(tr("下载的 uv 校验失败（SHA-256 不一致）"))

        extract_dir = tmp_dir / "extract"
        extract_dir.mkdir()
        try:
            with tarfile.open(archive_path, "r:gz") as tf:
                uv_member = None
                for m in tf.getmembers():
                    if not m.isfile():
                        continue
                    if m.name.startswith("/"):
                        continue
                    parts = [p for p in PurePosixPath(m.name).parts if p not in ("", ".")]
                    if len(parts) == 2 and parts[0] != ".." and parts[1] == "uv":
                        uv_member = m
                        break
                if uv_member is None:
                    raise _StepError(tr("下载的 uv 压缩包里找不到 uv 程序"))
                kwargs = {"filter": "data"} if hasattr(tarfile, "data_filter") else {}
                tf.extract(uv_member, extract_dir, **kwargs)
                extracted = extract_dir / uv_member.name
        except _StepError:
            raise
        except (tarfile.TarError, OSError) as exc:
            raise _StepError(tr("解压 uv 失败：{err}", err=str(exc))) from exc

        dest_dir = Path.home() / ".local" / "bin"
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / "uv"
        tmp_dest = dest_dir / f".uv.{os.getpid()}.{run_id}.tmp"
        try:
            shutil.copyfile(extracted, tmp_dest)
            os.chmod(tmp_dest, 0o755)
            os.replace(tmp_dest, dest)
        except OSError as exc:
            try:
                tmp_dest.unlink(missing_ok=True)
            except OSError:
                pass
            raise _StepError(tr("写入 uv 失败：{err}", err=str(exc))) from exc
        return str(dest)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _worker(run_id: int, steps: list[str], tier: str, cancel_event: threading.Event) -> None:
    global _state, _step, _error, _proc, _line
    log_path = _log_path()
    log_path.parent.mkdir(parents=True, exist_ok=True)
    current_step = steps[0] if steps else None
    uv_bin = find_uv()

    try:
        with open(log_path, "a", encoding="utf-8") as log_fh:
            _append_log(log_fh, f"\n=== {now_iso()} MinerU install start (steps={','.join(steps)}, tier={tier}) ===\n")
            for step in steps:
                if cancel_event.is_set():
                    raise _Cancelled()
                current_step = step
                with _lock:
                    if _run_id != run_id or cancel_event.is_set():
                        raise _Cancelled()
                    _step = step
                    _line = ""  # 新的一步不显示上一步的最后一行
                    _write_state_file({
                        "state": "running",
                        "steps": list(steps),
                        "step": step,
                        "error": "",
                        "updated": now_iso(),
                    })
                log.info("MinerU 安装步骤开始：%s", step)
                _append_log(log_fh, f"--- {now_iso()} step: {step} ---\n")

                if step == "uv":
                    uv_bin = _install_uv(run_id, cancel_event, log_fh)
                elif step == "mineru":
                    uv_exe = uv_bin or find_uv()
                    if not uv_exe:
                        raise _StepError(tr("找不到 uv，无法安装 MinerU"))
                    bin_dir = str(Path.home() / ".local" / "bin")
                    env = {**os.environ, "UV_TOOL_BIN_DIR": bin_dir, "COLUMNS": _WIDE}
                    cmd = [uv_exe, "tool", "install", "--python", "3.13", "mineru>=4.3,<5"]
                    _run_cmd(cmd, env, "mineru", run_id, cancel_event, log_fh)
                elif step == "models":
                    exe = mineru_local.find()
                    if not exe:
                        raise _StepError(tr("装完后找不到 mineru-kit"))
                    exe_abs = str(Path(exe).absolute())
                    env = {**os.environ, "MINERU_TELEMETRY_DISABLED": "1", "COLUMNS": _WIDE}
                    cmd = [exe_abs, "models", "download", "--tier", tier]
                    _run_cmd(cmd, env, "models", run_id, cancel_event, log_fh)

                log.info("MinerU 安装步骤完成：%s", step)

            if cancel_event.is_set():
                raise _Cancelled()

            from . import mineru
            try:
                mineru.ensure_local_service()
            except Exception as exc:  # noqa: BLE001  装已经成功了，补地址失败只记一笔，不算安装失败
                log.warning("MinerU 装好了，但补本机服务地址失败：%s", exc)

            with _lock:
                if _run_id != run_id or cancel_event.is_set():
                    return
                _state = "done"
                _step = None
                _error = ""
                _proc = None
                _write_state_file({
                    "state": "done",
                    "steps": list(steps),
                    "step": None,
                    "error": "",
                    "updated": now_iso(),
                })
            _append_log(log_fh, f"=== {now_iso()} MinerU install done ===\n")
            log.info("MinerU 安装完成")
    except _Cancelled:
        with _lock:
            if _run_id == run_id and _state != "cancelled":
                _state = "cancelled"
                _error = ""
                _proc = None
                try:
                    _write_state_file({
                        "state": "cancelled",
                        "steps": list(steps),
                        "step": current_step,
                        "error": "",
                        "updated": now_iso(),
                    })
                except OSError:
                    pass
    except Exception as exc:  # noqa: BLE001
        err_msg = str(exc) or type(exc).__name__
        log.info("MinerU 安装失败（step=%s）：%s", current_step, err_msg)
        with _lock:
            if _run_id != run_id or cancel_event.is_set():
                return
            _state = "failed"
            _step = current_step
            _error = err_msg
            _proc = None
            try:
                _write_state_file({
                    "state": "failed",
                    "steps": list(steps),
                    "step": current_step,
                    "error": err_msg,
                    "updated": now_iso(),
                })
            except OSError:
                pass


def start(settings: dict | None = None) -> dict:
    """在后台启动 MinerU 一键安装，立即返回当前状态。"""
    global _run_id, _thread, _cancel_event, _proc, _state, _steps, _step, _line, _error, _loaded_path

    with _lock:
        if _is_running_locked():
            return _status_locked()

        if not is_supported():
            raise ValueError(tr("当前系统暂不支持一键安装 MinerU"))

        persisted = _recover_persisted_locked()
        incomplete = persisted is not None and persisted.get("state") != "done"
        has_mineru = bool(mineru_local.find())
        if has_mineru and not incomplete:
            raise ValueError(tr("已经装好了"))

        free = shutil.disk_usage(Path.home()).free
        if free < _MIN_FREE_BYTES:
            free_gb = f"{free / (1024 ** 3):.1f}"
            raise ValueError(tr("磁盘空间不够：装 MinerU 大约要 6 GB，现在只剩 {free} GB。", free=free_gb))

        if settings is None:
            from . import mineru
            settings = mineru.load_settings()
        tier = _download_tier(settings)
        steps = _estimate_steps(bool(find_uv()), has_mineru)

        _run_id += 1
        run_id = _run_id
        cancel_event = threading.Event()
        _cancel_event = cancel_event
        _proc = None
        _state = "running"
        _steps = list(steps)
        _step = steps[0]
        _line = ""
        _error = ""
        _loaded_path = _state_path()
        _write_state_file({
            "state": "running",
            "steps": list(steps),
            "step": steps[0],
            "error": "",
            "updated": now_iso(),
        })
        t = threading.Thread(
            target=_worker,
            args=(run_id, list(steps), tier, cancel_event),
            name="yanmo-mineru-install",
            daemon=True,
        )
        _thread = t
        log.info("开始安装 MinerU：steps=%s tier=%s", steps, tier)
        t.start()
        return _status_locked()


def cancel() -> dict:
    """取消正在进行的 MinerU 安装，向当前子进程整组发信号。"""
    global _proc, _state, _error
    proc = None
    thread = None
    with _lock:
        if not _is_running_locked():
            return _status_locked()
        if _cancel_event is not None:
            _cancel_event.set()
        proc = _proc
        thread = _thread
        _proc = None
        _state = "cancelled"
        _error = ""
        _write_state_file({
            "state": "cancelled",
            "steps": list(_steps),
            "step": _step,
            "error": "",
            "updated": now_iso(),
        })
    log.info("MinerU 安装已取消")
    if proc is not None:
        _terminate_proc(proc)
    if thread is not None and thread is not threading.current_thread():
        thread.join(timeout=2.0)
    with _lock:
        return _status_locked()
