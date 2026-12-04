"""研墨：任务监控。  python -m unittest tests.yanmo.test_tasks"""
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from easyread.library.library import Library
from easyread.library.store import write_json_atomic
from easyread.yanmo import paths, tasks


def ago(**kw) -> str:
    return (datetime.now(timezone.utc) - timedelta(**kw)).astimezone().isoformat(timespec="milliseconds")


class FakeJobs:
    def __init__(self):
        self.lock = threading.Lock()
        self.cancels = {}
        self.stopped = []

    def stop_model_work(self, ids):
        self.stopped.append(ids)
        return len(ids)


class TasksTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.lib = Library(Path(tmp.name) / "library")
        self.lib.root.mkdir(parents=True, exist_ok=True)
        self.jobs = FakeJobs()
        self.addCleanup(tasks._titles.clear)

    def paths_file(self, rows):
        paths._file(self.lib.root).parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(paths._file(self.lib.root), {"paths": rows})

    def paper(self, pid, job, **meta):
        folder = self.lib.root / pid
        folder.mkdir(parents=True)
        write_json_atomic(folder / "paper.json", {"meta": {"title_en": "Attention Is All You Need", **meta}, "blocks": []})
        write_json_atomic(folder / "item.json", {})
        write_json_atomic(folder / "job.json", job)
        self.jobs.cancels[pid] = threading.Event()

    def test_paths_running_and_recently_finished(self):
        self.paths_file([
            {"id": "run", "topic": "ViT", "state": "running", "stage": "正在等模型排顺序…", "created": ago(minutes=2), "model": "Gemini", "steps": []},
            {"id": "new", "topic": "扩散", "state": "done", "finished": ago(minutes=3), "steps": [{"ref": "lib:a"}, {"ref": "lib:b"}]},
            {"id": "bad", "topic": "<x>", "state": "error", "error": "额度用完了", "finished": ago(hours=1), "steps": []},
            {"id": "old", "topic": "旧的", "state": "done", "finished": ago(hours=30), "steps": []},
            {"id": "legacy", "topic": "以前版本", "state": "done", "steps": []},
        ])
        with mock.patch.dict(paths._running, {"run": threading.Event()}):
            out = tasks.overview(self.lib, self.jobs)
        self.assertEqual(out["running"], 1)
        self.assertEqual([t["id"] for t in out["tasks"]], ["run", "new", "bad"], "running first, then newest finished; old and legacy ones left out")
        run, new, bad = out["tasks"]
        self.assertEqual((run["kind"], run["stage"], run["model"], run["cancel"], run["finished"]), ("path", "正在等模型排顺序…", "Gemini", True, ""))
        self.assertEqual((new["count"], new["url"], new["cancel"], new["stage"]), (2, "/research#path/new", False, ""))
        self.assertEqual(bad["error"], "额度用完了")

    def test_interrupted_path_is_not_listed_as_running(self):
        self.paths_file([{"id": "dead", "topic": "t", "state": "running", "created": ago(minutes=5), "steps": []}])
        out = tasks.overview(self.lib, self.jobs)
        self.assertEqual(out, {"tasks": [], "running": 0}, "no thread behind it and no finish time: nothing to watch")

    def test_corrupt_paths_file_does_not_hide_translations(self):
        paths._file(self.lib.root).parent.mkdir(parents=True, exist_ok=True)
        paths._file(self.lib.root).write_text("{broken", encoding="utf-8")
        self.paper("p0000001", {"type": "translate", "state": "running", "done": 1, "total": 4})
        self.assertEqual([t["kind"] for t in tasks.overview(self.lib, self.jobs)["tasks"]], ["translate"])

    def test_running_translations_with_progress_and_titles(self):
        self.paper("p0000001", {"type": "translate", "state": "running", "message": "正在翻译第 3 页", "done": 2, "total": 12, "model": "neon"},
                   title_zh="注意力就是一切", target="zh")
        self.paper("p0000002", {"type": "prepare", "state": "running"})
        self.paper("p0000003", {"type": "read", "state": "queued"})
        self.paper("p0000004", {"type": "figure-images", "state": "running", "done": 0, "total": 3})
        out = tasks.overview(self.lib, self.jobs)
        got = {t["id"]: t for t in out["tasks"]}
        self.assertEqual(set(got), {"p0000001", "p0000004"}, "rendering pages only (prepare) and queued jobs are not listed")
        t = got["p0000001"]
        self.assertEqual((t["kind"], t["done"], t["total"], t["url"], t["cancel"]), ("translate", 2, 12, "/read/p0000001", True))
        self.assertEqual((t["paper"]["title_zh"], t["paper"]["title_en"], t["paper"]["target"]), ("注意力就是一切", "Attention Is All You Need", "zh"))
        self.assertEqual(got["p0000004"]["kind"], "figures")
        self.assertEqual(out["running"], 2)

    def test_titles_are_cached_between_polls(self):
        self.paper("p0000001", {"type": "translate", "state": "running", "done": 0, "total": 3})
        tasks.overview(self.lib, self.jobs)
        write_json_atomic(self.lib.root / "p0000001" / "paper.json", {"meta": {"title_en": "Renamed"}, "blocks": []})
        self.assertEqual(tasks.overview(self.lib, self.jobs)["tasks"][0]["paper"]["title_en"], "Attention Is All You Need")
        with mock.patch.object(tasks, "_TITLE_TTL", 0):
            self.assertEqual(tasks.overview(self.lib, self.jobs)["tasks"][0]["paper"]["title_en"], "Renamed")

    def test_without_jobs_only_paths(self):
        self.paper("p0000001", {"type": "translate", "state": "running"})
        self.assertEqual(tasks.overview(self.lib)["tasks"], [])

    def test_cancel_goes_to_the_right_place(self):
        ev = threading.Event()
        with mock.patch.dict(paths._running, {"run": ev}):
            tasks.cancel(self.lib, self.jobs, "path", "run")
        self.assertTrue(ev.is_set())
        self.assertEqual(tasks.cancel(self.lib, self.jobs, "translate", "p0000001")["stopped"], 1)
        self.assertEqual(self.jobs.stopped, [["p0000001"]])
        with self.assertRaises(ValueError):
            tasks.cancel(self.lib, self.jobs, "nope", "x")


if __name__ == "__main__":
    unittest.main()
