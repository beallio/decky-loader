"""Security checks of the root plugin host that run without root."""

import fcntl
import json
import os
import signal
import socket
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

import decky_loader  # noqa: E402
from decky_loader.plugin import root_host  # noqa: E402


def write_plugin(directory: Path, flags: list[str]) -> None:
    (directory / "bin").mkdir(parents=True)
    (directory / "plugin.json").write_text(json.dumps({"name": "Tools", "author": "a", "flags": flags, "api_version": 1}))
    (directory / "package.json").write_text(json.dumps({"version": "1.0.0"}))
    (directory / "main.py").write_text("class Plugin:\n    pass\n")
    (directory / "bin" / "backend").write_text("#!/bin/sh\n")
    (directory / "bin" / "backend").chmod(0o755)
    os.symlink("backend", directory / "bin" / "current")
    for path in [directory, *directory.rglob("*")]:
        if not path.is_symlink():
            path.chmod(0o755 if path.is_dir() or path.name == "backend" else 0o644)


class TreeHashTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR"))
        self.plugin = Path(self.temporary.name) / "Tools"
        write_plugin(self.plugin, ["root"])
        self.owner = os.getuid()

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def hash(self) -> str:
        directory_fd = os.open(self.plugin, os.O_RDONLY | os.O_DIRECTORY)
        try:
            return root_host.plugin_tree_sha256(directory_fd, owner_uid=self.owner)
        finally:
            os.close(directory_fd)

    def test_hash_is_stable_and_changes_with_content_mode_and_links(self) -> None:
        original = self.hash()
        self.assertEqual(original, self.hash())
        changes = [
            lambda: (self.plugin / "main.py").write_text("class Plugin:\n    x = 1\n"),
            lambda: (self.plugin / "bin" / "backend").chmod(0o700),
            lambda: (os.unlink(self.plugin / "bin" / "current"), os.symlink("../main.py", self.plugin / "bin" / "current")),
            lambda: (self.plugin / "extra").write_text(""),
        ]
        seen = {original}
        for change in changes:
            change()
            current = self.hash()
            self.assertNotIn(current, seen)
            seen.add(current)

    def test_hashes_files_added_after_the_folder_was_opened(self) -> None:
        # btrfs: a descriptor opened while the folder was empty lists nothing.
        expected = self.hash()
        real_scandir = os.scandir
        directory_fd = os.open(self.plugin, os.O_RDONLY | os.O_DIRECTORY)
        # This flag marks the descriptor and its duplicates, but not a new open of the folder.
        fcntl.fcntl(directory_fd, fcntl.F_SETFL, os.O_NONBLOCK)
        try:
            with tempfile.TemporaryDirectory() as empty:
                def scandir(target: int) -> Any:
                    stale = fcntl.fcntl(target, fcntl.F_GETFL) & os.O_NONBLOCK
                    return real_scandir(empty if stale else target)

                with mock.patch.object(root_host.os, "scandir", side_effect=scandir):
                    self.assertEqual(root_host.plugin_tree_sha256(directory_fd, owner_uid=self.owner), expected)
        finally:
            os.close(directory_fd)

    def test_refuses_an_empty_folder(self) -> None:
        with tempfile.TemporaryDirectory() as empty:
            directory_fd = os.open(empty, os.O_RDONLY | os.O_DIRECTORY)
            try:
                with self.assertRaisesRegex(root_host.RootHostError, "empty"):
                    root_host.plugin_tree_sha256(directory_fd, owner_uid=self.owner)
            finally:
                os.close(directory_fd)

    def test_refuses_what_another_user_could_change(self) -> None:
        cases = [
            lambda: (self.plugin / "main.py").chmod(0o664),
            lambda: (self.plugin / "bin").chmod(0o777),
            lambda: self.plugin.chmod(0o775),
            lambda: os.symlink("/usr/bin/env", self.plugin / "escape"),
            lambda: os.symlink("../../outside", self.plugin / "bin" / "escape"),
            lambda: os.mkfifo(self.plugin / "pipe"),
        ]
        for index, change in enumerate(cases):
            with self.subTest(case=index):
                self.tearDown()
                self.setUp()
                change()
                with self.assertRaises(root_host.RootHostError):
                    self.hash()

    def test_refuses_files_owned_by_another_user(self) -> None:
        self.owner = self.owner + 1
        with self.assertRaises(root_host.RootHostError):
            self.hash()


class FakeConfig:
    def __init__(self, uid: int, state: dict[str, Any], homebrew: Path) -> None:
        self.uid = uid
        self.gid = os.getgid()
        self.user = "deck"
        self.homebrew = homebrew
        self.state = state
        self.mount_root = homebrew / "mnt"
        self.socket_directory = homebrew / "sockets"

    def approved(self, directory: str) -> dict[str, Any]:
        entry = self.state.get(directory)
        if entry is None:
            raise root_host.RootHostError(f"{directory} is not an approved root plugin")
        return entry

    def approved_directories(self) -> dict[str, Any]:
        return self.state


class ProtocolTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR"))
        self.homebrew = Path(self.temporary.name)
        write_plugin(self.homebrew / "plugins" / "Tools", ["root"])
        write_plugin(self.homebrew / "plugins" / "Plain", [])
        self.listener = socket.socket(socket.AF_UNIX)
        self.listener.bind(str(self.homebrew / "host.sock"))
        self.listener.listen()
        # hello hands the token to the SDK helpers module. The real one needs aiohttp and
        # certifi; plugins only read its csrf_token global, so a stand-in module is enough.
        self.helpers = types.ModuleType("decky_loader.helpers")
        setattr(self.helpers, "csrf_token", "random")
        for patcher in (mock.patch.dict(sys.modules, {"decky_loader.helpers": self.helpers}),
                        mock.patch.object(decky_loader, "helpers", self.helpers, create=True)):
            patcher.start()
            self.addCleanup(patcher.stop)

    def tearDown(self) -> None:
        self.listener.close()
        self.temporary.cleanup()

    def host(self, uid: int, state: dict[str, Any]) -> root_host.Host:
        config: Any = FakeConfig(uid, state, self.homebrew)
        return root_host.Host(config, self.listener)

    def connect(self, host: root_host.Host) -> socket.socket:
        client = socket.socket(socket.AF_UNIX)
        client.connect(str(self.homebrew / "host.sock"))
        host.accept()
        return client

    def test_other_users_cannot_connect(self) -> None:
        host = self.host(os.getuid() + 1, {})
        client = self.connect(host)
        self.assertIsNone(host.connection)
        self.assertEqual(client.recv(1), b"")
        client.close()

    def test_only_one_backend_connection_at_a_time(self) -> None:
        host = self.host(os.getuid(), {})
        first = self.connect(host)
        second = self.connect(host)
        self.assertEqual(second.recv(1), b"")
        self.assertIsNotNone(host.connection)
        host.drop_connection()
        first.close()
        second.close()

    def test_a_new_connection_replaces_one_that_closed_at_the_same_time(self) -> None:
        host = self.host(os.getuid(), {})
        self.connect(host).close()
        second = socket.socket(socket.AF_UNIX)
        self.addCleanup(second.close)
        second.settimeout(5)
        second.connect(str(self.homebrew / "host.sock"))
        second.sendall(b'{"op":"list"}\n')
        replies: list[bytes] = []

        def read_reply() -> None:
            replies.append(second.recv(4096))
            second.close()

        for number in (signal.SIGTERM, signal.SIGINT, signal.SIGCHLD):
            self.addCleanup(signal.signal, number, signal.getsignal(number))
        reader = threading.Thread(target=read_reply)
        reader.start()
        with mock.patch.object(root_host, "IDLE_EXIT_SECONDS", 0.2):
            host.run()
        reader.join()
        self.assertIn(b"hello", replies[0])

    def test_requests_before_hello_are_refused(self) -> None:
        host = self.host(os.getuid(), {})
        response = host.handle_line(json.dumps({"op": "start", "id": "a", "directory": "Tools"}).encode())
        self.assertFalse(response["ok"])
        self.assertIn("hello", response["error"])

    def greeted(self, state: dict[str, Any]) -> root_host.Host:
        host = self.host(os.getuid(), state)
        response = host.handle_line(json.dumps(
            {"op": "hello", "protocol": 1, "auth_token": "t", "server_host": "127.0.0.1", "server_port": 1337}
        ).encode())
        self.assertTrue(response["ok"], response)
        return host

    def test_hello_updates_the_csrf_token_used_by_helpers(self) -> None:
        self.greeted({})
        self.assertEqual(getattr(self.helpers, "csrf_token"), "t")

    def test_hello_advertises_the_password_check_operation(self) -> None:
        host = self.host(os.getuid(), {})
        response = host.handle_line(json.dumps(
            {"op": "hello", "protocol": 1, "auth_token": "t", "server_host": "127.0.0.1", "server_port": 1337}
        ).encode())
        self.assertTrue(response["ok"], response)
        self.assertEqual(response["protocol"], 1)
        self.assertTrue(response["password_check"])

    def start(self, host: root_host.Host, directory: str) -> dict[str, Any]:
        return host.handle_line(json.dumps({"op": "start", "id": "a", "directory": directory}).encode())

    def test_start_refuses_unapproved_unmarked_and_changed_plugins(self) -> None:
        cases = {
            "not approved": ({}, "Tools", "not an approved"),
            "path in name": ({}, "../Tools", "plain folder name"),
            "not marked root": ({"Plain": {"name": "Tools", "tree_sha256": "x"}}, "Plain", "not marked"),
            "other plugin": ({"Tools": {"name": "Other", "tree_sha256": "x"}}, "Tools", "not the plugin"),
        }
        for label, (state, directory, message) in cases.items():
            with self.subTest(label):
                response = self.start(self.greeted(state), directory)
                self.assertFalse(response["ok"])
                self.assertIn(message, response["error"])

    def test_start_refuses_a_folder_that_root_does_not_own(self) -> None:
        # The real host checks ownership by root. Files made by this test user fail it.
        response = self.start(self.greeted({"Tools": {"name": "Tools", "tree_sha256": "x"}}), "Tools")
        self.assertFalse(response["ok"])
        self.assertIn("not owned by root", response["error"])

    def test_root_host_main_keeps_chown_plugin_path_enabled_for_settings(self) -> None:
        config = FakeConfig(os.getuid(), {}, self.homebrew)
        config.state_directory = self.homebrew / "state"
        config.mount_root.mkdir(parents=True)
        config.state_directory.mkdir(parents=True)
        fake_host = mock.Mock()
        fake_host.run.return_value = 0
        with (
            mock.patch.dict(os.environ, {}, clear=False),
            mock.patch.object(root_host.os, "geteuid", return_value=0),
            mock.patch.object(root_host, "Config", return_value=config),
            mock.patch.object(root_host, "_activation_socket", return_value=mock.Mock()),
            mock.patch.object(root_host.worker, "prepare_runtime"),
            mock.patch.object(root_host.launcher, "_assert_fork_safe"),
            mock.patch.object(root_host, "Host", return_value=fake_host),
        ):
            result = root_host.main(["--config", str(config.state_directory / "config.json")])
            self.assertEqual(result, 0)
            self.assertEqual(os.environ.get("CHOWN_PLUGIN_PATH"), "1")

    def test_settings_manager_only_keeps_host_owner_when_chown_plugin_path_is_enabled(self) -> None:
        setattr(self.helpers, "get_homebrew_path", lambda: str(self.homebrew))
        from decky_loader import settings as decky_settings  # noqa: E402

        plugin_settings = self.homebrew / "settings" / "Tools"
        plugin_settings.mkdir(parents=True)
        (plugin_settings / "Tools.json").write_text("{}\n")

        with (
            mock.patch.object(decky_settings, "file_owner", return_value=decky_settings.UserType.HOST_USER),
            mock.patch.object(decky_settings, "chown") as chown_mock,
        ):
            with mock.patch.dict(os.environ, {"CHOWN_PLUGIN_PATH": "1"}):
                decky_settings.SettingsManager("Tools", str(plugin_settings))
            chown_mock.assert_not_called()

            with mock.patch.dict(os.environ, {"CHOWN_PLUGIN_PATH": "0"}):
                decky_settings.SettingsManager("Tools", str(plugin_settings))
            chown_mock.assert_called_once_with(
                str(plugin_settings), decky_settings.UserType.EFFECTIVE_USER, False,
            )


if __name__ == "__main__":
    unittest.main()
