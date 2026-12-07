"""研墨：本机 MinerU 一键安装单元测试。  python -m unittest tests.yanmo.test_mineru_install"""
from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import stat
import sys
import tarfile
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

from easyread.app import config
from easyread.yanmo import mineru, mineru_install, mineru_local


def _make_uv_tar_gz(uv_bytes: bytes = b"#!/bin/sh\necho fake-uv\n", top_dir: str = "uv-aarch64-apple-darwin") -> tuple[bytes, str]:
    """构造与官方发布包结构一致的 uv tar.gz（含 <dir>/uv 和额外文件）及 SHA-256。"""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        info = tarfile.TarInfo(f"{top_dir}/uv")
        info.size = len(uv_bytes)
        info.mode = 0o755
        tf.addfile(info, io.BytesIO(uv_bytes))

        extra = b"#!/bin/sh\necho uvx\n"
        info2 = tarfile.TarInfo(f"{top_dir}/uvx")
        info2.size = len(extra)
        info2.mode = 0o755
        tf.addfile(info2, io.BytesIO(extra))
    raw = buf.getvalue()
    return raw, hashlib.sha256(raw).hexdigest()


class _BlockingStream:
    """首块立刻吐出，随后阻塞直到被 release/close，用于稳定测试取消与并发启动。"""

    def __init__(self, first: bytes = b"working...\r", on_first=None):
        self._first = first
        self._on_first = on_first
        self._sent = False
        self._done = threading.Event()

    def read1(self, _n: int = 4096) -> bytes:
        if not self._sent:
            self._sent = True
            if self._on_first:
                self._on_first()
            return self._first
        self._done.wait(timeout=5)
        return b""

    read = read1

    def release(self) -> None:
        self._done.set()

    def close(self) -> None:
        self._done.set()


class _FakeInstallPopen:
    def __init__(self, cmd, env=None, stdout=None, stderr=None, start_new_session=False,
                 output: bytes = b"", returncode: int = 0, blocking: _BlockingStream | None = None):
        self.cmd = list(cmd)
        self.env = dict(env or {})
        self.start_new_session = start_new_session
        self.pid = 51515
        self._final_rc = returncode
        self._blocking = blocking
        self.stdout = blocking if blocking is not None else io.BytesIO(output)
        self.returncode = None if blocking is not None else returncode
        self.terminated = False
        self.killed = False

    def poll(self):
        return self.returncode

    def terminate(self):
        self.terminated = True
        self.returncode = -15
        if self._blocking is not None:
            self._blocking.release()

    def kill(self):
        self.killed = True
        self.returncode = -9
        if self._blocking is not None:
            self._blocking.release()

    def wait(self, timeout=None):
        if self._blocking is not None:
            self._blocking._done.wait(timeout=timeout if timeout is not None else 5)
        if self.returncode is None:
            self.returncode = self._final_rc
        return self.returncode


def _unwrap_cmd(cmd: list[str]) -> list[str]:
    if len(cmd) >= 4 and cmd[:4] == ["/bin/sh", "-c", mineru_local._WATCH, "sh"]:
        return cmd[4:]
    return cmd


class MinerUInstallTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.home = self.tmp / "home"
        self.home.mkdir()
        self.cfg_dir = self.tmp / "cfg"
        self.cfg_dir.mkdir()
        self._reset_state()
        self.addCleanup(self._reset_state)

        disk_ok = types.SimpleNamespace(total=100 * 1024**3, used=50 * 1024**3, free=50 * 1024**3)
        patches = [
            mock.patch.object(Path, "home", return_value=self.home),
            mock.patch.object(config, "CONFIG_PATH", self.cfg_dir / "config.json"),
            mock.patch.object(config, "LOG_PATH", self.cfg_dir / "easyread.log"),
            mock.patch("easyread.app.i18n.lang", lambda: "zh"),
            mock.patch.object(mineru_install, "_SYSTEM_UV_PATHS", ()),
            mock.patch.object(mineru_install, "_has_curl", return_value=True),
            mock.patch.object(mineru_install.sys, "platform", "darwin"),
            mock.patch.object(mineru_install.platform, "machine", return_value="arm64"),
            mock.patch.object(shutil, "which", return_value=None),
            mock.patch.object(shutil, "disk_usage", return_value=disk_ok),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    @staticmethod
    def _reset_state():
        mineru_install._size_cache = (0.0, 0)
        t = mineru_install._thread
        if t is not None and t.is_alive():
            if mineru_install._cancel_event is not None:
                mineru_install._cancel_event.set()
            t.join(timeout=3)
        with mineru_install._lock:
            mineru_install._thread = None
            mineru_install._cancel_event = None
            mineru_install._proc = None
            mineru_install._state = "idle"
            mineru_install._steps = []
            mineru_install._step = None
            mineru_install._line = ""
            mineru_install._error = ""
            mineru_install._loaded_path = None

    def _wait_done(self, timeout: float = 5.0) -> dict:
        t = mineru_install._thread
        if t is not None:
            t.join(timeout=timeout)
            self.assertFalse(t.is_alive(), "install worker thread did not finish")
        return mineru_install.status()

    def _make_exec(self, rel: str, content: bytes = b"#!/bin/sh\n") -> Path:
        p = self.home / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(content)
        os.chmod(p, 0o755)
        return p

    def test_three_steps_order_args_env_and_tier_mapping(self):
        tar_bytes, digest = _make_uv_tar_gz()
        sha_bytes = f"{digest}  uv-aarch64-apple-darwin.tar.gz\n".encode("utf-8")
        spawned: list[_FakeInstallPopen] = []

        def fake_popen(cmd, **kw):
            inner = _unwrap_cmd(list(cmd))
            if inner[0] == mineru_install._CURL_PATH:
                dest = Path(inner[inner.index("-o") + 1])
                url = inner[-1]
                dest.write_bytes(sha_bytes if url.endswith(".sha256") else tar_bytes)
                proc = _FakeInstallPopen(cmd, output=b"curl ok\n", **kw)
            elif "tool" in inner and "install" in inner:
                self._make_exec(".local/bin/mineru-kit")
                proc = _FakeInstallPopen(cmd, output=b"Installed mineru\n", **kw)
            else:
                proc = _FakeInstallPopen(cmd, output=b"Models ready\n", **kw)
            spawned.append(proc)
            return proc

        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            st0 = mineru_install.start({"tier": "advanced"})
            self.assertEqual(st0["state"], "running")
            self.assertEqual(st0["steps"], ["uv", "mineru", "models"])
            st = self._wait_done()

        self.assertEqual(st["state"], "done")
        self.assertFalse(st["incomplete"])
        self.assertTrue(st["has_uv"])
        self.assertEqual(len(spawned), 4)  # curl tar.gz, curl sha256, uv tool install, mineru-kit models download

        # 所有子进程在 posix 上都包一层 _WATCH 且设 YANMO_PID 和 start_new_session
        if os.name == "posix":
            for p in spawned:
                self.assertEqual(p.cmd[:4], ["/bin/sh", "-c", mineru_local._WATCH, "sh"])
                self.assertEqual(p.env.get("YANMO_PID"), str(os.getpid()))
                self.assertTrue(p.start_new_session)

        # 第 2 步：uv tool install --python 3.13 "mineru>=4.3,<5" + UV_TOOL_BIN_DIR
        uv_proc = spawned[2]
        uv_inner = _unwrap_cmd(uv_proc.cmd)
        self.assertEqual(uv_inner, [str(self.home / ".local" / "bin" / "uv"), "tool", "install", "--python", "3.13", "mineru>=4.3,<5"])
        self.assertEqual(uv_proc.env.get("UV_TOOL_BIN_DIR"), str(self.home / ".local" / "bin"))

        # 第 3 步：advanced 档位按 standard 下载，带 MINERU_TELEMETRY_DISABLED=1
        mod_proc = spawned[3]
        mod_inner = _unwrap_cmd(mod_proc.cmd)
        self.assertEqual(mod_inner, [str(self.home / ".local" / "bin" / "mineru-kit"), "models", "download", "--tier", "standard"])
        self.assertEqual(mod_proc.env.get("MINERU_TELEMETRY_DISABLED"), "1")
        # 不让 rich 按 80 列折行，错误消息留在一行；curl 不出进度、出错有原因
        self.assertEqual(uv_proc.env.get("COLUMNS"), "1000")
        self.assertEqual(mod_proc.env.get("COLUMNS"), "1000")
        self.assertIn("-fsSL", _unwrap_cmd(spawned[0].cmd))

        # 日志文件已写入
        log_file = self.cfg_dir / "mineru-install.log"
        self.assertTrue(log_file.is_file())
        log_text = log_file.read_text(encoding="utf-8")
        self.assertIn("Installed mineru", log_text)
        self.assertIn("Models ready", log_text)

        # 档位映射检查：basic -> basic，standard -> standard，advanced -> standard
        self.assertEqual(mineru_install._download_tier({"tier": "basic"}), "basic")
        self.assertEqual(mineru_install._download_tier({"tier": "standard"}), "standard")
        self.assertEqual(mineru_install._download_tier({"tier": "advanced"}), "standard")

        # 用 basic 再跑一次（通过写入未完成状态模拟续装），验证 --tier basic
        (self.cfg_dir / "yanmo-mineru-install.json").write_text(
            json.dumps({"state": "failed", "steps": ["models"], "step": "models", "error": "net", "updated": "2026-01-01"}),
            encoding="utf-8",
        )
        spawned.clear()
        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            mineru_install.start({"tier": "basic"})
            st_basic = self._wait_done()
        self.assertEqual(st_basic["state"], "done")
        self.assertEqual(_unwrap_cmd(spawned[0].cmd)[-2:], ["--tier", "basic"])

    def test_skip_existing_uv_and_skip_existing_mineru(self):
        self._make_exec(".local/bin/uv")
        spawned: list[_FakeInstallPopen] = []

        def fake_popen(cmd, **kw):
            inner = _unwrap_cmd(list(cmd))
            if "tool" in inner:
                self._make_exec(".local/bin/mineru-kit")
            proc = _FakeInstallPopen(cmd, output=b"ok\n", **kw)
            spawned.append(proc)
            return proc

        # 有 uv 时跳过第一步
        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            st0 = mineru_install.start({"tier": "standard"})
            self.assertEqual(st0["steps"], ["mineru", "models"])
            st = self._wait_done()
        self.assertEqual(st["state"], "done")
        self.assertEqual(len(spawned), 2)
        self.assertEqual(_unwrap_cmd(spawned[0].cmd)[1:3], ["tool", "install"])
        self.assertEqual(_unwrap_cmd(spawned[1].cmd)[1:3], ["models", "download"])

        # 有 mineru-kit 且有未完成记录时跳过第二步（只跑 models）
        (self.cfg_dir / "yanmo-mineru-install.json").write_text(
            json.dumps({"state": "cancelled", "steps": ["mineru", "models"], "step": "models", "error": "", "updated": "2026-01-01"}),
            encoding="utf-8",
        )
        spawned.clear()
        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            st1 = mineru_install.start({"tier": "standard"})
            self.assertEqual(st1["steps"], ["models"])
            st2 = self._wait_done()
        self.assertEqual(st2["state"], "done")
        self.assertEqual(len(spawned), 1)
        self.assertEqual(_unwrap_cmd(spawned[0].cmd)[1:3], ["models", "download"])

    def test_download_uv_sha256_verify_and_mismatch_cleanup(self):
        uv_payload = b"#!/bin/sh\necho real-uv-binary\n"
        tar_bytes, good_digest = _make_uv_tar_gz(uv_payload)
        bad_digest = "0" * 64

        def make_fake_urlopen(digest_to_serve: str):
            sha_body = f"{digest_to_serve}  uv-aarch64-apple-darwin.tar.gz\n".encode("utf-8")

            class _Resp:
                def __init__(self, data: bytes):
                    self._bio = io.BytesIO(data)

                def read(self, n: int = -1) -> bytes:
                    return self._bio.read(n)

                def __enter__(self):
                    return self

                def __exit__(self, *a):
                    return False

            def fake_urlopen(req, timeout=60):
                url = req.full_url if hasattr(req, "full_url") else str(req)
                return _Resp(sha_body if url.endswith(".sha256") else tar_bytes)

            return fake_urlopen

        # 先测校验值不对（同时走 urllib 分支）：失败、不留 uv、不留临时目录
        with mock.patch.object(mineru_install, "_has_curl", return_value=False), \
             mock.patch.object(mineru_install.urllib.request, "urlopen", side_effect=make_fake_urlopen(bad_digest)):
            mineru_install.start({"tier": "standard"})
            st_bad = self._wait_done()

        self.assertEqual(st_bad["state"], "failed")
        self.assertIn("SHA-256", st_bad["error"])
        self.assertFalse((self.home / ".local" / "bin" / "uv").exists())
        self.assertEqual([p for p in self.cfg_dir.iterdir() if p.is_dir()], [])

        # 再测校验值正确：只解压 uv 到 ~/.local/bin/uv 且权限 0o755，不解压 uvx，不留临时目录
        def fake_popen(cmd, **kw):
            inner = _unwrap_cmd(list(cmd))
            if "tool" in inner:
                self._make_exec(".local/bin/mineru-kit")
            return _FakeInstallPopen(cmd, output=b"ok\n", **kw)

        with mock.patch.object(mineru_install, "_has_curl", return_value=False), \
             mock.patch.object(mineru_install.urllib.request, "urlopen", side_effect=make_fake_urlopen(good_digest)), \
             mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            mineru_install.start({"tier": "standard"})
            st_ok = self._wait_done()

        self.assertEqual(st_ok["state"], "done")
        uv_dest = self.home / ".local" / "bin" / "uv"
        self.assertTrue(uv_dest.is_file())
        self.assertEqual(uv_dest.read_bytes(), uv_payload)
        self.assertEqual(stat.S_IMODE(uv_dest.stat().st_mode), 0o755)
        self.assertFalse((self.home / ".local" / "bin" / "uvx").exists())
        self.assertEqual([p for p in self.cfg_dir.iterdir() if p.is_dir()], [])

    def test_output_cr_lf_ansi_strip_and_nonzero_exit(self):
        self._make_exec(".local/bin/uv")
        raw_out = (
            b"\x1b[32mResolving dependencies...\x1b[0m\r"
            b"\x1b[36mDownloading 50%\x1b[0m\r"
            b"\x1b[31merror: connection reset by peer\x1b[0m\n"
        )

        def fake_popen(cmd, **kw):
            return _FakeInstallPopen(cmd, output=raw_out, returncode=2, **kw)

        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            mineru_install.start({"tier": "standard"})
            st = self._wait_done()

        self.assertEqual(st["state"], "failed")
        self.assertTrue(st["incomplete"])
        self.assertEqual(st["line"], "error: connection reset by peer")
        self.assertIn("安装 MinerU 程序", st["error"])
        self.assertIn("退出码 2", st["error"])
        self.assertIn("error: connection reset by peer", st["error"])
        self.assertNotIn("\x1b", st["line"])
        self.assertNotIn("\x1b", st["error"])

        log_text = (self.cfg_dir / "mineru-install.log").read_text(encoding="utf-8")
        # 同一行里用 \r 刷新的进度只记最后的样子
        self.assertNotIn("Resolving dependencies...", log_text)
        self.assertNotIn("Downloading 50%", log_text)
        self.assertIn("error: connection reset by peer", log_text)
        self.assertNotIn("\x1b", log_text)

    def test_cancel_signals_subprocess_and_sets_cancelled(self):
        self._make_exec(".local/bin/uv")
        started = threading.Event()
        procs: list[_FakeInstallPopen] = []

        def fake_popen(cmd, **kw):
            stream = _BlockingStream(b"Downloading wheel 12%\r", on_first=started.set)
            proc = _FakeInstallPopen(cmd, blocking=stream, **kw)
            procs.append(proc)
            return proc

        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            mineru_install.start({"tier": "standard"})
            self.assertTrue(started.wait(timeout=3))
            st = mineru_install.cancel()

        self.assertEqual(len(procs), 1)
        self.assertTrue(procs[0].terminated)
        self.assertEqual(st["state"], "cancelled")
        self.assertTrue(st["incomplete"])
        saved = json.loads((self.cfg_dir / "yanmo-mineru-install.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["state"], "cancelled")

    def test_precondition_errors_and_no_duplicate_start(self):
        # 磁盘空间不够
        low_disk = types.SimpleNamespace(total=100 * 1024**3, used=95 * 1024**3, free=int(5.3 * 1024**3))
        with mock.patch.object(shutil, "disk_usage", return_value=low_disk):
            with self.assertRaises(ValueError) as ctx:
                mineru_install.start({"tier": "standard"})
        self.assertIn("5.3 GB", str(ctx.exception))
        self.assertIn("6 GB", str(ctx.exception))

        # 不支持的平台
        with mock.patch.object(mineru_install.sys, "platform", "win32"):
            self.assertFalse(mineru_install.status()["supported"])
            with self.assertRaises(ValueError):
                mineru_install.start({"tier": "standard"})

        # 已经装好且没有未完成记录
        self._make_exec(".local/bin/mineru-kit")
        self.assertFalse(mineru_install.status()["incomplete"])
        with self.assertRaises(ValueError) as ctx2:
            mineru_install.start({"tier": "standard"})
        self.assertIn("已经装好了", str(ctx2.exception))

        # 正在装时再 start 不重复开
        (self.home / ".local" / "bin" / "mineru-kit").unlink()
        self._make_exec(".local/bin/uv")
        started = threading.Event()
        procs: list[_FakeInstallPopen] = []

        def fake_popen(cmd, **kw):
            stream = _BlockingStream(b"installing...\r", on_first=started.set)
            proc = _FakeInstallPopen(cmd, blocking=stream, **kw)
            procs.append(proc)
            return proc

        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            st1 = mineru_install.start({"tier": "standard"})
            self.assertTrue(started.wait(timeout=3))
            st2 = mineru_install.start({"tier": "standard"})
            self.assertEqual(st1["state"], "running")
            self.assertEqual(st2["state"], "running")
            self.assertEqual(len(procs), 1)
            mineru_install.cancel()

    def test_state_file_restart_recovery_and_incomplete(self):
        # 没有任何状态文件（哪怕手动装了 mineru-kit）：incomplete 为 False
        self._make_exec(".local/bin/mineru-kit")
        st_idle = mineru_install.status()
        self.assertEqual(st_idle["state"], "idle")
        self.assertFalse(st_idle["incomplete"])

        # 模拟重启后磁盘上留着 running：自动转为 failed，incomplete 为 True
        state_path = self.cfg_dir / "yanmo-mineru-install.json"
        state_path.write_text(
            json.dumps({"state": "running", "steps": ["mineru", "models"], "step": "models", "error": "", "updated": "2026-01-01"}),
            encoding="utf-8",
        )
        st_rec = mineru_install.status()
        self.assertEqual(st_rec["state"], "failed")
        self.assertTrue(st_rec["incomplete"])
        self.assertIn("继续安装", st_rec["error"])
        persisted = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(persisted["state"], "failed")

        # 装完后 state 是 done，incomplete 为 False
        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=lambda cmd, **kw: _FakeInstallPopen(cmd, output=b"ok\n", **kw)):
            mineru_install.start({"tier": "standard"})
            st_done = self._wait_done()
        self.assertEqual(st_done["state"], "done")
        self.assertFalse(st_done["incomplete"])

    def test_done_adds_local_service_only_when_missing_and_keeps_enabled(self):
        self._make_exec(".local/bin/uv")
        self._make_exec(".local/bin/mineru-kit")

        # 先设为只有远端地址、且总开关关闭
        mineru.save_settings({
            "enabled": False,
            "tier": "standard",
            "services": [{"url": "https://mineru.example.com", "local": False, "key": ""}],
        })
        (self.cfg_dir / "yanmo-mineru-install.json").write_text(
            json.dumps({"state": "failed", "steps": ["models"], "step": "models", "error": "x", "updated": "2026-01-01"}),
            encoding="utf-8",
        )

        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=lambda cmd, **kw: _FakeInstallPopen(cmd, output=b"done\n", **kw)):
            mineru_install.start()
            st = self._wait_done()
        self.assertEqual(st["state"], "done")

        saved = mineru.load_settings()
        self.assertFalse(saved["enabled"])
        self.assertEqual(len(saved["services"]), 2)
        self.assertEqual(saved["services"][1], {"url": "http://127.0.0.1:18800", "local": True, "key": ""})

        # 已有本机地址（如 localhost:19999）时不再重复添加
        mineru.save_settings({
            "enabled": False,
            "services": [{"url": "http://localhost:19999", "local": True, "key": ""}],
        })
        (self.cfg_dir / "yanmo-mineru-install.json").write_text(
            json.dumps({"state": "cancelled", "steps": ["models"], "step": "models", "error": "", "updated": "2026-01-01"}),
            encoding="utf-8",
        )
        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=lambda cmd, **kw: _FakeInstallPopen(cmd, output=b"done\n", **kw)):
            mineru_install.start()
            self._wait_done()

        saved2 = mineru.load_settings()
        self.assertFalse(saved2["enabled"])
        self.assertEqual(saved2["services"], [{"url": "http://localhost:19999", "local": True, "key": ""}])


    def test_progress_updates_line_but_logs_final_and_reports_model_size(self):
        self._make_exec(".local/bin/uv")
        self._make_exec(".local/bin/mineru-kit")
        models = self.home / ".mineru" / "models" / "repo"
        (models / ".cache").mkdir(parents=True)
        (models / "a.bin").write_bytes(b"x" * 3000)
        (models / ".cache" / "b.incomplete").write_bytes(b"y" * 1000)
        (self.cfg_dir / "yanmo-mineru-install.json").write_text(
            json.dumps({"state": "cancelled", "steps": ["models"], "step": "models", "error": "", "updated": "2026-01-01"}),
            encoding="utf-8",
        )
        started = threading.Event()

        def fake_popen(cmd, **kw):
            stream = _BlockingStream(b"Fetching 3 files\nmodel.gguf 10%\rmodel.gguf 40%\r", on_first=started.set)
            return _FakeInstallPopen(cmd, blocking=stream, **kw)

        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            mineru_install.start({"tier": "standard"})
            self.assertTrue(started.wait(timeout=3))
            for _ in range(50):
                st = mineru_install.status()
                if st["line"] == "model.gguf 40%":
                    break
                time.sleep(0.02)
            self.assertEqual(st["state"], "running")
            self.assertEqual(st["step"], "models")
            self.assertEqual(st["line"], "model.gguf 40%")
            self.assertEqual(st["downloaded"], 4000)
            mineru_install.cancel()

        log_text = (self.cfg_dir / "mineru-install.log").read_text(encoding="utf-8")
        self.assertIn("Fetching 3 files", log_text)
        self.assertNotIn("model.gguf 10%", log_text)

    def test_install_counts_as_done_when_adding_local_service_fails(self):
        self._make_exec(".local/bin/uv")
        self._make_exec(".local/bin/mineru-kit")
        (self.cfg_dir / "yanmo-mineru-install.json").write_text(
            json.dumps({"state": "failed", "steps": ["models"], "step": "models", "error": "x", "updated": "2026-01-01"}),
            encoding="utf-8",
        )
        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=lambda cmd, **kw: _FakeInstallPopen(cmd, output=b"done\n", **kw)), \
             mock.patch.object(mineru, "ensure_local_service", side_effect=OSError("disk full")):
            mineru_install.start({"tier": "standard"})
            st = self._wait_done()
        self.assertEqual(st["state"], "done")
        self.assertFalse(st["incomplete"])

    def test_new_step_does_not_show_previous_step_line(self):
        self._make_exec(".local/bin/uv")
        started = threading.Event()

        def fake_popen(cmd, **kw):
            inner = _unwrap_cmd(cmd)
            if "tool" in inner:
                # 第 2 步装完时 uv 留下一句警告，然后造出 mineru-kit
                self._make_exec(".local/bin/mineru-kit")
                return _FakeInstallPopen(cmd, output=b"warning: bin is not on your PATH\n", **kw)
            stream = _BlockingStream(b"", on_first=started.set)
            return _FakeInstallPopen(cmd, blocking=stream, **kw)

        with mock.patch.object(mineru_install.subprocess, "Popen", side_effect=fake_popen):
            mineru_install.start({"tier": "standard"})
            self.assertTrue(started.wait(timeout=3))
            st = mineru_install.status()
            self.assertEqual(st["step"], "models")
            self.assertEqual(st["line"], "")
            mineru_install.cancel()

if __name__ == "__main__":
    unittest.main()
