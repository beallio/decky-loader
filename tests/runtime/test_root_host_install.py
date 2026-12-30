"""Root plugin host install rules that run without root or network."""

import hashlib
import io
import json
import os
import socket
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from decky_loader.plugin import root_host  # noqa: E402


def archive(members: dict[str, bytes | None], links: tuple[str, ...] = ()) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as output:
        for name, data in members.items():
            if data is None:
                output.writestr(zipfile.ZipInfo(name), b"")
            else:
                output.writestr(name, data)
        for name in links:
            info = zipfile.ZipInfo(name)
            info.external_attr = 0o120777 << 16
            output.writestr(info, "../../etc")
    return buffer.getvalue()


PLUGIN = {
    "Tools/": None,
    "Tools/plugin.json": json.dumps({"name": "Tools", "author": "a", "flags": ["root"]}).encode(),
    "Tools/main.py": b"class Plugin:\n    pass\n",
    "Tools/bin/backend": b"\x7fELF",
}


class ExtractTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR"))
        self.stage = Path(self.temporary.name)
        self.stage_fd = os.open(self.stage, os.O_RDONLY | os.O_DIRECTORY)

    def tearDown(self) -> None:
        os.close(self.stage_fd)
        self.temporary.cleanup()

    def test_unpacks_the_plugin_folder_with_installer_modes(self) -> None:
        root_host._extract_plugin_archive(archive(PLUGIN), "Tools", self.stage_fd)
        self.assertEqual((self.stage / "main.py").read_bytes(), PLUGIN["Tools/main.py"])
        self.assertEqual((self.stage / "bin" / "backend").stat().st_mode & 0o777, 0o755)

    def test_refuses_unsafe_archives(self) -> None:
        cases: dict[str, tuple[dict[str, bytes | None], tuple[str, ...]]] = {
            "parent path": ({**PLUGIN, "Tools/../escape": b"x"}, ()),
            "absolute path": ({**PLUGIN, "/Tools/escape": b"x"}, ()),
            "other top folder": ({**PLUGIN, "Other/main.py": b"x"}, ()),
            "link": (PLUGIN, ("Tools/bin/link",)),
            "duplicate": ({**PLUGIN, "Tools//main.py": b"x"}, ()),
        }
        for label, (members, links) in cases.items():
            with self.subTest(label):
                self.tearDown()
                self.setUp()
                with self.assertRaises(root_host.RootHostError):
                    root_host._extract_plugin_archive(archive(members, links), "Tools", self.stage_fd)


class FakeConfig:
    user = "deck"
    uid = 1000
    gid = 1000

    def __init__(self) -> None:
        self.homebrew = Path("/nonexistent")


class FailingRecordConfig(FakeConfig):
    uid = os.getuid()

    def record(self, directory: str, entry: dict[str, Any] | None) -> None:
        raise RuntimeError("approval write failed")


class TransactionConfig(FakeConfig):
    uid = 0

    def __init__(self, homebrew: Path, state: dict[str, Any] | None = None) -> None:
        self.homebrew = homebrew
        self.state = dict(state or {})

    def approved_directories(self) -> dict[str, Any]:
        return dict(self.state)

    def record(self, directory: str, entry: dict[str, Any] | None) -> None:
        if entry is None:
            self.state.pop(directory, None)
        else:
            self.state[directory] = entry


class InstallRequestTest(unittest.TestCase):
    def host(self) -> root_host.Host:
        left, right = socket.socketpair()
        self.addCleanup(left.close)
        self.addCleanup(right.close)
        config: Any = FakeConfig()
        host = root_host.Host(config, left)
        host.greeted = True
        return host

    def transaction_host(
        self, plugins: Path, state: dict[str, Any] | None = None,
    ) -> tuple[root_host.Host, TransactionConfig]:
        left, right = socket.socketpair()
        self.addCleanup(left.close)
        self.addCleanup(right.close)
        config = TransactionConfig(plugins.parent, state)
        host = root_host.Host(config, left)
        host.greeted = True
        return host, config

    @staticmethod
    def install_request(**extra: Any) -> dict[str, Any]:
        payload = b"plugin archive"
        return {
            "op": "install",
            "directory": "Tools",
            "name": "Tools",
            "sha256": hashlib.sha256(payload).hexdigest(),
            "artifact": "https://example.com/Tools.zip",
            "password": "secret",
            **extra,
        }

    def test_check_password_reports_wrong_password_then_the_host_delay(self) -> None:
        host = self.host()
        with mock.patch.object(
            root_host, "_check_password", side_effect=root_host.RootHostError("wrong sudo password"),
        ):
            wrong = host.handle_line(b'{"op":"check_password","password":"wrong"}')
        self.assertFalse(wrong["ok"])
        self.assertEqual(wrong["error"], "wrong sudo password")
        self.assertEqual(wrong["code"], "wrong_password")

        with mock.patch.object(root_host, "_check_password") as check:
            delayed = host.handle_line(b'{"op":"check_password","password":"right"}')
        self.assertFalse(delayed["ok"])
        self.assertEqual(delayed["code"], "password_wait")
        self.assertIn("after a wrong sudo password", delayed["error"])
        check.assert_not_called()

        host.password_retry_at = 0.0
        with mock.patch.object(root_host, "_check_password") as check:
            accepted = host.handle_line(b'{"op":"check_password","password":"right"}')
        self.assertEqual(accepted, {"ok": True, "op": "password_checked"})
        check.assert_called_once_with(host.config, "right")

    def test_check_password_keeps_other_failures_apart_from_wrong_password(self) -> None:
        host = self.host()
        with mock.patch.object(
            root_host,
            "_check_password",
            side_effect=root_host.RootHostError("sudo did not answer the password check"),
        ):
            failed = host.handle_line(b'{"op":"check_password","password":"secret"}')
        self.assertFalse(failed["ok"])
        self.assertIn("sudo did not answer", failed["error"])
        self.assertNotIn("code", failed)

    def test_install_reports_a_wrong_password_code_and_keeps_the_retry_delay(self) -> None:
        host = self.host()
        with mock.patch.object(
            root_host, "_check_password", side_effect=root_host.RootHostError("wrong sudo password"),
        ):
            wrong = host.handle_line(json.dumps(self.install_request()).encode())
        self.assertFalse(wrong["ok"])
        self.assertEqual(wrong["code"], "wrong_password")
        with mock.patch.object(root_host, "_check_password") as check:
            delayed = host.handle_line(json.dumps(self.install_request()).encode())
        self.assertFalse(delayed["ok"])
        self.assertEqual(delayed["code"], "password_wait")
        check.assert_not_called()

    def install_with_mocks(
        self, host: root_host.Host, request: dict[str, Any], tree_hashes: list[str],
    ) -> dict[str, Any]:
        payload = b"plugin archive"
        real_fstat = os.fstat

        def root_owned(descriptor: int) -> Any:
            info = real_fstat(descriptor)
            return SimpleNamespace(st_uid=0, st_mode=info.st_mode, st_dev=info.st_dev, st_ino=info.st_ino)

        with mock.patch.object(root_host, "_check_password"), \
                mock.patch.object(root_host, "_download", return_value=payload), \
                mock.patch.object(root_host.os, "fstat", side_effect=root_owned), \
                mock.patch.object(root_host, "_extract_plugin_archive"), \
                mock.patch.object(root_host, "plugin_metadata", return_value={
                    "name": "Tools", "version": "1.0.0", "flags": ["root"],
                }), \
                mock.patch.object(root_host, "_download_remote_binaries"), \
                mock.patch.object(root_host, "plugin_tree_sha256", side_effect=tree_hashes):
            return host.handle_line(json.dumps(request).encode())

    @staticmethod
    def rollback_with_mocks(
        host: root_host.Host, request: dict[str, Any], tree_hashes: list[str],
    ) -> dict[str, Any]:
        with mock.patch.object(root_host, "plugin_tree_sha256", side_effect=tree_hashes):
            return host.handle_line(json.dumps(request).encode())

    def test_install_restores_the_old_plugin_when_approval_record_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "plugins"
            old_plugin = plugins / "Tools"
            old_plugin.mkdir(parents=True)
            (old_plugin / "sentinel").write_text("old plugin")
            plugins_fd = os.open(plugins, os.O_RDONLY | os.O_DIRECTORY)
            config: Any = FailingRecordConfig()
            config.homebrew = Path(temporary)
            real_fstat = os.fstat

            def root_owned(descriptor: int) -> Any:
                # The host requires a root-owned staging folder; keep the real identity fields.
                info = real_fstat(descriptor)
                return SimpleNamespace(st_uid=0, st_mode=info.st_mode, st_dev=info.st_dev, st_ino=info.st_ino)
            left, right = socket.socketpair()
            self.addCleanup(left.close)
            self.addCleanup(right.close)
            host = root_host.Host(config, left)
            host.greeted = True
            payload = b"plugin archive"
            request = {
                "directory": "Tools",
                "name": "Tools",
                "sha256": hashlib.sha256(payload).hexdigest(),
                "artifact": "https://cdn.tzatzikiweeb.moe/Tools.zip",
            }

            with mock.patch.object(host, "_plugin_root_fd", return_value=plugins_fd), \
                    mock.patch.object(root_host, "_check_password"), \
                    mock.patch.object(root_host, "_download", return_value=payload), \
                    mock.patch.object(root_host.os, "fstat", side_effect=root_owned), \
                    mock.patch.object(root_host, "_extract_plugin_archive"), \
                    mock.patch.object(root_host, "plugin_metadata", return_value={
                        "name": "Tools", "version": "1.0.0", "flags": ["root"],
                    }), \
                    mock.patch.object(root_host, "_download_remote_binaries"), \
                    mock.patch.object(root_host, "plugin_tree_sha256", return_value="tree"):
                with self.assertRaisesRegex(RuntimeError, "approval write failed"):
                    host.install(request)

            self.assertEqual((old_plugin / "sentinel").read_text(), "old plugin")
            self.assertEqual(sorted(path.name for path in plugins.iterdir()), ["Tools"])

    def test_deferred_update_commit_deletes_backup(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            old_plugin = plugins / "Tools"
            old_plugin.mkdir(parents=True)
            (old_plugin / "sentinel").write_text("old plugin")
            old_entry = {"name": "Tools", "version": "0.9.0", "tree_sha256": "old-tree"}
            host, config = self.transaction_host(plugins, {"Tools": old_entry})
            response = self.install_with_mocks(
                host, self.install_request(defer_commit=True), ["new-tree"],
            )
            self.assertTrue(response["ok"], response)
            config.uid = os.getuid()
            transaction = response["transaction"]
            backup = next(path for path in plugins.iterdir() if path.name.startswith(".decky-root-backup-"))
            self.assertEqual(config.state["Tools"]["tree_sha256"], "new-tree")

            committed = host.handle_line(json.dumps({
                "op": "commit_install", "directory": "Tools", "transaction": transaction,
            }).encode())
            self.assertTrue(committed["ok"], committed)
            self.assertFalse(backup.exists())
            self.assertNotIn("Tools", host.pending_installs)

    def test_deferred_update_rollback_restores_files_and_approval(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            old_plugin = plugins / "Tools"
            old_plugin.mkdir(parents=True)
            (old_plugin / "sentinel").write_text("old plugin")
            old_entry = {"name": "Tools", "version": "0.9.0", "tree_sha256": "old-tree"}
            host, config = self.transaction_host(plugins, {"Tools": old_entry})
            response = self.install_with_mocks(
                host, self.install_request(defer_commit=True), ["new-tree"],
            )
            config.uid = os.getuid()
            rolled_back = self.rollback_with_mocks(host, {
                "op": "rollback_install", "directory": "Tools",
                "transaction": response["transaction"],
            }, ["new-tree", "old-tree"])

            self.assertTrue(rolled_back["ok"], rolled_back)
            self.assertEqual((plugins / "Tools" / "sentinel").read_text(), "old plugin")
            self.assertEqual(config.state["Tools"], old_entry)
            self.assertEqual(sorted(path.name for path in plugins.iterdir()), ["Tools"])
            self.assertNotIn("Tools", host.pending_installs)

    def test_deferred_fresh_install_rollback_removes_plugin_and_approval(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            plugins.mkdir(parents=True)
            host, config = self.transaction_host(plugins)
            response = self.install_with_mocks(
                host, self.install_request(defer_commit=True), ["new-tree"],
            )
            config.uid = os.getuid()
            rolled_back = self.rollback_with_mocks(host, {
                "op": "rollback_install", "directory": "Tools",
                "transaction": response["transaction"],
            }, ["new-tree"])

            self.assertTrue(rolled_back["ok"], rolled_back)
            self.assertFalse((plugins / "Tools").exists())
            self.assertEqual(config.state, {})
            self.assertNotIn("Tools", host.pending_installs)

    def test_pending_install_refuses_wrong_transaction(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            plugins.mkdir(parents=True)
            host, config = self.transaction_host(plugins)
            response = self.install_with_mocks(
                host, self.install_request(defer_commit=True), ["new-tree"],
            )
            before = dict(config.state)
            refused = host.handle_line(json.dumps({
                "op": "rollback_install", "directory": "Tools", "transaction": "wrong",
            }).encode())

            self.assertIn("transaction", response)
            self.assertFalse(refused["ok"], refused)
            self.assertEqual(config.state, before)
            self.assertTrue((plugins / "Tools").is_dir())
            self.assertEqual(len(list(plugins.glob(".decky-root-backup-*"))), 0)

    def test_install_without_defer_flag_keeps_legacy_immediate_commit(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            old_plugin = plugins / "Tools"
            old_plugin.mkdir(parents=True)
            (old_plugin / "sentinel").write_text("old plugin")
            host, config = self.transaction_host(
                plugins, {"Tools": {"name": "Tools", "version": "0.9.0", "tree_sha256": "old-tree"}},
            )
            response = self.install_with_mocks(host, self.install_request(), ["new-tree"])

            self.assertTrue(response["ok"], response)
            self.assertNotIn("transaction", response)
            self.assertEqual(host.pending_installs, {})
            self.assertEqual([path.name for path in plugins.iterdir()], ["Tools"])
            self.assertEqual(config.state["Tools"]["tree_sha256"], "new-tree")

    def test_startup_cleanup_removes_stale_backup_and_root_stage_directories(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            plugins.mkdir(parents=True)
            stale = plugins / (".decky-root-backup-" + "a" * 32)
            stale.mkdir()
            stage = plugins / (".decky-root-stage-" + "b" * 32)
            stage.mkdir()
            unrelated = plugins / ".decky-root-backup-not-a-token"
            unrelated.mkdir()
            host, config = self.transaction_host(plugins)
            config.uid = os.getuid()
            real_stat = os.stat

            def root_owned_stage(name: Any, *args: Any, **kwargs: Any) -> Any:
                info = real_stat(name, *args, **kwargs)
                if str(name).startswith(".decky-root-stage-"):
                    return SimpleNamespace(st_uid=0, st_mode=info.st_mode, st_dev=info.st_dev, st_ino=info.st_ino)
                return info

            with mock.patch.object(root_host.os, "stat", side_effect=root_owned_stage):
                host._cleanup_stale_backups()

            self.assertFalse(stale.exists())
            self.assertFalse(stage.exists())
            self.assertTrue(unrelated.is_dir())

    def test_new_install_resolves_an_older_pending_install_for_the_folder(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            (plugins / "Tools").mkdir(parents=True)
            host, config = self.transaction_host(plugins)
            first = self.install_with_mocks(
                host, self.install_request(defer_commit=True), ["first-tree"],
            )
            self.assertEqual(len(list(plugins.glob(".decky-root-backup-*"))), 1)
            second = self.install_with_mocks(
                host, self.install_request(), ["second-tree"],
            )

            self.assertTrue(first["ok"], first)
            self.assertTrue(second["ok"], second)
            self.assertEqual(host.pending_installs, {})
            self.assertEqual(config.state["Tools"]["tree_sha256"], "second-tree")
            self.assertEqual(len(list(plugins.glob(".decky-root-backup-*"))), 0)

    def test_closed_connection_commits_pending_install(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            (plugins / "Tools").mkdir(parents=True)
            host, config = self.transaction_host(plugins)
            response = self.install_with_mocks(
                host, self.install_request(defer_commit=True), ["new-tree"],
            )
            self.assertTrue(response["ok"], response)
            config.uid = os.getuid()

            host.drop_connection()

            self.assertEqual(host.pending_installs, {})
            self.assertEqual(len(list(plugins.glob(".decky-root-backup-*"))), 0)
            self.assertEqual(config.state["Tools"]["tree_sha256"], "new-tree")

    def test_rollback_with_stale_approval_and_no_folder_removes_the_install(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            plugins.mkdir(parents=True)
            stale_entry = {"name": "Tools", "version": "0.9.0", "tree_sha256": "old-tree"}
            host, config = self.transaction_host(plugins, {"Tools": stale_entry})
            response = self.install_with_mocks(
                host, self.install_request(defer_commit=True), ["new-tree"],
            )
            config.uid = os.getuid()
            rolled_back = self.rollback_with_mocks(host, {
                "op": "rollback_install", "directory": "Tools",
                "transaction": response["transaction"],
            }, ["new-tree"])

            self.assertTrue(rolled_back["ok"], rolled_back)
            self.assertFalse((plugins / "Tools").exists())
            self.assertEqual(config.state, {})

    def test_rollback_refuses_while_the_plugin_runs(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            (plugins / "Tools").mkdir(parents=True)
            host, config = self.transaction_host(plugins)
            response = self.install_with_mocks(
                host, self.install_request(defer_commit=True), ["new-tree"],
            )
            host.directories["child"] = ("Tools", -1)
            refused = self.rollback_with_mocks(host, {
                "op": "rollback_install", "directory": "Tools",
                "transaction": response["transaction"],
            }, [])
            del host.directories["child"]

            self.assertFalse(refused["ok"], refused)
            self.assertIn("Tools", host.pending_installs)
            self.assertEqual(config.state["Tools"]["tree_sha256"], "new-tree")

    def test_uninstall_resolves_a_pending_install_backup(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "homebrew" / "plugins"
            (plugins / "Tools").mkdir(parents=True)
            host, config = self.transaction_host(plugins)
            self.install_with_mocks(host, self.install_request(defer_commit=True), ["new-tree"])
            config.uid = os.getuid()
            real_stat = os.stat

            def root_owned(name: Any, *args: Any, **kwargs: Any) -> Any:
                info = real_stat(name, *args, **kwargs)
                return SimpleNamespace(st_uid=0, st_mode=info.st_mode, st_dev=info.st_dev, st_ino=info.st_ino)

            with mock.patch.object(root_host.os, "stat", side_effect=root_owned):
                removed = host.handle_line(json.dumps({"op": "uninstall", "directory": "Tools"}).encode())

            self.assertTrue(removed["ok"], removed)
            self.assertEqual(host.pending_installs, {})
            self.assertEqual(sorted(path.name for path in plugins.iterdir()), [])
            self.assertEqual(config.state, {})

    def test_install_refuses_requests_without_https_download_hash_or_folder(self) -> None:
        good = {"op": "install", "directory": "Tools", "name": "Tools", "sha256": "a" * 64,
                "artifact": "https://example.com/x.zip", "password": "secret"}
        cases = {
            "plain http": {**good, "artifact": "http://example.com/x.zip"},
            "local file": {**good, "artifact": "file:///home/deck/x.zip"},
            "no hash": {**good, "sha256": ""},
            "path in folder name": {**good, "directory": "../Tools"},
        }
        with mock.patch.object(root_host, "_check_password") as check, \
                mock.patch.object(root_host, "_download") as download:
            for label, request in cases.items():
                with self.subTest(label):
                    response = self.host().handle_line(json.dumps(request).encode())
                    self.assertFalse(response["ok"], response)
            check.assert_not_called()
            download.assert_not_called()

    @staticmethod
    def sudo(password: str, passwordless: bool = False) -> tuple[Any, list[tuple[list[str], dict[str, Any]]]]:
        """A fake sudo that knows `password`, and the list of its calls."""
        calls: list[tuple[list[str], dict[str, Any]]] = []

        def run(command: list[str], **options: Any) -> Any:
            calls.append((command, options))
            if "-n" in command:
                return SimpleNamespace(returncode=0 if passwordless else 1)
            return SimpleNamespace(returncode=0 if options["input"] == password.encode() + b"\n" else 1)
        return run, calls

    def test_install_downloads_any_https_plugin_only_with_the_sudo_password(self) -> None:
        request = {"op": "install", "directory": "Tools", "name": "Tools", "sha256": "a" * 64,
                   "artifact": "https://github.com/author/tools/releases/download/v1/Tools.zip"}
        cases = {
            "no password": ({}, "needs your sudo password", False),
            "empty password": ({"password": ""}, "needs your sudo password", False),
            "two lines": ({"password": "secret\nsecret"}, "needs your sudo password", False),
            "wrong password": ({"password": "guess"}, "wrong sudo password", False),
            "right password": ({"password": "secret"}, "fetched plugin", False),
            "sudo without password": ({"password": "secret"}, "NOPASSWD", True),
        }
        for label, (extra, expected, passwordless) in cases.items():
            with self.subTest(label):
                run, calls = self.sudo("secret", passwordless)
                with mock.patch.object(root_host.subprocess, "run", side_effect=run), \
                        mock.patch.object(root_host.os, "getgrouplist", return_value=[1000, 998]), \
                        mock.patch.object(root_host, "_download",
                                          side_effect=root_host.RootHostError("fetched plugin")) as download:
                    response = self.host().handle_line(json.dumps({**request, **extra}).encode())
                self.assertFalse(response["ok"], response)
                self.assertIn(expected, response["error"])
                self.assertEqual(download.called, label == "right password")
                for command, options in calls:
                    # sudo runs as the user with the user's groups and never reuses cached credentials.
                    self.assertEqual((command[0], command[-2:]), (root_host.SUDO, ["--", root_host.TRUE]))
                    self.assertIn("-k", command)
                    self.assertEqual((options["user"], options["group"], options["extra_groups"]), (1000, 1000, [1000, 998]))

    def test_wrong_password_blocks_the_next_attempt_for_a_while(self) -> None:
        host = self.host()
        request = {"op": "install", "directory": "Tools", "name": "Tools", "sha256": "a" * 64,
                   "artifact": "https://example.com/Tools.zip", "password": "guess"}
        run, calls = self.sudo("secret")
        with mock.patch.object(root_host.subprocess, "run", side_effect=run), \
                mock.patch.object(root_host.os, "getgrouplist", return_value=[1000]), \
                mock.patch.object(root_host.time, "monotonic", return_value=100.0):
            self.assertIn("wrong sudo password", host.handle_line(json.dumps(request).encode())["error"])
            attempts = len(calls)
            response = host.handle_line(json.dumps({**request, "password": "secret"}).encode())
        self.assertIn("wait 5 seconds", response["error"])
        self.assertEqual(len(calls), attempts, "a blocked attempt must not reach sudo")
        with mock.patch.object(root_host.subprocess, "run", side_effect=run), \
                mock.patch.object(root_host.os, "getgrouplist", return_value=[1000]), \
                mock.patch.object(root_host.time, "monotonic", return_value=105.5), \
                mock.patch.object(root_host, "_download", side_effect=root_host.RootHostError("fetched plugin")):
            response = host.handle_line(json.dumps({**request, "password": "secret"}).encode())
        self.assertIn("fetched plugin", response["error"])

    def test_runtime_updates_only_follow_release_tags(self) -> None:
        host = self.host()
        for version in ("dev", "v3.2.10-rust.8-dev.root", "v3.2.10; rm -rf /", None):
            with self.subTest(version=version):
                self.assertFalse(host.update_runtime(version))
                self.assertIsNone(host.update)

    def test_root_runtime_only_moves_to_newer_releases(self) -> None:
        current = "v3.2.10-rust.8-rc.9"
        newer = ["v3.2.10-rust.8", "v3.2.10-rust.8-rc.10", "v3.2.10-rust.9-rc.1", "v3.3.0-rust.1-rc.1"]
        not_newer = ["v3.2.10-rust.8-rc.9", "v3.2.10-rust.8-rc.8", "v3.2.10-rust.7", "v3.2.9-rust.9"]
        for version in newer:
            self.assertTrue(root_host._newer_release(version, current), version)
        for version in not_newer:
            self.assertFalse(root_host._newer_release(version, current), version)
        # A development runtime is always replaced by a release.
        self.assertTrue(root_host._newer_release("v3.2.10-rust.8-rc.1", "dev"))


if __name__ == "__main__":
    unittest.main()
