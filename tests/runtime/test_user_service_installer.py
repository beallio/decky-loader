"""User-manager, bundle identity, and legacy restoration safety behavior."""
import argparse
from contextlib import contextmanager, nullcontext, redirect_stderr, redirect_stdout
import fcntl
import hashlib
import importlib.util
import io
import json
import os
import pwd
import shlex
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALLER_PATH = REPO_ROOT / "backend-rust" / "install.py"
sys.path.insert(0, str(INSTALLER_PATH.parent))
_INSTALLER_SPEC = importlib.util.spec_from_file_location("rust_runtime_user_installer", INSTALLER_PATH)
installer = importlib.util.module_from_spec(_INSTALLER_SPEC)
sys.modules[_INSTALLER_SPEC.name] = installer
_INSTALLER_SPEC.loader.exec_module(installer)
from process_observer import Process


class UserServiceInstallerTests(unittest.TestCase):

    @contextmanager
    def simulated_owner(self, paths: list[Path], uid: int = 0):
        if os.geteuid() == 0:
            raise unittest.SkipTest("ownership tests require a non-root account")
        inodes = {path.lstat().st_ino for path in paths}
        real_stat = os.stat
        real_fstat = os.fstat
        real_lstat = os.lstat

        def changed(info: os.stat_result) -> os.stat_result:
            if info.st_ino in inodes and info.st_uid != uid:
                return os.stat_result((*info[:4], uid, *info[5:]))
            return info

        def stat(name, *args, **kwargs):
            return changed(real_stat(name, *args, **kwargs))

        def fstat(descriptor):
            return changed(real_fstat(descriptor))

        def lstat(name, *args, **kwargs):
            return changed(real_lstat(name, *args, **kwargs))

        with (
            patch.object(installer.os, "stat", side_effect=stat),
            patch.object(installer.os, "fstat", side_effect=fstat),
            patch.object(installer.os, "lstat", side_effect=lstat),
        ):
            yield

    def normal_bundle_check(self):
        return installer.argparse.Namespace(migrate_legacy=False)

    def root_host_json(self, user, homebrew, plugins, *, configured_homebrew=None):
        config = {
            "uid": user.pw_uid,
            "user": user.pw_name,
            "homebrew": str(configured_homebrew or homebrew),
        }
        state = {"plugins": plugins}

        def read(path):
            if path.name == "config.json":
                return config
            if path.name == "state.json":
                return state
            return None

        return read

    def test_normal_bundle_check_reports_foreign_owned_managed_path(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            foreign = homebrew / "services" / "PluginLoader"
            foreign.parent.mkdir(parents=True)
            foreign.write_bytes(b"old official loader\n")
            unit_directory = root / "unit"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            with (
                self.simulated_owner([foreign]),
                patch.object(installer, "_read_root_host_json", return_value=None),
                patch.object(installer, "_read_legacy_status", return_value=None),
                patch.object(
                    installer, "_verify_bundle",
                    return_value=(user, homebrew, "plugin_loader.service", bundle, manifest),
                ),
                patch.object(installer, "_user_unit_directory", return_value=unit_directory),
                patch.object(installer, "_assert_no_system_instance"),
                patch.object(installer, "_assert_user_unit_source"),
            ):
                with self.assertRaisesRegex(
                    installer.InstallerError,
                    r"services/PluginLoader \(owner uid 0\)",
                ):
                    installer._check_bundle(self.normal_bundle_check())

    def test_normal_update_preflight_allows_approved_root_plugin_data_and_protected_controls(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            plugin = homebrew / "plugins" / "Tools"
            plugin.mkdir(parents=True)
            (plugin / "main.py").write_text("class Plugin: pass\n", encoding="utf-8")
            stage = homebrew / "plugins" / (".decky-root-stage-" + "a" * 32)
            stage.mkdir()
            settings = homebrew / "settings" / "Removed"
            settings.mkdir(parents=True)
            (settings / "config.json").write_text("{}\n", encoding="utf-8")
            data = homebrew / "data" / "Removed"
            data.mkdir(parents=True)
            (data / "cache").write_text("cache\n", encoding="utf-8")
            logs = homebrew / "logs" / "Removed"
            logs.mkdir(parents=True)
            (logs / "plugin.log").write_text("log\n", encoding="utf-8")
            legacy = homebrew / "services" / ".decky-deploy"
            legacy.mkdir(parents=True)
            legacy.chmod(0o755)
            (legacy / "record.json").write_text("{}\n", encoding="utf-8")
            unit_directory = root / "unit"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            root_owned = [
                plugin, plugin / "main.py", stage,
                settings / "config.json", data / "cache", logs / "plugin.log",
                legacy, legacy / "record.json",
            ]
            plugins = {"Tools": {"name": "Tools", "version": "1.0", "tree_sha256": "a" * 64}}
            with (
                self.simulated_owner(root_owned),
                patch.object(
                    installer, "_read_root_host_json",
                    side_effect=self.root_host_json(user, homebrew, plugins),
                ),
                patch.object(installer, "_read_legacy_status", return_value={"phase": "services-user-owned"}),
                patch.object(installer, "_protected_legacy_helper_available", return_value=True),
                patch.object(
                    installer, "_verify_bundle",
                    return_value=(user, homebrew, "plugin_loader.service", bundle, manifest),
                ),
                patch.object(installer, "_user_unit_directory", return_value=unit_directory),
                patch.object(installer, "_assert_no_system_instance"),
                patch.object(installer, "_assert_user_unit_source"),
            ):
                result = installer._check_bundle(self.normal_bundle_check())
            self.assertTrue(result["ok"])

    def test_normal_update_preflight_rejects_unapproved_root_plugin_and_unprotected_legacy_control(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            unapproved = homebrew / "plugins" / "OldPlugin"
            unapproved.mkdir(parents=True)
            (unapproved / "main.py").write_text("class Plugin: pass\n", encoding="utf-8")
            normal = homebrew / "plugins" / "NormalPlugin"
            normal.mkdir(parents=True)
            normal_settings = homebrew / "settings" / "NormalPlugin"
            normal_settings.mkdir(parents=True)
            (normal_settings / "config.json").write_text("{}\n", encoding="utf-8")
            settings = homebrew / "settings"
            (settings / "loader.json").write_text("{}\n", encoding="utf-8")
            legacy = homebrew / "services" / ".decky-deploy"
            legacy.mkdir(parents=True)
            legacy.chmod(0o755)
            (legacy / "record.json").write_text("{}\n", encoding="utf-8")
            unit_directory = root / "unit"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            root_owned = [
                unapproved, unapproved / "main.py", normal_settings / "config.json",
                settings / "loader.json", legacy, legacy / "record.json",
            ]
            plugins = {"Tools": {"name": "Tools", "version": "1.0", "tree_sha256": "a" * 64}}
            with (
                self.simulated_owner(root_owned),
                patch.object(
                    installer, "_read_root_host_json",
                    side_effect=self.root_host_json(user, homebrew, plugins),
                ),
                patch.object(installer, "_read_legacy_status", return_value={"phase": "services-user-owned"}),
                patch.object(installer, "_protected_legacy_helper_available", return_value=False),
                patch.object(
                    installer, "_verify_bundle",
                    return_value=(user, homebrew, "plugin_loader.service", bundle, manifest),
                ),
                patch.object(installer, "_user_unit_directory", return_value=unit_directory),
                patch.object(installer, "_assert_no_system_instance"),
                patch.object(installer, "_assert_user_unit_source"),
            ):
                with self.assertRaises(installer.InstallerError) as caught:
                    installer._check_bundle(self.normal_bundle_check())
            message = str(caught.exception)
            self.assertIn("plugins/OldPlugin (owner uid 0)", message)
            self.assertIn("settings/NormalPlugin/config.json (owner uid 0)", message)
            self.assertIn("settings/loader.json (owner uid 0)", message)
            self.assertIn("services/.decky-deploy (owner uid 0)", message)

    def test_restored_legacy_status_does_not_allow_root_owned_protected_control(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            legacy = homebrew / "services" / ".decky-installer"
            legacy.mkdir(parents=True)
            (legacy / "record.json").write_text("{}\n", encoding="utf-8")
            with (
                patch.object(installer, "_read_legacy_status", return_value={"phase": "restored"}),
                patch.object(installer, "_protected_legacy_helper_available", return_value=True),
                self.simulated_owner([legacy, legacy / "record.json"]),
            ):
                self.assertFalse(installer._protected_legacy_controls_allowed(
                    homebrew, "plugin_loader.service", user,
                ))
                self.assertEqual(
                    installer._managed_homebrew_foreign_entries(
                        homebrew,
                        user,
                        root_host_enabled=False,
                        approved_root_plugins=set(),
                        protected_legacy_controls=False,
                    ),
                    ["services/.decky-installer (owner uid 0)"],
                )

    def test_normal_update_preflight_ignores_unmanaged_official_service_files(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            version = homebrew / "services" / ".loader.version"
            version.parent.mkdir(parents=True)
            version.write_text("v3.2.10\n", encoding="utf-8")
            systemd = homebrew / "services" / ".systemd"
            systemd.mkdir()
            (systemd / "plugin_loader.service").write_text("[Unit]\n", encoding="utf-8")
            unit_directory = root / "unit"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            with (
                self.simulated_owner([version, systemd, systemd / "plugin_loader.service"]),
                patch.object(installer, "_read_root_host_json", return_value=None),
                patch.object(installer, "_read_legacy_status", return_value=None),
                patch.object(
                    installer, "_verify_bundle",
                    return_value=(user, homebrew, "plugin_loader.service", bundle, manifest),
                ),
                patch.object(installer, "_user_unit_directory", return_value=unit_directory),
                patch.object(installer, "_assert_no_system_instance"),
                patch.object(installer, "_assert_user_unit_source"),
            ):
                result = installer._check_bundle(self.normal_bundle_check())
            self.assertTrue(result["ok"])

    def test_foreign_owner_scan_ignores_only_root_files_directly_in_homebrew(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            homebrew = Path(temporary) / "homebrew"
            settings = homebrew / "settings"
            settings.mkdir(parents=True)
            lock = homebrew / ".plugin.lock"
            lock.touch()
            loader_settings = settings / "loader.json"
            loader_settings.touch()
            themes = homebrew / "themes"
            themes.mkdir()

            def scan() -> list[str]:
                return installer._managed_homebrew_foreign_entries(
                    homebrew,
                    user,
                    root_host_enabled=False,
                    approved_root_plugins=set(),
                    protected_legacy_controls=False,
                )

            with self.simulated_owner([lock, loader_settings, themes]):
                self.assertEqual(scan(), ["settings/loader.json (owner uid 0)", "themes (owner uid 0)"])
            with self.simulated_owner([lock], uid=user.pw_uid + 1):
                self.assertEqual(scan(), [f".plugin.lock (owner uid {user.pw_uid + 1})"])

    def test_in_app_update_reports_foreign_owned_path_before_handoff(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            foreign = homebrew / "services" / "PluginLoader"
            foreign.parent.mkdir(parents=True)
            foreign.touch()
            queue = root / "queue"
            queue.mkdir()
            bundle = root / "bundle"
            bundle.mkdir()
            args = argparse.Namespace(
                service_name="plugin_loader", version="v1.2.3-rust.4", user=user.pw_name,
                bundle=str(bundle), cef_url="http://127.0.0.1:8080",
            )
            paths = {"homebrew": homebrew, "unit": root / "plugin_loader.service", "queue": queue, "user": user}
            with (
                self.simulated_owner([foreign]),
                patch.object(installer, "_validate_bundle", return_value=(bundle, {"release_version": args.version})),
                patch.object(installer, "_read_root_host_json", return_value=None),
                patch.object(installer, "_read_legacy_status", return_value=None),
            ):
                with self.assertRaisesRegex(
                    installer.InstallerError, r"services/PluginLoader \(owner uid 0\)",
                ):
                    installer._prepare_install_handoff(args, paths)
            self.assertEqual(list(queue.iterdir()), [])
            self.assertTrue(bundle.is_dir())

    def test_root_host_exemptions_require_matching_homebrew_config(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            plugin = homebrew / "plugins" / "Tools"
            plugin.mkdir(parents=True)
            unit_directory = root / "unit"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            plugins = {"Tools": {"name": "Tools", "version": "1.0", "tree_sha256": "a" * 64}}
            with (
                self.simulated_owner([plugin]),
                patch.object(
                    installer, "_read_root_host_json",
                    side_effect=self.root_host_json(
                        user, homebrew, plugins, configured_homebrew=root / "other-homebrew",
                    ),
                ),
                patch.object(installer, "_read_legacy_status", return_value=None),
                patch.object(
                    installer, "_verify_bundle",
                    return_value=(user, homebrew, "plugin_loader.service", bundle, manifest),
                ),
                patch.object(installer, "_user_unit_directory", return_value=unit_directory),
                patch.object(installer, "_assert_no_system_instance"),
                patch.object(installer, "_assert_user_unit_source"),
            ):
                with self.assertRaisesRegex(
                    installer.InstallerError, r"plugins/Tools \(owner uid 0\)",
                ):
                    installer._check_bundle(self.normal_bundle_check())

    def test_protected_legacy_helper_requires_root_owned_files(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            legacy_root = root / "legacy"
            helper_directory = legacy_root / str(user.pw_uid) / "plugin_loader.service" / "helper"
            helper_directory.mkdir(parents=True)
            installer_file = helper_directory / "install.py"
            observer = helper_directory / "process_observer.py"
            installer_file.write_text("# helper\n", encoding="utf-8")
            observer.write_text("# observer\n", encoding="utf-8")
            helper_directory.chmod(0o755)
            installer_file.chmod(0o644)
            observer.chmod(0o644)
            with patch.object(installer, "LEGACY_MIGRATION_ROOT", legacy_root):
                self.assertFalse(installer._protected_legacy_helper_available(
                    user.pw_uid, "plugin_loader.service",
                ))
                with self.simulated_owner([helper_directory, installer_file, observer]):
                    self.assertTrue(installer._protected_legacy_helper_available(
                        user.pw_uid, "plugin_loader.service",
                    ))
                with self.simulated_owner([helper_directory, installer_file]):
                    self.assertFalse(installer._protected_legacy_helper_available(
                        user.pw_uid, "plugin_loader.service",
                    ))

    def test_foreign_owner_scan_does_not_follow_symlinks(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            plugins = homebrew / "plugins"
            plugins.mkdir(parents=True)
            target = root / "outside"
            target.write_text("outside\n", encoding="utf-8")
            (plugins / "Linked").symlink_to(target)
            with self.simulated_owner([target]):
                entries = installer._managed_homebrew_foreign_entries(
                    homebrew,
                    user,
                    root_host_enabled=False,
                    approved_root_plugins=set(),
                    protected_legacy_controls=False,
                )
            self.assertEqual(entries, [])

    def test_foreign_owner_report_truncates_only_when_more_paths_exist(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            plugins = homebrew / "plugins"
            plugins.mkdir(parents=True)
            foreign = []
            for number in range(9):
                path = plugins / f"P{number}"
                path.write_text("x\n", encoding="utf-8")
                foreign.append(path)
            with (
                self.simulated_owner(foreign),
                patch.object(installer, "_read_root_host_json", return_value=None),
                patch.object(installer, "_read_legacy_status", return_value=None),
            ):
                with self.assertRaises(installer.InstallerError) as caught:
                    installer._check_managed_homebrew_ownership(
                        homebrew, user, "plugin_loader.service",
                    )
            message = str(caught.exception)
            self.assertEqual(message.count("plugins/P"), 8)
            self.assertIn("plugins/P7 (owner uid 0) ... If Official Decky", message)
            self.assertNotIn("plugins/P8", message)

    def test_foreign_owner_report_exactly_eight_has_no_ellipsis(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            plugins = homebrew / "plugins"
            plugins.mkdir(parents=True)
            foreign = []
            for number in range(8):
                path = plugins / f"P{number}"
                path.write_text("x\n", encoding="utf-8")
                foreign.append(path)
            with (
                self.simulated_owner(foreign),
                patch.object(installer, "_read_root_host_json", return_value=None),
                patch.object(installer, "_read_legacy_status", return_value=None),
            ):
                with self.assertRaises(installer.InstallerError) as caught:
                    installer._check_managed_homebrew_ownership(
                        homebrew, user, "plugin_loader.service",
                    )
            message = str(caught.exception)
            self.assertEqual(message.count("plugins/P"), 8)
            self.assertIn("plugins/P7 (owner uid 0). If Official Decky", message)
            self.assertNotIn("...", message)

    def test_normal_update_preflight_allows_root_owned_approved_and_removed_storage_dirs(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            approved_plugin = homebrew / "plugins" / "Tools"
            approved_plugin.mkdir(parents=True)
            storage_dirs = [
                homebrew / area / name
                for area in ("settings", "data", "logs")
                for name in ("Tools", "Removed")
            ]
            for directory in storage_dirs:
                directory.mkdir(parents=True)
            unreadable = homebrew / "settings" / "Tools"
            unreadable.chmod(0o000)
            self.addCleanup(lambda: unreadable.exists() and unreadable.chmod(0o700))

            unit_directory = root / "unit"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            plugins = {"Tools": {"name": "Tools", "version": "1.0", "tree_sha256": "a" * 64}}
            with (
                self.simulated_owner([approved_plugin, *storage_dirs]),
                patch.object(
                    installer, "_read_root_host_json",
                    side_effect=self.root_host_json(user, homebrew, plugins),
                ),
                patch.object(installer, "_read_legacy_status", return_value=None),
                patch.object(
                    installer, "_verify_bundle",
                    return_value=(user, homebrew, "plugin_loader.service", bundle, manifest),
                ),
                patch.object(installer, "_user_unit_directory", return_value=unit_directory),
                patch.object(installer, "_assert_no_system_instance"),
                patch.object(installer, "_assert_user_unit_source"),
            ):
                result = installer._check_bundle(self.normal_bundle_check())
            self.assertTrue(result["ok"])

    def test_foreign_owner_scan_rejects_unexempted_depth_two_storage_entries(self) -> None:
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            (homebrew / "plugins" / "NormalPlugin").mkdir(parents=True)
            (homebrew / "plugins" / "Tools").mkdir(parents=True)
            settings_dir = homebrew / "settings"
            settings_dir.mkdir(parents=True)
            loader_json = settings_dir / "loader.json"
            loader_json.write_text("{}\n", encoding="utf-8")
            link = settings_dir / "Link"
            link.symlink_to(root / "outside")
            normal_storage = settings_dir / "NormalPlugin"
            normal_storage.mkdir()
            tools_storage = settings_dir / "Tools"
            tools_storage.mkdir()

            def scan(*, root_host_enabled: bool, approved: set[str]) -> list[str]:
                return installer._managed_homebrew_foreign_entries(
                    homebrew,
                    user,
                    root_host_enabled=root_host_enabled,
                    approved_root_plugins=approved,
                    protected_legacy_controls=False,
                )

            with self.simulated_owner([loader_json, link, normal_storage, tools_storage]):
                self.assertEqual(
                    scan(root_host_enabled=True, approved={"Tools"}),
                    [
                        "settings/Link (owner uid 0)",
                        "settings/NormalPlugin (owner uid 0)",
                        "settings/loader.json (owner uid 0)",
                    ],
                )
                self.assertEqual(
                    scan(root_host_enabled=False, approved={"Tools"}),
                    [
                        "settings/Link (owner uid 0)",
                        "settings/NormalPlugin (owner uid 0)",
                        "settings/Tools (owner uid 0)",
                        "settings/loader.json (owner uid 0)",
                    ],
                )

            with self.simulated_owner([tools_storage], uid=user.pw_uid + 1):
                self.assertEqual(
                    scan(root_host_enabled=True, approved={"Tools"}),
                    [f"settings/Tools (owner uid {user.pw_uid + 1})"],
                )

    def test_generated_unit_roundtrip_deduplicates_listener_environment(self) -> None:
        paths = {
            "unit": Path("loader.service"),
            "homebrew": Path("/home/deck/homebrew"),
            "services": Path("/home/deck/homebrew/services"),
            "binary": Path("/runtime/decky-loader-runtime"),
        }
        generated = (
            "[Service]\nEnvironment=\n"
            'Environment="KEEP=plain" "QUOTED=value with spaces" SERVER_HOST=old SERVER_PORT=1\n'
            "Environment=SERVER_HOST=older\nEnvironment=SERVER_PORT=2\n"
            "EnvironmentFile=-/etc/decky-loader.env\n"
            "[Install]\n"
        )

        def unit_source(*_args, **_kwargs):
            return SimpleNamespace(stdout=generated)

        with patch.object(installer, "_systemctl", side_effect=unit_source):
            for listen in ("127.0.0.1:1337", "127.0.0.1:1337", "127.0.0.2:1444"):
                generated = installer._generated_unit(
                    paths, Path("/runtime"), "deck", "loader.service", listen,
                    "http://127.0.0.1:8080", False, "default", "https://api.github.com",
                    "beallio/decky-loader", "https://nightly.link", "1.0",
                ).decode()

        service = generated.split("[Service]\n", 1)[1].split("\n[Install]", 1)[0]
        environment_lines = [line for line in service.splitlines() if line.startswith("Environment=")]
        assignments = [
            entry for line in environment_lines
            for entry in shlex.split(line.split("=", 1)[1])
        ]
        self.assertEqual(sum(entry.startswith("SERVER_HOST=") for entry in assignments), 1)
        self.assertEqual(sum(entry.startswith("SERVER_PORT=") for entry in assignments), 1)
        self.assertIn("Environment=", service)
        self.assertEqual(environment_lines.count("Environment="), 1)
        self.assertIn("KEEP=plain", assignments)
        self.assertIn("QUOTED=value with spaces", assignments)
        self.assertIn("EnvironmentFile=-/etc/decky-loader.env", service)
        self.assertIn("SERVER_HOST=127.0.0.2", service)
        self.assertIn("SERVER_PORT=1444", service)

    def test_generated_unit_passes_runtime_versions_when_supplied(self) -> None:
        paths = {
            "unit": Path("loader.service"),
            "homebrew": Path("/home/deck/homebrew"),
            "services": Path("/home/deck/homebrew/services"),
            "binary": Path("/runtime/decky-loader-runtime"),
        }
        with patch.object(installer, "_systemctl", return_value=SimpleNamespace(stdout="")):
            generated = installer._generated_unit(
                paths, Path("/runtime"), "deck", "loader.service", "127.0.0.1:1337",
                "http://127.0.0.1:8080", False, "fork", "https://api.github.com",
                "beallio/decky-loader", "https://nightly.link", "1.0",
                sdk_version="v4.0.0-pre1", python_version="3.14.8",
            ).decode()
        self.assertIn('"--sdk-version" "v4.0.0-pre1"', generated)
        self.assertIn('"--python-version" "3.14.8"', generated)

    def write_bundle(self, bundle: Path, sdk_tag: str, worker_version: str, worker_python: str = "3.11.9") -> None:
        files = {
            "decky-loader-runtime": b"rust executable",
            "DeckyPluginWorker": b"worker executable",
            "install.py": b"installer payload",
            "process_observer.py": b"observer payload",
            "assets/index.js": b"frontend asset",
            "locales/en-US.json": b"{}",
        }
        for relative, contents in files.items():
            path = bundle / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(contents)
            if relative in ("decky-loader-runtime", "DeckyPluginWorker"):
                path.chmod(0o755)
        manifest = {
            "kind": "decky-loader-runtime",
            "release_version": "v1.2.3-rust.4",
            "rust_executable": "decky-loader-runtime",
            "source_baseline": {
                "tag": sdk_tag,
                "commit": "a" * 40,
                "backend_tree": "b" * 40,
                "frontend_tree": "c" * 40,
            },
            "cargo_lock_sha256": "d" * 64,
            "runtime": {
                "frozen": True,
                "python": worker_python,
                "decky_version": worker_version,
            },
            "worker_packaging": "onefile",
            "sha256": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
        }
        (bundle / "bundle.json").write_text(json.dumps(manifest), encoding="utf-8")

    def test_stable_bundle_without_private_candidate_flags_is_accepted(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            bundle = Path(temporary)
            self.write_bundle(bundle, "v3.2.10", "v3.2.10")
            validated, parsed = installer._validate_bundle(str(bundle), user)
        self.assertEqual(validated, bundle)
        self.assertEqual(parsed["release_version"], "v1.2.3-rust.4")

    def test_build_facts_of_a_newer_release_do_not_block_installation(self):
        # The installed installer checks new releases; build facts are CI's job, not its.
        user = pwd.getpwuid(os.geteuid())
        for sdk_tag, worker_version, worker_python in (
            ("v3.3.0", "v3.3.0", "3.14.8"),
            ("v4.0.0-rc1", "v4.0.0-rc1", "3.15.0"),
            ("main", "v3.2.10", "3.10.13"),
        ):
            with self.subTest(sdk_tag=sdk_tag, worker_python=worker_python), tempfile.TemporaryDirectory() as temporary:
                bundle = Path(temporary)
                self.write_bundle(bundle, sdk_tag, worker_version, worker_python)
                installer._validate_bundle(str(bundle), user)

    def test_changed_or_unlisted_bundle_files_are_rejected(self):
        user = pwd.getpwuid(os.geteuid())
        for change in ("modify", "add"):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as temporary:
                bundle = Path(temporary)
                self.write_bundle(bundle, "v3.3.0", "v3.3.0")
                if change == "modify":
                    (bundle / "assets/index.js").write_bytes(b"tampered")
                else:
                    (bundle / "assets/extra.js").write_bytes(b"unlisted")
                with self.assertRaisesRegex(installer.InstallerError, "checksum"):
                    installer._validate_bundle(str(bundle), user)

    def test_update_hands_over_to_the_bundle_installer_only_when_it_matches_the_manifest(self):
        argv = ["install.py", "queue-install-bundle", "--bundle", "B", "--version", "v1.2.3-rust.4"]
        for tampered in (False, True):
            with self.subTest(tampered=tampered), tempfile.TemporaryDirectory() as temporary:
                bundle = Path(temporary)
                self.write_bundle(bundle, "v3.3.0", "v3.3.0")
                if tampered:
                    (bundle / "install.py").write_bytes(b"changed installer")
                with patch.object(installer.os, "execv") as execv, patch.object(installer.sys, "argv", argv):
                    if tampered:
                        with self.assertRaisesRegex(installer.InstallerError, "checksum"):
                            installer._hand_over_to_bundle_installer(str(bundle))
                        execv.assert_not_called()
                    else:
                        installer._hand_over_to_bundle_installer(str(bundle))
                        execv.assert_called_once_with(
                            installer.sys.executable,
                            [installer.sys.executable, "-B", str(bundle / "install.py"), *argv[1:]],
                        )

    def test_manager_unit_directory_comes_from_structured_manager_path(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            manager_directory = root / "manager-config" / "systemd" / "user"
            manager_directory.mkdir(parents=True)
            caller_directory = root / "caller-config" / "systemd" / "user"
            caller_directory.mkdir(parents=True)
            with (
                patch.object(
                    installer, "_manager_unit_paths",
                    return_value=(manager_directory, Path("/usr/lib/systemd/user")),
                ),
                patch.dict(os.environ, {"XDG_CONFIG_HOME": str(caller_directory.parent.parent)}),
            ):
                resolved = installer._user_unit_directory(user, create=False)
            self.assertEqual(resolved, manager_directory)
            self.assertTrue(caller_directory.is_dir())

    def test_unit_path_query_decodes_structured_paths_with_spaces(self):
        user = pwd.getpwuid(os.geteuid())
        expected = Path("/tmp/manager config/systemd/user")
        result = subprocess.CompletedProcess(
            args=[],
            returncode=0,
            stdout=json.dumps({"type": "as", "data": [str(expected)]}),
            stderr="",
        )
        with (
            patch.object(installer, "_busctl_path", return_value=Path("/usr/bin/busctl")),
            patch.object(installer, "_run_manager_command", return_value=result) as run,
        ):
            paths = installer._manager_unit_paths(user)
        self.assertEqual(paths, (expected,))
        self.assertIn("--json=short", run.call_args.args[1])

    def test_user_manager_commands_do_not_inherit_caller_config_home(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as runtime:
            with (
                patch.object(installer, "_user_runtime_directory", return_value=Path(runtime)),
                patch.dict(os.environ, {"XDG_CONFIG_HOME": "/caller/config"}),
            ):
                environment = installer._manager_environment(user)
        self.assertNotIn("XDG_CONFIG_HOME", environment)
        self.assertEqual(environment["XDG_RUNTIME_DIR"], runtime)


    def test_manager_unit_directory_check_does_not_create_missing_config_path(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            unit_directory = home / ".config" / "systemd" / "user"
            with patch.object(installer, "_manager_unit_paths", return_value=(unit_directory,)):
                resolved = installer._user_unit_directory(user, create=False)
            self.assertEqual(resolved, unit_directory)
            self.assertFalse(unit_directory.exists())

    def test_explicit_unit_directory_must_belong_to_manager_search_path(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            selected = Path(temporary) / "systemd" / "user"
            selected.mkdir(parents=True)
            other = Path(temporary) / "other" / "systemd" / "user"
            with patch.object(installer, "_manager_unit_paths", return_value=(selected,)):
                with self.assertRaisesRegex(installer.InstallerError, "not in .*manager UnitPath"):
                    installer._user_unit_directory(user, value=str(other))
            self.assertFalse(other.exists())

    def test_paths_reuse_persisted_manager_unit_directory(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            homebrew.mkdir()
            first_directory = root / "manager-config" / "systemd" / "user"
            first_directory.mkdir(parents=True)
            later_directory = root / "later-config" / "systemd" / "user"
            later_directory.mkdir(parents=True)
            with (
                patch.object(installer, "_require_user"),
                patch.object(
                    installer, "_manager_unit_paths",
                    side_effect=((first_directory,), (later_directory, first_directory)),
                ),
            ):
                first_paths = installer._paths(homebrew, "plugin_loader", user)
                second_paths = installer._paths(homebrew, "plugin_loader", user)
            self.assertEqual(first_paths["unit_dir"], first_directory)
            self.assertEqual(second_paths["unit_dir"], first_directory)
            directory_record = (
                homebrew / "services" / ".decky-user-installer" / "plugin_loader.service"
                / "unit-directory.json"
            )
            record = json.loads(directory_record.read_text(encoding="utf-8"))
            self.assertEqual(record["user_uid"], user.pw_uid)
            self.assertEqual(record["unit_directory"], str(first_directory))


    def test_bundle_verification_accepts_missing_homebrew_without_creating_it(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "fresh-homebrew"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            args = installer.argparse.Namespace(
                user=user.pw_name,
                homebrew=str(homebrew),
                service_name="plugin_loader",
                bundle=str(bundle),
                version="v1.2.3-rust.4",
            )
            with (
                patch.object(installer, "_require_user"),
                patch.object(installer, "_validate_bundle", return_value=(bundle, manifest)),
                patch.object(installer, "_verify_runtime"),
            ):
                verified_user, resolved_homebrew, *_ = installer._verify_bundle(args)
            self.assertEqual(verified_user, user)
            self.assertEqual(resolved_homebrew, homebrew)
            self.assertFalse(homebrew.exists())

    def test_bundle_check_is_nonmutating_for_missing_homebrew_and_unit_path(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "fresh-homebrew"
            unit_directory = root / ".config" / "systemd" / "user"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            with (
                patch.object(
                    installer, "_verify_bundle",
                    return_value=(user, homebrew, "plugin_loader.service", bundle, manifest),
                ),
                patch.object(installer, "_user_unit_directory", return_value=unit_directory),
                patch.object(installer, "_assert_no_system_instance"),
                patch.object(installer, "_assert_user_unit_source"),
            ):
                result = installer._check_bundle(installer.argparse.Namespace(migrate_legacy=False))
            self.assertEqual(result["unit_directory"], str(unit_directory))
            self.assertFalse(homebrew.exists())
            self.assertFalse(unit_directory.exists())

    def test_explicit_migration_check_runs_readiness_not_duplicate_rejection(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "existing-homebrew"
            unit_directory = root / ".config" / "systemd" / "user"
            bundle = root / "bundle"
            manifest = {"release_version": "v1.2.3-rust.4"}
            readiness = {"ready": True}
            with (
                patch.object(
                    installer, "_verify_bundle",
                    return_value=(user, homebrew, "plugin_loader.service", bundle, manifest),
                ),
                patch.object(installer, "_user_unit_directory", return_value=unit_directory),
                patch.object(installer, "_check_legacy_migration", return_value=readiness) as preflight,
                patch.object(installer, "_assert_no_system_instance") as duplicate_guard,
                patch.object(installer, "_assert_user_unit_source"),
            ):
                result = installer._check_bundle(installer.argparse.Namespace(migrate_legacy=True))
            duplicate_guard.assert_not_called()
            preflight.assert_called_once_with(
                homebrew,
                "plugin_loader.service",
                user,
                user_unit_directory=str(unit_directory),
            )
            self.assertEqual(result["legacy_migration"], readiness)
            self.assertEqual(result["unit_directory"], str(unit_directory))


    def test_system_service_instance_blocks_normal_user_scope(self):
        with tempfile.TemporaryDirectory() as temporary:
            paths = {
                "homebrew": Path(temporary),
                "unit": Path("plugin_loader.service"),
                "scope": "user",
                "user": pwd.getpwuid(os.geteuid()),
            }
            with patch.object(installer, "_unit_properties", return_value={
                "LoadState": "loaded", "ActiveState": "inactive", "MainPID": "0",
            }):
                with self.assertRaisesRegex(installer.InstallerError, "add --migrate-legacy"):
                    installer._assert_no_system_instance(paths)

    def test_masked_legacy_service_allows_user_scope_only_after_completed_migration(self):
        paths = {
            "homebrew": Path("/nonexistent-homebrew"),
            "unit": Path("plugin_loader.service"),
            "scope": "user",
            "user": pwd.getpwuid(os.geteuid()),
        }
        masked = {"LoadState": "masked", "ActiveState": "inactive", "MainPID": "0"}
        for phase, mask_on_disk, allowed in (
            ("services-user-owned", True, True),
            ("forgotten", True, True),
            ("parked", True, False),
            ("restoring", True, True),
            ("restoring", False, False),
        ):
            with self.subTest(phase=phase, mask_on_disk=mask_on_disk), \
                    patch.object(installer, "_unit_properties", return_value=masked), \
                    patch.object(installer, "_legacy_mask_on_disk", return_value=mask_on_disk), \
                    patch.object(installer, "_read_legacy_status", return_value={"phase": phase}):
                if allowed:
                    installer._assert_no_system_instance(paths)
                else:
                    with self.assertRaises(installer.InstallerError):
                        installer._assert_no_system_instance(paths)

    def legacy_args(self):
        user = pwd.getpwuid(os.geteuid())
        return SimpleNamespace(homebrew="/", service_name="plugin_loader", user=user.pw_name,
                               user_unit_directory=None), user

    def test_forget_requires_a_completed_migration(self):
        args, user = self.legacy_args()
        record = {"user_uid": user.pw_uid, "user": user.pw_name, "phase": "parked", "service": "plugin_loader.service"}
        with patch.object(installer, "_require_root"), \
                patch.object(installer, "_read_legacy_record", return_value=(Path("/nonexistent"), record)), \
                patch.object(installer, "_write_legacy_record") as write:
            with self.assertRaisesRegex(installer.InstallerError, "completed migration"):
                installer._run_legacy_forget(args)
        write.assert_not_called()

    def test_restore_refuses_after_forget(self):
        args, user = self.legacy_args()
        for phase in ("forgetting", "forgotten"):
            record = {"user_uid": user.pw_uid, "user": user.pw_name, "phase": phase, "service": "plugin_loader.service"}
            with self.subTest(phase=phase), \
                    patch.object(installer, "_require_root"), \
                    patch.object(installer, "_read_legacy_record", return_value=(Path("/nonexistent"), record)), \
                    patch.object(installer, "_write_legacy_record") as write:
                with self.assertRaisesRegex(installer.InstallerError, "cannot be restored"):
                    installer._run_legacy_restore(args)
                write.assert_not_called()

    def fake_root_directory(self, directory: Path):
        def open_root_directory(path):
            self.assertEqual(path, Path("/etc/systemd/system"))
            return os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        return open_root_directory

    @contextmanager
    def legacy_migration_preflight(self, root: Path, phase: str = "services-user-owned"):
        user = SimpleNamespace(pw_uid=4242, pw_name="deck", pw_gid=4242, pw_dir="/home/deck")
        homebrew = root / "homebrew"
        services = homebrew / "services"
        services.mkdir(parents=True)
        unit_directory = root / "unit"
        unit_directory.mkdir()
        systemd = root / "systemd"
        systemd.mkdir()
        parked = systemd / f"plugin_loader.service.decky-legacy-{user.pw_uid}.parked"

        def open_services(_homebrew, _user):
            homebrew_fd = os.open(homebrew, os.O_RDONLY | os.O_DIRECTORY)
            services_fd = os.open("services", os.O_RDONLY | os.O_DIRECTORY, dir_fd=homebrew_fd)
            return services, homebrew_fd, services_fd, os.fstat(services_fd)

        with (
            patch.object(installer.pwd, "getpwuid", return_value=user),
            patch.object(installer, "_user_unit_directory", return_value=unit_directory),
            patch.object(installer, "_capture_activation", return_value={
                "load_state": "loaded", "running": True, "enabled": True,
            }),
            patch.object(installer, "_unit_properties", return_value={
                "FragmentPath": "/etc/systemd/system/plugin_loader.service",
            }),
            patch.object(installer, "_systemctl", return_value=subprocess.CompletedProcess(
                [], 0, f"WorkingDirectory={services}\n", "",
            )),
            patch.object(installer, "_open_services_directory", side_effect=open_services),
            patch.object(installer, "_legacy_system_sources", return_value=[
                Path("/etc/systemd/system/plugin_loader.service"),
            ]),
            patch.object(installer, "_open_root_directory", side_effect=self.fake_root_directory(systemd)),
            patch.object(installer, "_legacy_store_preflight"),
            patch.object(installer, "_read_legacy_status", return_value={"phase": phase}),
            patch.object(installer, "_user_data_ownership", return_value=0),
        ):
            yield SimpleNamespace(
                user=user,
                homebrew=homebrew,
                services=services,
                unit_directory=unit_directory,
                systemd=systemd,
                parked=parked,
            )

    def legacy_migration_record(self, fixture, parked_identity, mask_identity):
        return {
            "service": "plugin_loader.service",
            "homebrew": str(fixture.homebrew),
            "user": fixture.user.pw_name,
            "user_uid": fixture.user.pw_uid,
            "user_unit_directory": str(fixture.unit_directory),
            "phase": "services-user-owned",
            "files": [{
                "source": "/etc/systemd/system/plugin_loader.service",
                "parked_path": f"/etc/systemd/system/{fixture.parked.name}",
                "identity": parked_identity,
            }],
            "persistent_mask": {
                "path": "/etc/systemd/system/plugin_loader.service",
                "identity": mask_identity,
                "state": "installed",
            },
        }

    def test_superseded_migration_preflight_passes(self):
        with tempfile.TemporaryDirectory() as temporary:
            with self.legacy_migration_preflight(Path(temporary)) as fixture:
                (fixture.systemd / "plugin_loader.service").write_bytes(b"[Unit]\nnew official unit\n")
                fixture.parked.write_bytes(b"[Unit]\nold official unit\n")
                result = installer._check_legacy_migration(
                    fixture.homebrew, "plugin_loader.service", fixture.user,
                )
            self.assertTrue(result["ok"])
            self.assertTrue(result["superseded_migration"])

    def test_superseded_migration_retirement_unlinks_parked_unit_and_marks_restored(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with self.legacy_migration_preflight(root) as fixture:
                (fixture.systemd / "plugin_loader.service").write_bytes(b"[Unit]\nnew official unit\n")
                fixture.parked.write_bytes(b"[Unit]\nold official unit\n")
                previous_mask = fixture.systemd / ".previous-mask"
                previous_mask.symlink_to("/dev/null")
                previous_info = previous_mask.lstat()
                parked_info = fixture.parked.stat()
                record = self.legacy_migration_record(
                    fixture,
                    [parked_info.st_dev, parked_info.st_ino],
                    [previous_info.st_dev, previous_info.st_ino],
                )
                legacy_directory = root / "legacy"
                record_path = legacy_directory / "private" / "record.json"
                with (
                    patch.object(installer, "_read_legacy_record", return_value=(legacy_directory, record)),
                    patch.object(installer, "_write_legacy_record") as write,
                ):
                    retired = installer._retire_superseded_legacy_migration(
                        fixture.homebrew, "plugin_loader.service", fixture.user,
                    )
                self.assertTrue(retired)
                self.assertFalse(fixture.parked.exists())
                self.assertEqual(record["phase"], "restored")
                write.assert_called_once_with(record_path, record)

    def test_superseded_migration_retirement_retries_after_unlink_before_record_write(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with self.legacy_migration_preflight(root) as fixture:
                (fixture.systemd / "plugin_loader.service").write_bytes(b"[Unit]\nnew official unit\n")
                fixture.parked.write_bytes(b"[Unit]\nold official unit\n")
                previous_mask = fixture.systemd / ".previous-mask"
                previous_mask.symlink_to("/dev/null")
                previous_info = previous_mask.lstat()
                parked_info = fixture.parked.stat()
                identities = (
                    [parked_info.st_dev, parked_info.st_ino],
                    [previous_info.st_dev, previous_info.st_ino],
                )
                legacy_directory = root / "legacy"
                interrupted = self.legacy_migration_record(fixture, *identities)
                with (
                    patch.object(installer, "_read_legacy_record", return_value=(legacy_directory, interrupted)),
                    patch.object(installer, "_write_legacy_record", side_effect=OSError("power lost")),
                ):
                    with self.assertRaises(OSError):
                        installer._retire_superseded_legacy_migration(
                            fixture.homebrew, "plugin_loader.service", fixture.user,
                        )
                self.assertFalse(fixture.parked.exists())

                # The stored record and public status still say the migration is complete.
                self.assertTrue(installer._check_legacy_migration(
                    fixture.homebrew, "plugin_loader.service", fixture.user,
                )["superseded_migration"])
                record = self.legacy_migration_record(fixture, *identities)
                with (
                    patch.object(installer, "_read_legacy_record", return_value=(legacy_directory, record)),
                    patch.object(installer, "_write_legacy_record") as write,
                ):
                    self.assertTrue(installer._retire_superseded_legacy_migration(
                        fixture.homebrew, "plugin_loader.service", fixture.user,
                    ))
                self.assertEqual(record["phase"], "restored")
                write.assert_called_once_with(legacy_directory / "private" / "record.json", record)

    def test_superseded_migration_retirement_rejects_changed_parked_unit(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with self.legacy_migration_preflight(root) as fixture:
                (fixture.systemd / "plugin_loader.service").write_bytes(b"[Unit]\nnew official unit\n")
                fixture.parked.write_bytes(b"[Unit]\nold official unit\n")
                previous_mask = fixture.systemd / ".previous-mask"
                previous_mask.symlink_to("/dev/null")
                previous_info = previous_mask.lstat()
                record = self.legacy_migration_record(
                    fixture,
                    [previous_info.st_dev, previous_info.st_ino],
                    [previous_info.st_dev, previous_info.st_ino],
                )
                with (
                    patch.object(installer, "_read_legacy_record", return_value=(root / "legacy", record)),
                    patch.object(installer, "_write_legacy_record") as write,
                ):
                    with self.assertRaisesRegex(installer.InstallerError, "parked legacy unit changed"):
                        installer._retire_superseded_legacy_migration(
                            fixture.homebrew, "plugin_loader.service", fixture.user,
                        )
                self.assertTrue(fixture.parked.exists())
                self.assertEqual(record["phase"], "services-user-owned")
                write.assert_not_called()

    def test_completed_migration_with_intact_mask_still_fails(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with self.legacy_migration_preflight(root) as fixture:
                mask = fixture.systemd / "plugin_loader.service"
                mask.symlink_to("/dev/null")
                fixture.parked.write_bytes(b"[Unit]\nold official unit\n")
                with self.assertRaisesRegex(installer.InstallerError, "park path already exists"):
                    installer._check_legacy_migration(
                        fixture.homebrew, "plugin_loader.service", fixture.user,
                    )
                mask_info = mask.lstat()
                parked_info = fixture.parked.stat()
                record = self.legacy_migration_record(
                    fixture,
                    [parked_info.st_dev, parked_info.st_ino],
                    [mask_info.st_dev, mask_info.st_ino],
                )
                with (
                    patch.object(installer, "_read_legacy_record", return_value=(root / "legacy", record)),
                    patch.object(installer, "_write_legacy_record") as write,
                ):
                    retired = installer._retire_superseded_legacy_migration(
                        fixture.homebrew, "plugin_loader.service", fixture.user,
                    )
                self.assertFalse(retired)
                self.assertTrue(fixture.parked.exists())
                write.assert_not_called()

    def test_migration_preflight_and_retirement_reject_present_user_unit(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with self.legacy_migration_preflight(root) as fixture:
                (fixture.systemd / "plugin_loader.service").write_bytes(b"[Unit]\nnew official unit\n")
                fixture.parked.write_bytes(b"[Unit]\nold official unit\n")
                (fixture.unit_directory / "plugin_loader.service").write_text("[Unit]\n", encoding="utf-8")
                with self.assertRaisesRegex(
                    installer.InstallerError, "already exists; refusing cross-scope duplicate migration",
                ):
                    installer._check_legacy_migration(
                        fixture.homebrew, "plugin_loader.service", fixture.user,
                    )
                previous_mask = fixture.systemd / ".previous-mask"
                previous_mask.symlink_to("/dev/null")
                previous_info = previous_mask.lstat()
                parked_info = fixture.parked.stat()
                record = self.legacy_migration_record(
                    fixture,
                    [parked_info.st_dev, parked_info.st_ino],
                    [previous_info.st_dev, previous_info.st_ino],
                )
                with (
                    patch.object(installer, "_read_legacy_record", return_value=(root / "legacy", record)),
                    patch.object(installer, "_write_legacy_record") as write,
                ):
                    retired = installer._retire_superseded_legacy_migration(
                        fixture.homebrew, "plugin_loader.service", fixture.user,
                    )
                self.assertFalse(retired)
                self.assertTrue(fixture.parked.exists())
                write.assert_not_called()

    def test_superseded_migration_requires_a_completed_phase(self):
        for phase, expected in (
            ("services-user-owned", True),
            ("installed", True),
            ("prepared", False),
            ("parked", False),
            ("restoring", False),
            ("restored", False),
            ("forgetting", False),
            ("forgotten", False),
        ):
            with self.subTest(phase=phase):
                self.assertEqual(
                    installer._legacy_migration_superseded(
                        {"phase": phase},
                        mask_intact=False,
                        user_unit_present=False,
                    ),
                    expected,
                )

    def test_recorded_services_directory_accepts_only_its_journaled_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            homebrew = Path(temporary)
            services = homebrew / "services"
            services.mkdir(mode=0o755)
            info = services.stat()
            # The journal is JSON, so the identity is reloaded as a list.
            record = json.loads(json.dumps({
                "user_uid": os.geteuid(),
                "services_directory": {"identity": [info.st_dev, info.st_ino]},
            }))
            homebrew_fd, services_fd, opened = installer._open_recorded_services(homebrew, record)
            os.close(services_fd)
            os.close(homebrew_fd)
            self.assertEqual((opened.st_dev, opened.st_ino), (info.st_dev, info.st_ino))
            services.rename(homebrew / "replaced")
            services.mkdir(mode=0o755)
            with self.assertRaisesRegex(installer.InstallerError, "changed after its migration snapshot"):
                installer._open_recorded_services(homebrew, record)

    @unittest.skipIf(os.geteuid() == 0, "requires an ordinary user-owned directory")
    def test_legacy_snapshot_rejects_user_owned_system_unit_parent(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = root / "plugin_loader.service"
            original.write_bytes(b"original unit")
            original.chmod(0o640)
            saved_file = root / "snapshot"
            with self.assertRaisesRegex(installer.InstallerError, "root-protected"):
                installer._snapshot_legacy_file(original, saved_file)
            self.assertEqual(original.read_bytes(), b"original unit")
            self.assertEqual(original.stat().st_mode & 0o777, 0o640)
            self.assertFalse(saved_file.exists())

    def test_restore_retry_skips_an_already_removed_persistent_mask(self):
        # After a partial restore the original unit is back at the mask path; a retry
        # must not compare it with the old mask identity or rewrite the journal.
        record = {
            "service": "plugin_loader.service",
            "persistent_mask": {
                "path": "/etc/systemd/system/plugin_loader.service",
                "identity": [1, 2],
                "state": "removed",
            },
        }
        with patch.object(installer, "_write_legacy_record") as write:
            installer._remove_legacy_persistent_mask(record, Path("/nonexistent/record.json"))
        write.assert_not_called()
        self.assertEqual(record["persistent_mask"]["state"], "removed")

    def test_restore_accepts_copied_persistent_mask_symlink(self):
        with tempfile.TemporaryDirectory() as temporary:
            systemd = Path(temporary)
            mask = systemd / "plugin_loader.service"
            mask.symlink_to("/dev/null")
            info = mask.lstat()
            record = {
                "service": "plugin_loader.service",
                "files": [],
                "persistent_mask": {
                    "path": "/etc/systemd/system/plugin_loader.service",
                    "identity": [info.st_dev, info.st_ino + 1],
                    "state": "installed",
                },
            }
            ownership = nullcontext() if os.geteuid() == 0 else self.simulated_owner([mask])
            with (
                ownership,
                patch.object(installer, "_open_root_directory", side_effect=self.fake_root_directory(systemd)),
                patch.object(installer, "_write_legacy_record") as write,
            ):
                installer._remove_legacy_persistent_mask(record, Path("/nonexistent/record.json"))
            self.assertFalse(mask.exists() or mask.is_symlink())
            self.assertEqual(record["persistent_mask"]["state"], "removed")
            write.assert_called_once_with(Path("/nonexistent/record.json"), record)

    def test_restore_rejects_replaced_persistent_mask_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            systemd = Path(temporary)
            mask = systemd / "plugin_loader.service"
            mask.write_bytes(b"[Unit]\nnew official unit\n")
            info = mask.lstat()
            record = {
                "service": "plugin_loader.service",
                "files": [],
                "persistent_mask": {
                    "path": "/etc/systemd/system/plugin_loader.service",
                    "identity": [info.st_dev, info.st_ino],
                    "state": "installed",
                },
            }
            with (
                patch.object(installer, "_open_root_directory", side_effect=self.fake_root_directory(systemd)),
                patch.object(installer, "_write_legacy_record") as write,
            ):
                with self.assertRaisesRegex(installer.InstallerError, "mask was replaced"):
                    installer._remove_legacy_persistent_mask(record, Path("/nonexistent/record.json"))
            self.assertTrue(mask.exists())
            self.assertEqual(record["persistent_mask"]["state"], "installed")
            write.assert_not_called()

    def test_restore_accepts_copied_unit_file_with_new_inode(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            systemd = root / "systemd"
            systemd.mkdir()
            source = systemd / "plugin_loader.service"
            source.write_bytes(b"[Unit]\nold official unit\n")
            source.chmod(0o644)
            os.utime(source, ns=(1_000_000_000, 2_000_000_000))
            info = source.lstat()
            snapshot = root / "snapshot"
            snapshot.write_bytes(source.read_bytes())
            record_path = root / "record.json"
            item = {
                "source": str(source),
                "snapshot": "snapshot",
                "kind": "file",
                "metadata": installer._metadata(source, info),
                "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                "identity": [info.st_dev, info.st_ino + 1000],
            }
            record = {"service": "plugin_loader.service", "files": [item]}

            def open_root(_path):
                return os.open(systemd, os.O_RDONLY | os.O_DIRECTORY)

            with (
                patch.object(installer, "_open_root_directory", side_effect=open_root),
                patch.object(installer, "_write_legacy_record") as write,
            ):
                installer._restore_legacy_file(source, snapshot, item, record, record_path, 0)
            self.assertEqual(item["restore_journal"], {
                "state": "restored-original",
                "restored_identity": [info.st_dev, info.st_ino],
            })
            write.assert_called_once_with(record_path, record)

    def test_restore_rejects_copied_unit_file_with_different_content(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            systemd = root / "systemd"
            systemd.mkdir()
            source = systemd / "plugin_loader.service"
            source.write_bytes(b"[Unit]\nold official unit\n")
            source.chmod(0o644)
            os.utime(source, ns=(1_000_000_000, 2_000_000_000))
            info = source.lstat()
            metadata = installer._metadata(source, info)
            snapshot = root / "snapshot"
            snapshot.write_bytes(source.read_bytes())
            record_path = root / "record.json"
            item = {
                "source": str(source),
                "snapshot": "snapshot",
                "kind": "file",
                "metadata": metadata,
                "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                "identity": [info.st_dev, info.st_ino + 1000],
            }
            record = {"service": "plugin_loader.service", "files": [item]}
            source.write_bytes(b"[Unit]\nchanged after the OS update\n")
            source.chmod(metadata["mode"])
            os.utime(source, ns=(metadata["atime_ns"], metadata["mtime_ns"]))

            def open_root(_path):
                return os.open(systemd, os.O_RDONLY | os.O_DIRECTORY)

            with (
                patch.object(installer, "_open_root_directory", side_effect=open_root),
                patch.object(installer, "_write_legacy_record") as write,
            ):
                with self.assertRaisesRegex(installer.InstallerError, "outside inode"):
                    installer._restore_legacy_file(source, snapshot, item, record, record_path, 0)
            self.assertNotIn("restore_journal", item)
            write.assert_not_called()

    def test_restore_preflight_refuses_bad_mask_before_stopping_user_service(self):
        user = SimpleNamespace(pw_uid=4242, pw_name="deck", pw_gid=4242, pw_dir="/home/deck")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            systemd = root / "systemd"
            systemd.mkdir()
            bad_mask = systemd / "plugin_loader.service"
            bad_mask.write_bytes(b"[Unit]\nreplaced unit\n")
            mask_info = bad_mask.lstat()
            legacy_directory = (root / "legacy").resolve()
            helper_directory = legacy_directory / "helper"
            helper_directory.mkdir(parents=True)
            helper = helper_directory / "install.py"
            helper.write_bytes(b"#!/usr/bin/env python3\n")
            helper.chmod(0o755)
            record = {
                "service": "plugin_loader.service",
                "user": user.pw_name,
                "user_uid": user.pw_uid,
                "user_unit_directory": str(root / "unit"),
                "phase": "services-user-owned",
                "files": [],
                "persistent_mask": {
                    "path": "/etc/systemd/system/plugin_loader.service",
                    "identity": [mask_info.st_dev, mask_info.st_ino],
                    "state": "installed",
                },
            }
            args = SimpleNamespace(
                homebrew=str(root),
                service_name="plugin_loader",
                user=user.pw_name,
                user_unit_directory=None,
            )
            ownership = nullcontext() if os.geteuid() == 0 else self.simulated_owner([helper])
            with (
                ownership,
                patch.object(installer, "_require_root"),
                patch.object(installer.pwd, "getpwnam", return_value=user),
                patch.object(installer, "__file__", str(helper)),
                patch.object(installer, "_open_root_directory", side_effect=self.fake_root_directory(systemd)),
                patch.object(installer, "_read_legacy_record", return_value=(legacy_directory, record)),
                patch.object(installer, "_write_legacy_record") as write,
                patch.object(installer, "_stop_legacy_user_service_as_user") as stop_user,
            ):
                with self.assertRaisesRegex(installer.InstallerError, "mask was replaced"):
                    installer._run_legacy_restore(args)
            stop_user.assert_not_called()
            write.assert_not_called()
            self.assertEqual(record["phase"], "services-user-owned")

    def test_refresh_legacy_helper_refuses_finished_phases(self):
        user = SimpleNamespace(pw_uid=4242, pw_name="deck")
        args = SimpleNamespace(homebrew="/", service_name="plugin_loader", user=user.pw_name)
        for phase in ("restored", "forgetting", "forgotten"):
            record = {
                "user_uid": user.pw_uid,
                "user": user.pw_name,
                "phase": phase,
                "service": "plugin_loader.service",
            }
            with self.subTest(phase=phase), \
                    patch.object(installer, "_require_root"), \
                    patch.object(installer.pwd, "getpwnam", return_value=user), \
                    patch.object(installer, "_read_legacy_record", return_value=(Path("/nonexistent"), record)), \
                    patch.object(installer, "_install_legacy_helpers") as install_helpers:
                with self.assertRaisesRegex(installer.InstallerError, "cannot be refreshed"):
                    installer._run_legacy_refresh_helper(args)
                install_helpers.assert_not_called()

    def test_refresh_legacy_helper_installs_protected_helpers(self):
        user = SimpleNamespace(pw_uid=4242, pw_name="deck")
        directory = Path("/var/lib/decky-loader-runtime/legacy-migrations/4242/plugin_loader.service")
        record = {
            "user_uid": user.pw_uid,
            "user": user.pw_name,
            "phase": "services-user-owned",
            "service": "plugin_loader.service",
        }
        args = SimpleNamespace(homebrew="/", service_name="plugin_loader", user=user.pw_name)
        with (
            patch.object(installer, "_require_root"),
            patch.object(installer.pwd, "getpwnam", return_value=user),
            patch.object(installer, "_read_legacy_record", return_value=(directory, record)),
            patch.object(installer, "_install_legacy_helpers") as install_helpers,
        ):
            result = installer._run_legacy_refresh_helper(args)
        install_helpers.assert_called_once_with(directory, user.pw_uid, "plugin_loader.service")
        self.assertEqual(result["command"], "refresh-legacy-helper")
        self.assertEqual(result["ok"], True)
        self.assertEqual(result["service"], "plugin_loader.service")
        self.assertEqual(result["user"], "deck")
        self.assertEqual(result["helper"], str(directory / "helper" / "install.py"))

    @unittest.skipIf(os.geteuid() == 0, "stop-record recovery uses a non-root user runtime directory")
    def test_shutdown_record_survives_fresh_call_and_does_not_claim_reused_pid(self):
        user = pwd.getpwuid(os.geteuid())
        unit = "decky-stop-fresh-recovery.service"
        group = f"/user.slice/user-{user.pw_uid}.slice/user@{user.pw_uid}.service/app.slice/{unit}"
        process = [Process(42, 100, "Z", 1, 42, 42, "plugin helper", (group,))]
        properties_calls = [0]
        clock = [0.0]

        def properties(_paths):
            result = {
                "LoadState": "not-found",
                "ActiveState": "inactive",
                "MainPID": "0",
                "ControlGroup": group if properties_calls[0] == 0 else "",
            }
            properties_calls[0] += 1
            return result

        def snapshot(control_group, *, retained=None):
            current = process[0]
            if control_group != group:
                return {}
            if retained and current.start_ticks != retained.get(current.pid):
                return {}
            if group in current.cgroups:
                return {current.pid: current}
            return {}

        def sleep(seconds):
            clock[0] += seconds

        with tempfile.TemporaryDirectory() as runtime:
            with (
                patch.object(installer, "_user_runtime_directory", return_value=Path(runtime)),
                patch.object(installer, "_unit_properties", side_effect=properties),
                patch.object(installer, "_systemctl", side_effect=AssertionError("unit is already inactive")),
                patch.object(installer, "cgroup_processes", side_effect=snapshot),
                patch.object(installer.time, "monotonic", side_effect=lambda: clock[0]),
                patch.object(installer.time, "sleep", side_effect=sleep),
            ):
                with self.assertRaisesRegex(installer.InstallerError, "PID 42"):
                    installer.stop_service(unit)
                state_file = Path(runtime) / "decky-loader" / "stop-records" / f"{unit}.json"
                saved = json.loads(state_file.read_text(encoding="utf-8"))
                self.assertEqual(saved["identities"], [[42, 100]])

                # A new stop call reloads the persisted start epoch. A reused PID
                # outside the stopped cgroup is not adopted as the old helper.
                process[0] = Process(42, 200, "S", 1, 50, 50, "unrelated", ("/other",))
                properties_calls[0] = 0
                installer.stop_service(unit)
                self.assertFalse(state_file.exists())

    def test_exclusive_json_is_not_visible_until_fully_written(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "accepted.json"
            write_started = threading.Event()
            allow_write = threading.Event()
            results = []
            errors = []
            original_fdopen = os.fdopen

            class PausedStream:
                def __init__(self, stream):
                    self.stream = stream

                def __enter__(self):
                    self.stream.__enter__()
                    return self

                def __exit__(self, *arguments):
                    return self.stream.__exit__(*arguments)

                def write(self, data):
                    write_started.set()
                    if not allow_write.wait(5):
                        raise TimeoutError("writer was not released")
                    return self.stream.write(data)

                def flush(self):
                    return self.stream.flush()

                def fileno(self):
                    return self.stream.fileno()

            def paused_fdopen(descriptor, mode):
                return PausedStream(original_fdopen(descriptor, mode))

            def write_json():
                try:
                    results.append(installer._write_json_exclusive(path, {"payload": "complete" * 4096}))
                except BaseException as error:
                    errors.append(error)

            with patch.object(installer.os, "fdopen", side_effect=paused_fdopen):
                writer = threading.Thread(target=write_json)
                writer.start()
                try:
                    self.assertTrue(write_started.wait(5))
                    self.assertFalse(path.exists(), "readers must not observe the final path during the write")
                finally:
                    allow_write.set()
                    writer.join(timeout=5)

            self.assertFalse(writer.is_alive())
            if errors:
                raise errors[0]
            self.assertEqual(results, [True])
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"payload": "complete" * 4096})
            self.assertFalse(installer._write_json_exclusive(path, {"payload": "replacement"}))
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"payload": "complete" * 4096})

    def test_installer_requires_python_311(self):
        with patch.object(installer.sys, "version_info", (3, 10, 13)):
            with self.assertRaisesRegex(installer.InstallerError, "Python 3.11 or newer"):
                installer._require_system_python()
        with patch.object(installer.sys, "version_info", (3, 11, 0)):
            installer._require_system_python()

    def test_runtime_staging_fsyncs_copied_files_and_directories(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            bundle = root / "bundle"
            bundle.mkdir()
            self.write_bundle(bundle, "v3.2.10", "v3.2.10")
            manifest = json.loads((bundle / "bundle.json").read_text(encoding="utf-8"))
            paths = {name: root / name for name in ("runtimes", "homebrew", "services", "state")}
            for path in paths.values():
                path.mkdir()
            files_synced = []
            directories_synced = []
            original_sync_file = installer._fsync_file
            original_sync_directory = installer._fsync_directory

            def sync_file(path):
                files_synced.append(path)
                original_sync_file(path)

            def sync_directory(path):
                directories_synced.append(path)
                original_sync_directory(path)

            with (
                patch.object(installer, "_check_runtime_access"),
                patch.object(installer, "_fsync_file", side_effect=sync_file),
                patch.object(installer, "_fsync_directory", side_effect=sync_directory),
            ):
                staging, final = installer._make_runtime(bundle, manifest, paths, "transaction", user)

            expected_files = {path for path in staging.rglob("*") if path.is_file()}
            expected_directories = {staging, *(path for path in staging.rglob("*") if path.is_dir())}
            self.assertEqual(set(files_synced), expected_files)
            self.assertEqual(set(directories_synced), expected_directories)
            self.assertTrue(staging.is_dir())
            self.assertFalse(final.exists())

    def test_prune_keeps_three_undo_steps_and_the_runtimes_they_start(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            paths = {name: root / name for name in ("homebrew", "history", "runtimes", "units")}
            for path in paths.values():
                path.mkdir()
            paths.update(unit=root / "units" / "plugin_loader.service", head=root / "head.json")

            def runtime(number):
                return f"{number + 100:032x}"

            def unit_text(number):
                return f"ExecStart=/x --worker {paths['runtimes']}/{runtime(number)}/DeckyPluginWorker\n"

            def write_record(number, operation, parent):
                record_id = f"{number:032x}"
                before = paths["history"] / record_id / "before"
                before.mkdir(parents=True)
                (before / "unit").write_text(unit_text(number - 1), encoding="utf-8")
                record = {
                    "schema": 1, "id": record_id, "service": "plugin_loader.service",
                    "homebrew": str(paths["homebrew"]), "operation": operation,
                    "parent": parent, "files": {}, "activation": {},
                }
                (paths["history"] / record_id / "record.json").write_text(json.dumps(record), encoding="utf-8")
                return record_id

            parent = None
            for number in range(1, 6):
                (paths["runtimes"] / runtime(number)).mkdir()
                parent = write_record(number, "install", parent)
            orphan_rollback = write_record(99, "rollback", None)
            paths["unit"].write_text(unit_text(5), encoding="utf-8")
            paths["head"].write_text(json.dumps({"id": parent}), encoding="utf-8")

            installer._prune_history(paths)

            self.assertEqual({entry.name for entry in paths["history"].iterdir()}, {f"{n:032x}" for n in (3, 4, 5)})
            self.assertNotIn(orphan_rollback, {entry.name for entry in paths["history"].iterdir()})
            self.assertIsNone(installer._current_record(paths, f"{3:032x}")["parent"])
            self.assertEqual({entry.name for entry in paths["runtimes"].iterdir()}, {runtime(n) for n in (2, 3, 4, 5)})

            # A current unit that names no runtime must not make every runtime look unused.
            paths["unit"].write_text("ExecStart=/x\n", encoding="utf-8")
            installer._prune_history(paths)
            self.assertEqual({entry.name for entry in paths["runtimes"].iterdir()}, {runtime(n) for n in (2, 3, 4, 5)})

    def test_root_plugin_adoption_restores_original_when_stage_rename_fails(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            plugins = Path(temporary) / "plugins"
            original = plugins / "Demo"
            original.mkdir(parents=True)
            (original / "plugin.json").write_text('{"flags":["root"]}', encoding="utf-8")
            (original / "main.py").write_text("original plugin\n", encoding="utf-8")
            plugins_fd = os.open(plugins, os.O_RDONLY | os.O_DIRECTORY)
            created_stage_inodes = set()
            original_mkdir = os.mkdir
            original_fstat = os.fstat
            original_rename = os.rename
            rename_calls = []

            def record_stage_mkdir(name, mode=0o777, *, dir_fd=None):
                result = original_mkdir(name, mode, dir_fd=dir_fd)
                if isinstance(name, str) and name.startswith(".decky-root-adopt-"):
                    created_stage_inodes.add(os.stat(name, dir_fd=dir_fd, follow_symlinks=False).st_ino)
                return result

            def report_root_owned_stage(descriptor):
                info = original_fstat(descriptor)
                if info.st_ino in created_stage_inodes:
                    return os.stat_result((*info[:4], 0, *info[5:]))
                return info

            def fail_install_rename(source, destination, **kwargs):
                rename_calls.append((source, destination))
                if len(rename_calls) == 2:
                    raise OSError("synthetic staged rename failure")
                return original_rename(source, destination, **kwargs)

            # _adopt_root_plugin owns the descriptor from _open_plugins_root and closes it.
            with (
                patch.object(installer, "_open_plugins_root", return_value=plugins_fd),
                patch.object(installer, "_root_host_tree_hash", return_value={"tree_sha256": "a" * 64}),
                patch.object(installer.os, "mkdir", side_effect=record_stage_mkdir),
                patch.object(installer.os, "fstat", side_effect=report_root_owned_stage),
                patch.object(installer.os, "rename", side_effect=fail_install_rename),
            ):
                with self.assertRaisesRegex(OSError, "synthetic staged rename failure"):
                    installer._adopt_root_plugin(Path("/runtime"), Path(temporary), "Demo", user)

            self.assertEqual((original / "plugin.json").read_text(encoding="utf-8"), '{"flags":["root"]}')
            self.assertEqual((original / "main.py").read_text(encoding="utf-8"), "original plugin\n")
            self.assertEqual({path.name for path in plugins.iterdir()}, {"Demo"})

    def test_failed_root_enable_restores_files_and_removes_the_new_runtime(self):
        user = pwd.getpwuid(os.geteuid())
        for failing in ("daemon-reload", "enable"):
            with self.subTest(failing=failing), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                state_root = root / "root-host"
                state = state_root / str(user.pw_uid)
                units = root / "systemd"
                state.mkdir(parents=True)
                units.mkdir()
                config = state / "config.json"
                original_config = json.dumps({"release_repository": "owner/previous", "runtime": "old"}).encode()
                config.write_bytes(original_config)
                config.chmod(0o640)
                state_file = state / "state.json"
                original_state = b'{"plugins": {}}\n'
                state_file.write_bytes(original_state)
                unit_name = installer._root_host_unit_name(user)
                service = units / f"{unit_name}.service"
                socket = units / f"{unit_name}.socket"
                original_service = b"previous service unit\n"
                service.write_bytes(original_service)
                service.chmod(0o600)
                new_runtime = state / "runtimes" / "new"
                calls = []

                def install_runtime(bundle, account, state_directory, created):
                    new_runtime.mkdir(parents=True)
                    created.append(new_runtime)
                    return new_runtime, {"release_version": "new-release"}

                def systemctl(paths, *arguments, check=True, **kwargs):
                    calls.append(arguments)
                    # Forward steps run checked; the rollback's own calls are unchecked and succeed.
                    if check and arguments[0] == failing:
                        raise installer.InstallerError(f"synthetic {failing} failure")
                    return subprocess.CompletedProcess(arguments, 0, "", "")

                def read_config(path):
                    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None

                args = argparse.Namespace(user=user.pw_name, homebrew=str(root / "homebrew"),
                                          bundle=str(root / "bundle"), adopt=None)
                with (
                    patch.object(installer, "_require_root"),
                    patch.object(installer, "_homebrew_path", return_value=root / "homebrew"),
                    patch.object(installer, "ROOT_HOST_STATE", state_root),
                    patch.object(installer, "ROOT_HOST_UNIT_DIRECTORY", units),
                    patch.object(installer, "_install_root_runtime", side_effect=install_runtime),
                    patch.object(installer, "_read_root_host_json", side_effect=read_config),
                    patch.object(installer, "_systemctl", side_effect=systemctl),
                ):
                    with self.assertRaisesRegex(installer.InstallerError, f"synthetic {failing} failure"):
                        installer._run_enable_root_plugins(args)

                self.assertEqual(config.read_bytes(), original_config)
                self.assertEqual(config.stat().st_mode & 0o777, 0o640)
                self.assertEqual(state_file.read_bytes(), original_state)
                self.assertEqual(service.read_bytes(), original_service)
                self.assertEqual(service.stat().st_mode & 0o777, 0o600)
                self.assertFalse(socket.exists())
                self.assertFalse(new_runtime.exists())
                # The socket did not exist before, so a socket this command enabled is disabled again.
                self.assertIn(("disable", "--now", socket.name), calls)

    def test_root_host_check_needs_a_running_host(self):
        user = pwd.getpwuid(os.geteuid())
        paths = {"unit": Path("root.socket"), "scope": "system"}
        for case, active, error in (
            ("replies", False, None),
            ("closes", True, None),
            ("closes", False, "did not start"),
            ("silent", True, "does not answer"),
            ("missing", True, "does not answer"),
            ("refused", True, "does not answer"),
        ):
            with self.subTest(case=case, active=active), tempfile.TemporaryDirectory() as temporary:
                run = Path(temporary)
                (run / str(user.pw_uid)).mkdir()
                finished = threading.Event()

                def serve(listener):
                    connection, _ = listener.accept()
                    with connection:
                        if case == "replies":
                            connection.recv(100)
                            connection.sendall(b'{"ok":false}\n')
                        elif case == "silent":
                            finished.wait(5)

                with socket.socket(socket.AF_UNIX) as listener:
                    thread = threading.Thread(target=serve, args=(listener,))
                    if case != "missing":
                        listener.bind(str(run / str(user.pw_uid) / "root-host.sock"))
                    if case not in ("missing", "refused"):
                        listener.listen()
                        listener.settimeout(5)
                        thread.start()
                    result = subprocess.CompletedProcess([], 0 if active else 3, "", "")
                    with (
                        patch.object(installer, "ROOT_HOST_RUN", run),
                        patch.object(installer, "_systemctl", return_value=result),
                    ):
                        try:
                            if error:
                                with self.assertRaisesRegex(installer.InstallerError, error):
                                    installer._check_root_host_answers(user, paths, timeout=0.5)
                            else:
                                installer._check_root_host_answers(user, paths, timeout=5)
                        finally:
                            finished.set()
                            if thread.ident:
                                thread.join()

    def test_root_host_unit_starts_a_system_program_for_selinux(self):
        user = pwd.getpwuid(os.geteuid())
        units = installer._root_host_units(user, "deck", Path("/home/x/runtimes/new"), Path("/home/x/config.json"))
        command = next(line for line in units[f"{installer._root_host_unit_name(user)}.service"].splitlines()
                       if line.startswith("ExecStart="))
        self.assertTrue(command.startswith("ExecStart=/usr/bin/"), command)
        self.assertIn("/home/x/runtimes/new/DeckyPluginWorker --root-host", command)

    def test_root_host_that_does_not_start_puts_the_old_one_back(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            state = root / "root-host" / str(user.pw_uid)
            (state / "runtimes" / "old").mkdir(parents=True)
            units = root / "systemd"
            units.mkdir()
            name = installer._root_host_unit_name(user)
            for suffix in ("socket", "service"):
                (units / f"{name}.{suffix}").write_text("old unit\n", encoding="utf-8")
            calls = []

            def systemctl(paths, *arguments, **options):
                calls.append((arguments, (units / f"{name}.service").read_text(encoding="utf-8") == "old unit\n"))
                return subprocess.CompletedProcess(arguments, 0, "", "")

            args = argparse.Namespace(user=user.pw_name, homebrew=str(root), bundle="/bundle", adopt=None)
            with (
                patch.object(installer, "_require_root"),
                patch.object(installer, "_homebrew_path", return_value=root),
                patch.object(installer, "ROOT_HOST_STATE", root / "root-host"),
                patch.object(installer, "ROOT_HOST_UNIT_DIRECTORY", units),
                patch.object(installer, "_install_root_runtime", return_value=(state / "runtimes" / "new", {})),
                patch.object(installer, "_read_root_host_json", return_value=None),
                patch.object(installer, "_systemctl", side_effect=systemctl),
                patch.object(installer, "_check_root_host_answers", side_effect=installer.InstallerError("did not start")),
            ):
                with self.assertRaisesRegex(installer.InstallerError, "did not start"):
                    installer._run_enable_root_plugins(args)
            self.assertTrue((state / "runtimes" / "old").is_dir())
            # The old socket starts again only after the old units are back.
            self.assertEqual(calls[-1], (("restart", f"{name}.socket"), True))

    def test_failed_root_enable_gives_back_only_plugins_the_user_owned(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            homebrew = root / "homebrew"
            approved, new = homebrew / "plugins" / "Approved", homebrew / "plugins" / "New"
            for plugin in (approved, new):
                plugin.mkdir(parents=True)
            given_back = []

            def open_plugin(base, directory, account):
                given_back.append(directory)
                return os.open(base / "plugins" / directory, os.O_RDONLY | os.O_DIRECTORY)

            args = argparse.Namespace(user=user.pw_name, homebrew=str(homebrew), bundle="/bundle",
                                      adopt=["Approved", "New"])
            with (
                self.simulated_owner([approved]),
                patch.object(installer, "_require_root"),
                patch.object(installer, "ROOT_HOST_STATE", root / "root-host"),
                patch.object(installer, "_install_root_runtime", return_value=(root / "runtime", {})),
                patch.object(installer, "_adopt_root_plugin", return_value={}),
                patch.object(installer, "_snapshot_files", side_effect=OSError("synthetic failure")),
                patch.object(installer, "_open_plugin_directory", side_effect=open_plugin),
                patch.object(installer, "_change_tree_owner"),
            ):
                with self.assertRaisesRegex(OSError, "synthetic failure"):
                    installer._run_enable_root_plugins(args)
            self.assertEqual(given_back, ["New"])

    def test_root_host_changes_wait_for_each_other(self):
        user = pwd.getpwuid(os.geteuid())
        args = argparse.Namespace(user=user.pw_name)
        entered = threading.Event()

        def second():
            with installer._root_host_lock(args):
                entered.set()

        with tempfile.TemporaryDirectory() as temporary, redirect_stderr(io.StringIO()):
            with (
                patch.object(installer, "_require_root"),
                patch.object(installer, "ROOT_HOST_LOCK_DIRECTORY", Path(temporary)),
            ):
                thread = threading.Thread(target=second)
                with installer._root_host_lock(args):
                    thread.start()
                    self.assertFalse(entered.wait(0.2))
                self.assertTrue(entered.wait(5))
                thread.join()

    def test_handed_over_update_keeps_the_lock_when_its_parent_is_killed(self):
        user = pwd.getpwuid(os.geteuid())
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "state" / str(user.pw_uid) / "runtimes").mkdir(parents=True)
            with zipfile.ZipFile(root / "bundle.zip", "w") as archive:
                info = zipfile.ZipInfo("install.py")
                info.external_attr = 0o100644 << 16
                archive.writestr(info, (
                    "import pathlib, time\n"
                    f"root = pathlib.Path({str(root)!r})\n"
                    "(root / 'started').touch()\n"
                    "deadline = time.monotonic() + 20\n"
                    "while not (root / 'finish').exists() and time.monotonic() < deadline: time.sleep(0.02)\n"
                ))
            parent_code = (
                "import hashlib, sys\n"
                "from pathlib import Path\n"
                f"sys.path.insert(0, {str(INSTALLER_PATH.parent)!r})\n"
                "import install\n"
                f"root = Path({str(root)!r})\n"
                "data = (root / 'bundle.zip').read_bytes()\n"
                "sidecar = f'{hashlib.sha256(data).hexdigest()}  {install.ROOT_HOST_BUNDLE_ASSET}\\n'.encode()\n"
                "install._require_system_python = install._require_root = lambda: None\n"
                "install._root_directory = lambda path, mode: None\n"
                "install._read_root_host_json = lambda path: {'release_version': 'v4.0.0-rust.6'}\n"
                "install._download_release_file = lambda url, limit: sidecar if url.endswith('.sha256') else data\n"
                "install.ROOT_HOST_STATE = root / 'state'\n"
                "install.ROOT_HOST_LOCK_DIRECTORY = root\n"
                f"sys.argv = ['install.py', 'update-root-host', '--homebrew', str(root), '--user', {user.pw_name!r},"
                " '--tag', 'v9.0.0-rust.1']\n"
                "raise SystemExit(install.main())\n"
            )

            def wait_for(condition):
                deadline = time.monotonic() + 10
                while not condition():
                    self.assertLess(time.monotonic(), deadline, "timed out")
                    time.sleep(0.02)

            parent = subprocess.Popen([sys.executable, "-B", "-c", parent_code])
            try:
                wait_for((root / "started").exists)
                parent.kill()
                parent.wait()
                with open(root / f"decky-root-plugins-{user.pw_uid}.lock", "rb") as lock:
                    def acquire():
                        try:
                            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        except BlockingIOError:
                            return False
                        return True

                    self.assertFalse(acquire(), "the lock was lost while the new installer still ran")
                    (root / "finish").touch()
                    wait_for(acquire)
            finally:
                (root / "finish").touch()
                parent.kill()
                parent.wait()

    def test_root_runtime_uses_the_real_folder_when_home_is_a_link(self):
        real_resolve = Path.resolve

        def resolve(path, *args, **kwargs):
            return Path("/var/home") if path == Path("/home") else real_resolve(path, *args, **kwargs)

        spec = importlib.util.spec_from_file_location("installer_with_linked_home", INSTALLER_PATH)
        linked = importlib.util.module_from_spec(spec)
        with patch.object(Path, "resolve", resolve), patch.dict(sys.modules, {spec.name: linked}):
            spec.loader.exec_module(linked)
        self.assertEqual(linked.ROOT_HOST_STATE, Path("/var/home/.decky-loader-runtime/root-host"))

    def test_root_runtime_refuses_a_parent_folder_that_others_can_change(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary) / "base"
            home = base / "home"
            home.mkdir(parents=True)
            home.chmod(0o755)
            state_root = home / ".decky-loader-runtime" / "root-host"
            with (
                self.simulated_owner([home, *home.parents]),
                patch.object(installer, "ROOT_HOST_STATE", state_root),
            ):
                base.chmod(0o777)
                with self.assertRaisesRegex(installer.InstallerError, f"{base} must be a folder that only root"):
                    installer._install_root_runtime(Path("/bundle"), pwd.getpwuid(os.geteuid()), state_root / "1", [])
            self.assertEqual(list(home.iterdir()), [])

    def test_root_host_update_runs_the_new_releases_installer(self):
        user = pwd.getpwuid(os.geteuid())
        for exit_code in (0, 1):
            with self.subTest(exit_code=exit_code), tempfile.TemporaryDirectory() as temporary:
                state_root = Path(temporary) / "root-host"
                runtimes = state_root / str(user.pw_uid) / "runtimes"
                runtimes.mkdir(parents=True)
                buffer = io.BytesIO()
                with zipfile.ZipFile(buffer, "w") as archive:
                    info = zipfile.ZipInfo("install.py")
                    info.external_attr = 0o100644 << 16
                    archive.writestr(info, (
                        "import json, os, sys\n"
                        "bundle = sys.argv[sys.argv.index('--bundle') + 1]\n"
                        "print(json.dumps({'arguments': sys.argv[1:-2], 'bundle': os.path.isdir(bundle)}))\n"
                        f"sys.exit({exit_code})\n"
                    ))
                payload = buffer.getvalue()
                sidecar = f"{hashlib.sha256(payload).hexdigest()}  {installer.ROOT_HOST_BUNDLE_ASSET}\n".encode()
                args = argparse.Namespace(user=user.pw_name, homebrew="/homebrew", tag="v9.0.0-rust.1", bundle=None)
                with (
                    patch.object(installer, "_require_root"),
                    patch.object(installer, "_root_directory"),
                    patch.object(installer, "_homebrew_path", return_value=Path("/homebrew")),
                    patch.object(installer, "ROOT_HOST_STATE", state_root),
                    patch.object(installer, "_read_root_host_json", return_value={"release_version": "v4.0.0-rust.6"}),
                    patch.object(
                        installer, "_download_release_file",
                        side_effect=lambda url, limit: sidecar if url.endswith(".sha256") else payload,
                    ),
                ):
                    if exit_code:
                        with self.assertRaisesRegex(installer.InstallerError, "installer of v9.0.0-rust.1 could not"):
                            installer._run_update_root_host(args)
                    else:
                        self.assertEqual(installer._run_update_root_host(args), {
                            "arguments": ["update-root-host", "--homebrew", "/homebrew", "--user", user.pw_name,
                                          "--tag", "v9.0.0-rust.1"],
                            "bundle": True,
                        })
                self.assertEqual(list(runtimes.iterdir()), [])

    def test_handed_over_root_host_update_installs_or_restores(self):
        user = pwd.getpwuid(os.geteuid())
        for case, version, error in (
            ("success", "v9.0.0-rust.1", None),
            ("reload fails", "v9.0.0-rust.1", "synthetic reload failure"),
            ("wrong release", "v8.0.0-rust.1", "contains bundle v8.0.0-rust.1"),
        ):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                state = root / "root-host" / str(user.pw_uid)
                old_runtime, new_runtime = state / "runtimes" / "old", state / "runtimes" / "new"
                old_runtime.mkdir(parents=True)
                units = root / "systemd"
                units.mkdir()
                config = state / "config.json"
                original = json.dumps({"runtime": "old", "release_version": "v4.0.0-rust.6"})
                config.write_text(original, encoding="utf-8")
                unit_files = [units / f"{installer._root_host_unit_name(user)}.{kind}" for kind in ("socket", "service")]
                for unit in unit_files:
                    unit.write_text("previous unit\n", encoding="utf-8")
                calls = []

                def install_runtime(bundle, account, state_directory, created):
                    self.assertEqual(bundle, root / "bundle")
                    new_runtime.mkdir()
                    created.append(new_runtime)
                    return new_runtime, {"release_version": version}

                def systemctl(paths, *arguments, check=True, **kwargs):
                    calls.append(arguments[0])
                    if check and case == "reload fails":
                        raise installer.InstallerError("synthetic reload failure")
                    return subprocess.CompletedProcess(arguments, 0, "", "")

                command = ["install.py", "update-root-host", "--homebrew", str(root), "--user", user.pw_name,
                           "--tag", "v9.0.0-rust.1", "--bundle", str(root / "bundle")]
                output, errors = io.StringIO(), io.StringIO()
                with (
                    patch.object(sys, "argv", command),
                    patch.object(installer, "_require_system_python"),
                    patch.object(installer, "_require_root"),
                    patch.object(installer, "ROOT_HOST_STATE", root / "root-host"),
                    patch.object(installer, "ROOT_HOST_UNIT_DIRECTORY", units),
                    patch.object(installer, "_read_root_host_json",
                                 side_effect=lambda path: json.loads(path.read_text(encoding="utf-8"))),
                    patch.object(installer, "_download_release_file", side_effect=AssertionError("downloaded again")),
                    patch.object(installer, "_install_root_runtime", side_effect=install_runtime),
                    patch.object(installer, "_systemctl", side_effect=systemctl),
                    redirect_stdout(output), redirect_stderr(errors),
                ):
                    status = installer.main()

                self.assertTrue(old_runtime.is_dir())
                # An update must not stop or disable the host that runs now.
                self.assertLessEqual(set(calls), {"daemon-reload"})
                if error is None:
                    self.assertEqual(status, 0, errors.getvalue())
                    self.assertEqual(json.loads(output.getvalue())["root_host"], "updated")
                    self.assertEqual(json.loads(config.read_text(encoding="utf-8"))["runtime"], "new")
                    self.assertIn(str(new_runtime), unit_files[1].read_text(encoding="utf-8"))
                else:
                    self.assertEqual(status, 1)
                    self.assertIn(error, errors.getvalue())
                    self.assertEqual(config.read_text(encoding="utf-8"), original)
                    for unit in unit_files:
                        self.assertEqual(unit.read_text(encoding="utf-8"), "previous unit\n")
                    self.assertFalse(new_runtime.exists())

    def test_restored_file_gets_snapshot_contents_and_metadata(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            target = base / "plugin_loader.service"
            snapshot = base / "snapshot" / target.name
            target.write_bytes(b"before")
            target.chmod(0o640)
            try:
                os.setxattr(target, "user.decky", b"kept")
            except OSError as error:
                self.skipTest(f"user xattrs unavailable: {error}")
            os.utime(target, ns=(1_000_000_000, 2_000_000_000))
            state = installer._snapshot_file(target, snapshot)
            target.write_bytes(b"after")
            target.chmod(0o600)
            os.removexattr(target, "user.decky")
            installer._restore_file(target, snapshot, state)
            self.assertEqual(target.read_bytes(), b"before")
            self.assertEqual(target.stat().st_mode & 0o777, 0o640)
            self.assertEqual(target.stat().st_mtime_ns, 2_000_000_000)
            self.assertEqual(os.getxattr(target, "user.decky"), b"kept")

    def test_copy_tree_at_retries_short_writes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_path = root / "source"
            destination_path = root / "destination"
            source_path.mkdir()
            destination_path.mkdir()
            payload = b"the complete plugin file contents"
            (source_path / "plugin.py").write_bytes(payload)
            source_fd = os.open(source_path, os.O_RDONLY | os.O_DIRECTORY)
            destination_fd = os.open(destination_path, os.O_RDONLY | os.O_DIRECTORY)
            real_write = os.write

            def short_write(descriptor, data):
                return real_write(descriptor, data[:3])

            try:
                with patch.object(installer.os, "write", side_effect=short_write):
                    installer._copy_tree_at(source_fd, destination_fd)
            finally:
                os.close(source_fd)
                os.close(destination_fd)
            self.assertEqual((destination_path / "plugin.py").read_bytes(), payload)


if __name__ == "__main__":
    unittest.main()
