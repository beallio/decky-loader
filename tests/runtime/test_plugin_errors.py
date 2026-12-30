"""Worker logging for method failures and reporting of _main failures."""
import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from test_worker_imports import _fake_sdk_modules, _load_sandboxed_plugin


def _fake_modules():
    modules = _fake_sdk_modules(Path(tempfile.gettempdir()))
    modules["decky_loader.plugin.messages"].SocketMessageType.PLUGIN_ERROR = 3
    return modules


def _plugin_class():
    class Helper:
        def inner(self, value=None):
            raise RuntimeError("zz nested helper failure")

    class Plugin:
        async def boom(self, value=None):
            Helper().inner(value)

    return Plugin


class WorkerMethodErrorLogTests(unittest.IsolatedAsyncioTestCase):
    async def _call(self, api_version: int, payload: dict):
        modules = _fake_modules()
        with mock.patch.dict(sys.modules, modules), mock.patch.object(sys, "path", list(sys.path)):
            sandbox = _load_sandboxed_plugin()
            plugin = sandbox.SandboxedPlugin(
                "Error Plugin", True, [], "main.py", "error-plugin", "/tmp", "1.0.0", "author", api_version
            )
            plugin.Plugin = _plugin_class()() if api_version > 0 else _plugin_class()
            with self.assertLogs(plugin.log, level="ERROR") as captured:
                response = await plugin.on_new_message(json.dumps(payload))
            return json.loads(response), captured.records

    async def test_api_1_method_failure_logs_traceback_without_arguments(self):
        response, records = await self._call(
            1, {"id": "1", "method": "boom", "args": ["private-argument-value"]}
        )
        self.assertEqual(response, {"type": "response", "res": "zz nested helper failure", "success": False, "id": "1"})
        self.assertEqual(len(records), 1)
        log = records[0].getMessage()
        self.assertIn("Error Plugin", log)
        self.assertIn("boom", log)
        self.assertIn("in inner", log)
        self.assertIn("raise RuntimeError", log)
        self.assertNotIn("private-argument-value", log)

    async def test_api_0_legacy_method_failure_logs_traceback_without_arguments(self):
        response, records = await self._call(
            0, {"id": "2", "method": "boom", "args": {"value": "private-argument-value"}, "legacy": True}
        )
        self.assertEqual(response, {"type": "response", "res": "zz nested helper failure", "success": False, "id": "2"})
        self.assertEqual(len(records), 1)
        log = records[0].getMessage()
        self.assertIn("Error Plugin", log)
        self.assertIn("boom", log)
        self.assertIn("in inner", log)
        self.assertIn("raise RuntimeError", log)
        self.assertNotIn("private-argument-value", log)


class _CollectingLoop:
    def __init__(self):
        self.coroutines = []

    def add_signal_handler(self, *_args):
        return None

    def run_until_complete(self, coroutine):
        return asyncio.run(coroutine)

    def create_task(self, coroutine):
        self.coroutines.append(coroutine)
        return coroutine

    def run_forever(self):
        return None

    def close(self):
        return None


class _FakeSocket:
    def __init__(self):
        self.messages: list[str] = []

    async def write_single_line_server(self, message: str):
        self.messages.append(message)

    async def setup_server(self, _callback):
        return None


async def _run_observer(coroutine, cancel: bool):
    task = asyncio.create_task(coroutine)
    if cancel:
        await asyncio.sleep(0)
        task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass


class WorkerMainFailureTests(unittest.TestCase):
    def _start(self, main_source: str, api_version: int = 1):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name)
        main = base / "main.py"
        main.write_text("import asyncio\nclass Plugin:\n    async def _main(self):\n" + main_source)
        loop = _CollectingLoop()
        socket = _FakeSocket()
        with mock.patch.dict(sys.modules, _fake_modules()), \
                mock.patch.dict(os.environ, {}, clear=False), \
                mock.patch.object(sys, "path", list(sys.path)):
            sandbox = _load_sandboxed_plugin()
            sandbox.new_event_loop = lambda: loop
            sandbox.set_event_loop = lambda _loop: None
            sandbox.get_event_loop = lambda: loop
            plugin = sandbox.SandboxedPlugin(
                "Main Plugin", False, [], str(main), base.name, str(base), "2.0.0", "author", api_version
            )
            plugin.initialize(socket)
            observer, setup = loop.coroutines
            return observer, setup, socket

    def _run_tasks(self, observer, setup, cancel=False):
        asyncio.run(_run_observer(observer, cancel))
        asyncio.run(setup)

    def test_main_failure_is_reported_for_both_api_versions(self):
        for api_version in (0, 1):
            with self.subTest(api_version=api_version):
                observer, setup, socket = self._start(
                    '        raise RuntimeError("intentional main failure")\n', api_version
                )
                with self.assertLogs("sandboxed_plugin", level="ERROR"):
                    self._run_tasks(observer, setup)
                self.assertEqual(len(socket.messages), 1)
                message = json.loads(socket.messages[0])
                self.assertEqual(message, {"type": 3, "error": "intentional main failure"})

    def test_main_failure_logs_plugin_name_and_traceback(self):
        observer, setup, socket = self._start('        raise RuntimeError("intentional main failure")\n')
        with self.assertLogs("sandboxed_plugin", level="ERROR") as captured:
            self._run_tasks(observer, setup)
        log = "\n".join(record.getMessage() for record in captured.records)
        self.assertIn("Main Plugin", log)
        self.assertIn("_main", log)
        self.assertIn("RuntimeError", log)
        self.assertEqual(len(socket.messages), 1)

    def test_normal_main_return_is_not_reported(self):
        observer, setup, socket = self._start("        return None\n")
        self._run_tasks(observer, setup)
        self.assertEqual(socket.messages, [])

    def test_cancelled_main_is_not_reported(self):
        observer, setup, socket = self._start("        await asyncio.Event().wait()\n")
        self._run_tasks(observer, setup, cancel=True)
        self.assertEqual(socket.messages, [])


if __name__ == "__main__":
    unittest.main()
