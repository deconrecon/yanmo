"""研墨：接口一直只发保活或思考片段时，翻译调用不能无限等。  python -m unittest tests.yanmo.test_api_deadline"""
import threading
import time
import unittest
from unittest import mock

from easyread.engines import openai_api
from easyread.engines.engines import EngineError

THINK = b'data: {"choices":[{"delta":{"reasoning_content":"\\u60f3"}}]}\n'
SAY = b'data: {"choices":[{"delta":{"content":"\\u8bd1"}}]}\n'
DONE = b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n'


class FakeStream:
    """一直往下发的流：lines 用完就重复最后一行（像本地推理服务的思考片段、保活）。"""
    headers = {"Content-Type": "text/event-stream"}

    def __init__(self, lines, forever=True):
        self.lines, self.forever, self.closed = lines, forever, threading.Event()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.closed.set()

    def __iter__(self):
        i = 0
        while i < len(self.lines) or self.forever:
            yield self.lines[min(i, len(self.lines) - 1)]
            yield b"\n"
            i += 1
            time.sleep(0.02)


class DeadlineTest(unittest.TestCase):
    def fetch(self, stream, **o):
        with mock.patch.object(openai_api, "_open", return_value=stream):
            return openai_api._fetch({"model": "m", **o}, {"stream": True}, threading.Event())

    def test_only_thinking_stops_after_the_read_timeout_and_frees_the_server(self):
        stream = FakeStream([THINK])
        started = time.monotonic()
        with self.assertRaisesRegex(EngineError, "还没开始回答"):
            self.fetch(stream, timeout=1)
        self.assertLess(time.monotonic() - started, 3)
        self.assertTrue(stream.closed.wait(2), "the connection is closed so a one-request local server can take the next page")

    def test_answer_that_never_ends_stops_at_the_total_limit(self):
        stream = FakeStream([THINK, SAY])
        with mock.patch.object(openai_api, "_TOTAL", 1):
            with self.assertRaisesRegex(EngineError, "还没回答完"):
                self.fetch(stream, timeout=1)
        self.assertTrue(stream.closed.wait(2))

    def test_normal_answer_and_cancel_still_work(self):
        self.assertEqual(self.fetch(FakeStream([THINK, SAY, SAY, DONE], forever=False), timeout=1)[0], "译译")
        cancel, stream = threading.Event(), FakeStream([THINK])
        threading.Timer(0.2, cancel.set).start()
        with mock.patch.object(openai_api, "_open", return_value=stream):
            with self.assertRaises(openai_api.Cancelled):
                openai_api._fetch({"model": "m"}, {"stream": True}, cancel)
        self.assertTrue(stream.closed.wait(2))


if __name__ == "__main__":
    unittest.main()
