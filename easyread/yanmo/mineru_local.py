"""研墨：本机 MinerU（mineru-kit）服务自动启动与空闲停止管理。

只管理由研墨自己启动的本机 api-server 进程：
- 地址为 127.0.0.1 / localhost、开启自动启动、当前连不上且本机已装 mineru-kit 时自动拉起；
- 空闲 10 分钟自动停止以释放内存，应用退出时（atexit）一并停止；
- 用户自己在外部启动的 MinerU 服务从不干涉、从不停止。
"""
from __future__ import annotations

import atexit
import os
import shutil
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from ..app import config
from ..app.i18n import tr
from ..app.log import log
from ..engines import engines

DEFAULT_PORT = 18800
IDLE_SECONDS = 600
START_TIMEOUT = 180
_POLL_STEP = 0.5

_lock = threading.RLock()
_start_lock = threading.Lock()
_proc: subprocess.Popen | None = None
_port: int = DEFAULT_PORT
_tier: str = "standard"
_last_used: float = 0.0
_idle_timer: threading.Timer | None = None
_log_fh = None
_atexit_registered = False
_REAL_POPEN = subprocess.Popen  # 只对真正起起来的进程按进程组发信号

# 研墨的后端被桌面版用 SIGTERM 直接结束时 atexit 不会跑。外面套一层 sh：研墨进程没了就停掉 MinerU，
# 免得它带着几 GB 模型一直挂在后台。研墨自己停它时按进程组发信号，sh 和 MinerU 一起结束。
_WATCH = (
    '"$@" & c=$!; '
    'while kill -0 "$YANMO_PID" 2>/dev/null && kill -0 "$c" 2>/dev/null; do sleep 2; done; '
    'kill "$c" 2>/dev/null; wait "$c"'
)


def find() -> str | None:
    """查找本机 mineru-kit 可执行文件路径。"""
    hit = shutil.which("mineru-kit")
    if hit:
        return hit
    candidate = Path.home() / ".local" / "bin" / "mineru-kit"
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return str(candidate)
    return None


def is_local_url(url: str) -> bool:
    """判断服务地址是否指向本机（127.0.0.1 或 localhost）。"""
    try:
        host = (urllib.parse.urlparse(str(url or "")).hostname or "").lower()
    except ValueError:
        return False
    return host in ("127.0.0.1", "localhost")


def _port_of(url: str) -> int:
    try:
        parsed = urllib.parse.urlparse(str(url or ""))
        if parsed.port:
            return int(parsed.port)
    except ValueError:
        pass
    return DEFAULT_PORT


def _log_path() -> Path:
    return config.LOG_PATH.with_name("mineru-server.log")


def _reachable(url: str, timeout: float = 2.0) -> bool:
    """检查本机 MinerU 服务是否已可接受 HTTP 请求。"""
    base = str(url or "").rstrip("/")
    if not base:
        return False
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for suffix in ("/v1/health", "/openapi.json", "/health"):
        req = urllib.request.Request(f"{base}{suffix}", method="GET")
        try:
            with opener.open(req, timeout=timeout) as resp:
                if 200 <= getattr(resp, "status", 200) < 300:
                    return True
        except urllib.error.HTTPError:
            continue
        except OSError:
            return False
    return False


def _cleanup_dead_proc_locked() -> None:
    global _proc, _log_fh
    if _proc is not None and _proc.poll() is not None:
        _proc = None
        if _log_fh is not None:
            try:
                _log_fh.close()
            except OSError:
                pass
            _log_fh = None


def _cancel_timer_locked() -> None:
    global _idle_timer
    if _idle_timer is not None:
        _idle_timer.cancel()
        _idle_timer = None


def _arm_idle_timer_locked() -> None:
    global _idle_timer
    _cancel_timer_locked()
    if _proc is None or _proc.poll() is not None:
        return
    delay = max(0.05, float(IDLE_SECONDS))
    t = threading.Timer(delay, _check_idle)
    t.daemon = True
    _idle_timer = t
    t.start()


def touch() -> None:
    """记录一次使用，顺延空闲停止倒计时（仅对研墨启动的服务有效）。"""
    global _last_used
    with _lock:
        _cleanup_dead_proc_locked()
        if _proc is None:
            return
        _last_used = time.monotonic()
        _arm_idle_timer_locked()


def _signal(proc, sig) -> None:
    """研墨启动的服务按进程组结束（外层 sh 和 MinerU 一起）；拿不到进程组时只结束这个进程。"""
    if os.name == "posix" and isinstance(proc, _REAL_POPEN):
        try:
            os.killpg(proc.pid, sig)
            return
        except (ProcessLookupError, PermissionError):
            pass
    if sig == getattr(signal, "SIGKILL", None):
        proc.kill()
    else:
        proc.terminate()


def _group_gone(proc, timeout: float) -> bool:
    """等研墨启动的那一组进程都退出；不是真进程（测试替身）直接算已退出。"""
    if not (os.name == "posix" and isinstance(proc, _REAL_POPEN)):
        return True
    deadline = time.monotonic() + timeout
    while True:
        try:
            os.killpg(proc.pid, 0)
        except (ProcessLookupError, PermissionError):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.2)


def _stop_owned_locked() -> bool:
    """停掉研墨自己启动的进程；不是研墨启动的什么都不做。"""
    global _proc, _log_fh
    _cancel_timer_locked()
    _cleanup_dead_proc_locked()
    if _proc is None:
        return False
    proc = _proc
    _proc = None
    try:
        _signal(proc, signal.SIGTERM)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        # 外层 sh 一退 wait 就返回了，MinerU 自己收尾还要一两秒；等整组退干净，不然状态页会把还没退完的它当成别人启动的
        if proc.poll() is None or not _group_gone(proc, 8):
            _signal(proc, signal.SIGKILL)
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                pass
            _group_gone(proc, 3)
    except OSError:
        pass
    finally:
        if _log_fh is not None:
            try:
                _log_fh.close()
            except OSError:
                pass
            _log_fh = None
    return True


def _check_idle(now: float | None = None) -> bool:
    """空闲定时器回调：超过 IDLE_SECONDS 未用则停掉研墨启动的服务。"""
    with _lock:
        _cleanup_dead_proc_locked()
        if _proc is None:
            return False
        cur = time.monotonic() if now is None else now
        elapsed = cur - _last_used
        if elapsed >= IDLE_SECONDS:
            log.info("本机 MinerU 服务空闲超时，自动停止释放内存（port=%s）", _port)
            return _stop_owned_locked()
        # 期间被续期过，按剩余时间重新定时
        _cancel_timer_locked()
        remaining = max(0.05, IDLE_SECONDS - elapsed)
        t = threading.Timer(remaining, _check_idle)
        t.daemon = True
        _idle_timer = t
        t.start()
        return False


def _atexit_stop() -> None:
    with _lock:
        _stop_owned_locked()


def _preferred_port_and_tier(settings: dict | None = None) -> tuple[int, str]:
    if settings is None:
        from . import mineru
        settings = mineru.load_settings()
    tier = str(settings.get("tier") or "standard")
    for svc in settings.get("services") or []:
        if isinstance(svc, dict) and is_local_url(svc.get("url") or ""):
            return _port_of(svc["url"]), tier
    return DEFAULT_PORT, tier


def status(settings: dict | None = None) -> dict:
    """返回本机 mineru-kit 安装与运行状态。"""
    with _lock:
        _cleanup_dead_proc_locked()
        ours = _proc is not None
        if ours:
            port = _port
        else:
            port, _ = _preferred_port_and_tier(settings)
    url = f"http://127.0.0.1:{port}"
    running = True if ours else _reachable(url)
    return {
        "installed": find(),
        "running": running,
        "ours": ours,
        "port": port,
        "url": url,
    }


def _launch_and_wait(exe: str, port: int, tier: str, cancel=None) -> tuple[bool, str]:
    """持启动锁拉起 mineru-kit api-server，最多等 START_TIMEOUT 秒直到可连上。"""
    global _proc, _port, _tier, _last_used, _log_fh, _atexit_registered
    url = f"http://127.0.0.1:{port}"
    with _start_lock:
        if _reachable(url):
            with _lock:
                _cleanup_dead_proc_locked()
                if _proc is not None and _port == port:
                    _last_used = time.monotonic()
                    _arm_idle_timer_locked()
            return True, ""

        with _lock:
            _cleanup_dead_proc_locked()
            if _proc is not None and _port != port:
                _stop_owned_locked()

        log_file = _log_path()
        log_file.parent.mkdir(parents=True, exist_ok=True)
        cmd = [exe, "api-server", "--host", "127.0.0.1", "--port", str(port), "--tier", tier]
        env = {**os.environ, "MINERU_TELEMETRY_DISABLED": "1"}
        if os.name == "posix":
            env["YANMO_PID"] = str(os.getpid())
            cmd = ["/bin/sh", "-c", _WATCH, "sh", *cmd]

        try:
            fh = open(log_file, "a", encoding="utf-8")
        except OSError as exc:
            return False, tr("无法打开 MinerU 日志文件：{err}", err=str(exc))

        try:
            proc = subprocess.Popen(
                cmd,
                env=env,
                stdout=fh,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
        except OSError as exc:
            try:
                fh.close()
            except OSError:
                pass
            return False, tr("启动本机 MinerU 服务失败：{err}", err=str(exc))

        with _lock:
            _proc = proc
            _port = port
            _tier = tier
            _log_fh = fh
            _last_used = time.monotonic()
            if not _atexit_registered:
                atexit.register(_atexit_stop)
                _atexit_registered = True

        log.info("已启动本机 MinerU 服务：port=%s tier=%s pid=%s", port, tier, getattr(proc, "pid", "?"))
        deadline = time.monotonic() + START_TIMEOUT
        while time.monotonic() < deadline:
            if cancel is not None and cancel.is_set():
                raise engines.Cancelled()
            if proc.poll() is not None:
                code = proc.returncode
                with _lock:
                    if _proc is proc:
                        _cleanup_dead_proc_locked()
                return False, tr("本机 MinerU 服务已退出（退出码 {code}），请查看 mineru-server.log", code=code)
            if _reachable(url):
                with _lock:
                    _last_used = time.monotonic()
                    _arm_idle_timer_locked()
                return True, ""
            time.sleep(_POLL_STEP)

        with _lock:
            if _proc is proc:
                _stop_owned_locked()
        return False, tr("本机 MinerU 服务启动超时（{sec} 秒）", sec=START_TIMEOUT)


def ensure(service: dict, settings: dict, cancel=None) -> bool:
    """服务为本机地址、开着自动启动、连不上且本机装了 mineru-kit 时自动拉起。"""
    url = str((service or {}).get("url") or "").strip().rstrip("/")
    if not url or not is_local_url(url):
        return False
    port = _port_of(url)
    if _reachable(url):
        with _lock:
            _cleanup_dead_proc_locked()
            if _proc is not None and _port == port:
                _last_used = time.monotonic()
                _arm_idle_timer_locked()
        return True
    if not (settings or {}).get("autostart", True):
        return False
    exe = find()
    if not exe:
        return False
    tier = str((settings or {}).get("tier") or "standard")
    ok, err = _launch_and_wait(exe, port, tier, cancel=cancel)
    if not ok and err:
        log.warning("自动启动本机 MinerU 失败：%s", err)
    return ok


def start(settings: dict | None = None) -> dict:
    """设置页“启动本机服务”按钮调用；失败抛 ValueError。"""
    if settings is None:
        from . import mineru
        settings = mineru.load_settings()
    port, tier = _preferred_port_and_tier(settings)
    url = f"http://127.0.0.1:{port}"
    if _reachable(url):
        touch()
        return status(settings)
    exe = find()
    if not exe:
        raise ValueError(tr("本机未安装 mineru-kit，请先安装后再启动"))
    ok, err = _launch_and_wait(exe, port, tier)
    if not ok:
        raise ValueError(err or tr("启动本机 MinerU 服务失败"))
    return status(settings)


def stop() -> dict:
    """设置页“停止本机服务”按钮调用；只停研墨自己启动的服务。"""
    with _lock:
        _stop_owned_locked()
    return status()
