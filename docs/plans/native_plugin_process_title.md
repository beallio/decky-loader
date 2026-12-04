# Implementation Plan: Native Plugin Process Titles

## Problem Definition

Python Decky plugins set their Linux process title to `<Plugin Name> (<entry file>)` via `setproctitle(f"{self.name} ({self.file})")`, producing readable entries in `htop` and `ps` (such as `PlayTime (/home/deck/homebrew/plugins/SDH-PlayTime/main.py)`) and allowing `install.py status` to attribute CPU and memory per plugin via `_PLUGIN_TITLE`.

Native/Rust plugin backends currently receive only the executable path as `argv[0]` (`/home/deck/homebrew/plugins/<dir>/<backend>` on the Rust loader, or `<runtime_dir>/.decky-native-backend` on the upstream Python compatibility shim). As a result:

1. In `htop`, native plugins show as raw paths (or collapse to just `backend` when program paths are hidden) rather than matching Python plugins.
2. In `install.py status`, native plugins spawned directly by the Rust backend do not match `_PLUGIN_TITLE` and are misattributed as `backend child` instead of `plugin worker`.

## Architecture Overview

- **Rust loader (`backend-rust/src/workers.rs`):**
  - Add `native_backend_process_title(name: &str, executable_path: &Path) -> OsString`, building `<name> (<executable_path>)` directly as an `OsString` (no lossy UTF-8 conversion).
  - Pass that title to `CommandExt::arg0(...)` in `spawn_native_backend`, while continuing to execute `/proc/self/fd/<fd>` for the verified ELF descriptor.
  - Because `decky-plugin` already sets `/proc/<pid>/comm` via `PR_SET_NAME`, both `comm` and `cmdline` match Python plugins without unsafe in-process `argv`/`environ` mutation.
- **Upstream Python compatibility shim (`backend-rust/decky-plugin/shim/main.py`):**
  - Read plugin metadata (`name` and relative `backend`) once when staging the native binary so `_stage()` returns `(staged_copy_path, packaged_backend_path, plugin_name)`.
  - Prefer `getattr(decky, "DECKY_PLUGIN_NAME", "")` and fall back to `plugin.json["name"]` (or the basename if empty) so the shim works identically in upstream Decky and minimal test harnesses.
  - Launch the staged executable with `subprocess.Popen([title], executable=staged, ...)` where `title` is `f"{plugin_name} ({packaged_path})"` (or `packaged_path` if `plugin_name` is empty). This preserves staging (avoiding `ETXTBSY` on updates) while setting `/proc/<pid>/cmdline` for ELF binaries.
- **Resource attribution (`backend-rust/install.py`):**
  - No production code change required; `_PLUGIN_TITLE = re.compile(r'(.+) \(([^()]*)\)')` already matches direct children of `backend` when their `cmdline` has `<Plugin Name> (<path>)`.

## Core Data Structures

- No new persistent or IPC data structures.
- Helper signature in `backend-rust/src/workers.rs`:
  - `fn native_backend_process_title(name: &str, executable_path: &Path) -> OsString`
- Helper return tuple in `backend-rust/decky-plugin/shim/main.py`:
  - `_backend_spec() -> tuple[str, str]` returning `(packaged_backend_path, plugin_name)`
  - `_process_title(name: str, source: str) -> str`

## Public Interfaces

- Process `/proc/<pid>/cmdline` for native backends spawned by the Rust loader and upstream shim becomes `<Plugin Name> (<packaged backend path>)\0`.
- No changes to `plugin.json`, `decky-plugin` crate public API, WebSocket RPCs, or environment variables (`DECKY_PLUGIN_DIR`, `std::env::current_exe()` via `/proc/self/exe` remain unchanged).

## Dependency Requirements

- Zero new Rust or Python dependencies.

## Testing Strategy

1. **Red (failing tests before implementation):**
   - `backend-rust/src/workers.rs` (`native_backend_tests`):
     - Unit test `native_backend_process_title` for plain names, names with spaces and parentheses, and raw `OsString` path preservation.
     - Integration test spawning an actual ELF native backend (`native_example` or an ELF child via `spawn_native_backend`) and reading `/proc/<pid>/cmdline` to verify it equals `b"<Plugin Name> (<plugin_dir>/bin/backend)\0"`.
   - `tests/runtime/test_native_shim.py`:
     - Verify `_start` launches the staged copy via `executable=staged` with `argv[0] == f"Dual ({packaged})"` (both with `decky.DECKY_PLUGIN_NAME` set and when falling back to `plugin.json["name"]`).
     - Keep verifying the live process executes the staged copy rather than `packaged`.
   - `tests/runtime/test_plugin_resources.py`:
     - Verify a native plugin running directly under `backend` alongside a fork-mode shared launcher is attributed as `("plugin worker", "PlayTime", "title")`, and its child process as `("plugin child", "PlayTime", "title")`.
2. **Green & Validate:**
   - Implement the minimal Rust and shim changes until all tests pass.
   - Run `cargo fmt --check`, `cargo clippy --locked --workspace --exclude decky-native-json --all-targets`, `cargo test --locked --workspace --exclude decky-native-json`, `python3 -m unittest tests/runtime/test_plugin_resources.py tests/runtime/test_native_shim.py`, and `ruff check` on modified Python files.
