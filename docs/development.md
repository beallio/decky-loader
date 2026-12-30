# Development

This guide covers the source layout, local checks, complete runtime builds, and isolated validation. For installation and everyday use, see the [README](../README.md). Plugin authors can start with the [plugin template](https://github.com/SteamDeckHomebrew/decky-plugin-template).

## Repository layout

| Path | Purpose |
| --- | --- |
| `backend-rust/src/` | Rust backend and plugin supervisor. |
| `backend-rust/native-json/` | Native JSON encoder crate. |
| `backend-rust/decky-plugin/` | SDK for native (Rust) plugin backends, licensed 0BSD. |
| `backend-rust/install.py`, `process_observer.py` | Production installer and process-ownership checks shipped in runtime bundles. |
| `backend-rust/build-config.json`, Cargo files, and `deny.toml` | Pinned build inputs and dependency policy. |
| `backend/` | Python backend, plugin support code, and frozen-worker packaging. |
| `frontend/` | TypeScript interface sources and frontend build configuration. |
| `tests/runtime/` | Installer, process observer, release-integrity, and Python-worker regression tests. |
| `tests/native-json/` | Differential encoder tests that require the compiled extension. |
| `tests/fixtures/runtime/` | Reusable Python and JavaScript plugin fixtures. These are test inputs, not installed plugins. |
| `scripts/runtime/` | Runtime build, bundle assembly, release validation, and dependency-audit tools. |
| `scripts/runtime/validation/` | Maintained compatibility and privileged lifecycle validation tools. |
| `scripts/` | End-user installation and diagnostic scripts. |
| `docs/` | Contributor documentation and README images. |

Keep runtime code, regression tests, and validation drivers in these separate locations. Do not add one-off experiment controllers or captured benchmark output to a source directory. Preserve useful behavior checks as maintained tests; keep disposable campaigns and their evidence outside the checkout.

## Temporary files and generated output

Use `TMPDIR` for disposable builds, downloads, compiler output, profiles, and validation results. If it is unset, use `/var/tmp/omp-1000`; create that directory with mode `0700` if needed. Choose a new output directory for each complete build.

Keep the temporary base path short for worker and socket tests. Linux Unix-domain socket paths include the generated directory names and have a small length limit; a deeply nested `TMPDIR` can exceed it.

The frontend build writes application assets to `backend/decky_loader/static/` and a bundle-size report to `frontend/stats.html`. These files are generated and ignored by Git. Python bytecode caches, Cargo targets, virtual environments, and `node_modules/` are also ignored. Do not commit them. Keep an existing dependency installation or generated application assets when they are needed for a local development launch.

## Tools and editor support

Use the exact Rust, Node.js, pnpm, uv, CPython, and PyInstaller versions in [build-config.json](../backend-rust/build-config.json) for a complete runtime build. The builder rejects a different Rust, Node.js, pnpm, or uv version. It uses the committed Cargo, uv (`backend/uv.lock`), and pnpm lockfiles.

The Python project files `backend/pyproject.toml` and `backend/uv.lock` belong to the fork; upstream uses Poetry. The runtime packages must still have the same versions as upstream's `backend/poetry.lock` at the pinned SDK tag, so plugins see the same libraries as on official Decky. `scripts/runtime/python_parity.py` checks this before every build for the shipped target (the pinned CPython on Linux x86-64): it evaluates the environment markers in both locks and fails on marker syntax it does not know. List a deliberate difference with its reason under `python_divergence` in `build-config.json`.

For Rust work in OMP, install `rust-analyzer` and the standard-library source for the pinned Rust toolchain, then configure the local editor to use `backend-rust`. Agent configuration and state, including `.omp/`, `.codex/`, and `.agents/`, are local files rather than project source. Add these directories to `.git/info/exclude` in each checkout; Git exclude rules are not shared between clones. Run Cargo checks explicitly before submitting changes.

## Local checks

Run the runtime Python regressions from the repository root:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests/runtime -p 'test_*.py'
```

Check the SDK backend types with [ty](https://docs.astral.sh/ty/), pinned in `backend/uv.lock`:

```sh
cd backend && UV_NO_CONFIG=1 uv sync --locked --group typecheck && uv run --no-sync ty check --error-on-warning
```

Check the Python packages against upstream with `python3 scripts/runtime/python_parity.py`.

Lint the fork's own Python with [ruff](https://docs.astral.sh/ruff/), pinned in `backend/uv.lock`, from the repository root. `ruff.toml` lists the files; unchanged and overlaid upstream files are not linted:

```sh
UV_NO_CONFIG=1 uv sync --project backend --locked --only-group lint && uv run --project backend --no-sync ruff check .
```

Run every `uv sync` and `uv lock` for this project with `UV_NO_CONFIG=1`. A personal or system `uv.toml` (for example `exclude-newer`) otherwise changes the lock options, and `--locked` fails in CI. The build and CI set it themselves.

The native JSON tests are separate because they require a compiled extension for the selected Python ABI. The complete runtime builder compiles that extension and runs `tests/native-json/` with the pinned CPython before it packages the worker.

Rust workspace tests also need a Python installation with its shared library and development files. If automatic detection selects an interpreter without `libpython`, set `PYO3_PYTHON` to a suitable installation before running Cargo.

Keep Cargo output outside the checkout, then run the Rust checks with the pinned toolchain selected:

```sh
export CARGO_TARGET_DIR="${TMPDIR:-/var/tmp/omp-1000}/decky-cargo-target"
cargo fmt --manifest-path backend-rust/Cargo.toml --all --check
cargo clippy --manifest-path backend-rust/Cargo.toml --locked --workspace --all-targets -- -D warnings
cargo test --manifest-path backend-rust/Cargo.toml --locked --workspace
```

The dependency audit also requires the pinned `cargo-audit`, `cargo-deny`, and `cargo-machete` versions listed in [the audit workflow](../.github/workflows/runtime-dependencies.yml):

```sh
scripts/runtime/audit.sh
```

Do not weaken the source, dependency-use, security, or license checks to make a build pass.

## Frontend development

Install the locked frontend dependencies and build the interface before testing UI changes:

```sh
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend run build
```

The output is consumed by both Python packaging and the complete Rust bundle build. The complete runtime builder performs this work in its temporary source snapshot; it does not replace the checkout's generated assets.

Failed plugin installs and uninstalls close their confirmation window and show an error notification. Once an install starts, **Close** (or B) dismisses only the window; it does not cancel the install. To try a failed install again, start a new install request. Cancelling the ZIP picker is a normal exit. A failed update check releases its busy state.

WebSocket error replies have two shapes: missing-route errors use `error.error`, and failures inside a route use `error.message`. The frontend reads both so that error notifications retain the backend's explanation.

The General settings page has a **Right-stick navigation** toggle. The `rightStickNavigation` setting defaults to `false`. When enabled, the frontend service coordinates navigation with the backend. The backend reads controller input from `/dev/input/event*` and, when needed, Steam Deck-format controllers from `/dev/hidraw*`: the built-in Steam Deck controller, and the Steam Deck controller that InputPlumber emulates on other SteamOS handhelds such as the Legion Go S. It sends `loader/right_stick_direction` events and provides the `utilities/right_stick/get_session_mode` and `utilities/right_stick/set_focus` routes.

The service needs read access to the device files as the account running Decky. This fork ships no udev rule to grant that access. If a device cannot be read, or no supported controller is found, the backend skips it; the service continues without input from that device. It scans again when input devices change.

### Plugin file picker cancellation

`openFilePicker` (also exposed as `openFilePickerV2`) takes an optional `AbortSignal` after `max`. If the signal is already aborted, the call rejects with an `AbortError` and opens nothing. Aborting while the picker is open closes only that picker and rejects with an `AbortError`. Selecting a file still resolves with `{ path, realpath }`, and Cancel still rejects with `User canceled`; either outcome removes the abort listener.

```ts
const controller = new AbortController();
const file = await api.openFilePicker(..., undefined, controller.signal);
```

### Testing page

The Testing page calls `updater/get_testing_versions`, which returns each pull request's `id`, `name`, `link`, `head_sha`, `created_at`, `updated_at`, and `author` (an empty string if GitHub has no user). Installing calls `updater/download_testing_version` with the pull request number and head SHA. The backend verifies the testing bundle, stamps a development bundle `PR-<number>`, then sets the update channel to Testing before handing off the install. If the handoff fails, it restores the previous channel.

The backend sends `updater/update_download_percentage` during the download and `updater/finish_download` when it finishes. The install modal stays open, disables dismissal while the install runs, and shows errors inside the modal. The WebSocket router does not reject pending calls when the connection drops; it resends them after reconnect.

Replacing an installed plugin preserves its position in `pluginOrder`, for both normal and root plugins. Fresh installs append once, and a name that is already listed is never appended again. On startup the stored order is deduplicated in first-occurrence order, so a list that already contains a plugin more than once heals. Uninstall removes the entry. Installation still clears that plugin's frozen, hidden, and disabled flags, as before.

When a store row is removed, focus moves to that list's **Add store** button before the row disappears. This keeps controller navigation on the store controls.

If the merged store list cannot load, or a store answers HTTP 426 because it refuses this Decky version, the store page shows a message above the list. There is no separate retry button, because a button that disappears loses controller focus; **Refresh** tries again.

### Catalog downloads

Store catalog, version-map, and GitHub repository metadata requests use the authenticated `/fetch` proxy with `catalog=true`. The backend requests gzip, decodes it, and limits each response to 5 MB (5,000,000 decoded bytes). The 20-second backend deadline includes redirects, response headers, and the complete body. A timeout returns HTTP 504; an oversized body, invalid gzip, or unsupported content encoding returns HTTP 502.

Catalog responses are buffered within that limit before they reach the frontend. HTTP status and cache headers are preserved. The frontend's existing store-level deadline and saved-list fallback still apply. Other plugin proxy requests, including audio and video streams, do not use these catalog limits.

## Build a complete Rust runtime

Install the GitHub CLI and the pinned tools first. The builder downloads a checksum-verified CPython archive and installs Python dependencies in temporary environments. It does not activate a service or change an installed copy of Decky Loader.

```sh
python3 scripts/runtime/build.py \
  --release-version dev \
  --output "${TMPDIR:-/var/tmp/omp-1000}/decky-runtime"
```

For repeated `dev` builds, add `--cargo-target-dir DIR` to reuse Rust compiler output between runs; CI does this with a cache. The builder refuses this option for a release version, so release builds always compile from a clean directory.

The output directory must not already exist. A successful build produces:

- `bundle/`, containing the complete runtime;
- `decky-loader-runtime-linux-x86_64.zip`, the installable inner ZIP;
- `SHA256SUMS`;
- `build-result.json`.

The manifest records source hashes, tool and package versions, and the Rust release identity. These records support repeatable builds; they do not promise byte-for-byte identical binaries on different hosts. Developer tools and tests are build inputs, not installed runtime payloads.

The Python plugin support code and frontend are based on upstream `v4.0.0` (see `sdk` in [build-config.json](../backend-rust/build-config.json)). Bundle assembly verifies the pinned upstream baseline, records the worker startup changes, and checks packaged helper code against its source. The Rust release identity is separate; `dev` builds do not offer updates. CI fetches the upstream SDK tag and verifies its pinned commit and source hashes, so a fork does not need its own copy of that tag. On the device, the installer checks only what protects the device: file checksums, safe paths and permissions, the release identity, and that the new runtime starts. It does not check build facts such as the upstream base, the Python version or the worker packaging; CI checks those before release.

An update in Decky starts the installed `install.py` with `queue-install-bundle`. That installer checks the new bundle's `install.py` against the bundle checksum and hands the command over to it, so each release checks and sets up itself, including the service command line. Releases up to `v3.3.0-rust.1-rc.14` do not hand over; they install with their own code. Keep the `queue-install-bundle` and `release-queued` options and their JSON replies compatible, because older loaders still call them. The `Runtime Release` workflow checks each new bundle with the newest published release's installer before it publishes.

### Worker compatibility boundaries

Python plugins still run in separate processes. A shared Python parent loads common support code and forks a child for each active plugin. This shares memory without putting every plugin in one interpreter. The compiled JSON encoder handles loader-managed replies and events; plugins keep their normal Python JSON library.

Plugin startup binds selected plugin information and loader-managed imports to the approved directory. That binding stays available until process exit, including shutdown callbacks and failed startup. It does not cover every file or helper program that a plugin opens.

### User service

The installed backend is a `systemd --user` unit for the selected account: `DECK_USER`, or by default the current account (`deck` with `--remote`). It has no `User=` line and is wanted by `default.target`. `KillMode=mixed` stops the main process first, then any remaining helpers in the unit. The installer keeps its state in `homebrew/services/.decky-user-installer/` and its offline recovery kit in `homebrew/services/.decky-user-deploy/`. It records the user unit directory that the user manager reports and reuses it for later status, update, and rollback commands.

Unit generation replaces old `SERVER_HOST` and `SERVER_PORT` assignments instead of copying them on every install. Other environment values, explicit resets, and `EnvironmentFile` directives are preserved. The `ExecStart` environment prefix still makes the selected listener take precedence over environment files and drop-ins.

After each install and rollback, the installer keeps the newest 3 rollback steps (`ROLLBACK_DEPTH` in `backend-rust/install.py`) and deletes older history records and every runtime that neither the current unit nor a kept record starts. If the current unit names no runtime, it deletes no runtime. `install-to-deck.sh` keeps the 3 newest homebrew archives of the service in the backup folder.

Plugins with the `root` flag run only after root plugin support is enabled; see [Root plugin host](root-plugin-host.md). Normal install, update, status, and rollback never use sudo. Only the explicit `enable-root-plugins`, `disable-root-plugins`, `migrate-legacy-system` and `restore-legacy-system` commands run as root. The legacy commands keep a protected copy of the old system unit, drop-ins, binary, and restore helper in `/var/lib/decky-loader-runtime/legacy-migrations/<uid>/<unit>/`.

### Native JSON for plugins

`decky.native.dumps(value, *, ensure_ascii=True)` calls the compiled `_decky_native_json` encoder. The module loads the extension only when the function is called, so the SDK still imports in a development environment without it. A missing or incompatible extension raises `ImportError`; there is no Python fallback. This is a fork extension to the pinned upstream SDK.

### Native plugin backends

A plugin can ship its own executable instead of `main.py`. Name it in `plugin.json`:

```json
{ "name": "Example", "author": "Me", "flags": [], "backend": "bin/backend" }
```

The path must be relative and stay inside the plugin. The loader opens every part of it without following symbolic links and starts the file only if it is an ELF executable. Build for `x86_64-unknown-linux-musl` (or another fully static target) so that SteamOS library updates cannot break the plugin. The installer gives plugin files mode 0755, so the file stays executable.

The loader does for the executable what the Python worker does before it imports `main.py`: it creates the `settings`, `data` and `logs` folders, sets the same `DECKY_*`, `HOME` and `USER` variables, runs it as the host user in its own process group, and stops it with SIGTERM and then SIGKILL after five seconds. The program listens on the Unix socket named by `DECKY_PLUGIN_SOCKET` and speaks the worker protocol: newline-delimited JSON calls (`type` 0), replies (`type` 1) and events (`type` 2), plus `{"uninstall":true}` before an uninstall stop.

The `decky-plugin` crate implements all of this, including a log file in `DECKY_PLUGIN_LOG_DIR` that is named and pruned like the Python `decky.logger` file. Its `init_logging` reads the level from `DECKY_PLUGIN_LOG_LEVEL` and defaults to `INFO`; the loader's `LOG_LEVEL` only affects the loader's own logging. It is licensed 0BSD, so a plugin that links it can use any license. `backend-rust/decky-plugin/examples/native_example.rs` is a complete backend. Frontend code does not change: `callable(name)` and `addEventListener(event, …)` work as they do with Python.

The `debug` flag in `plugin.json` has two effects for a plugin this loader starts: a refresh of the plugin list reloads it instead of leaving the running backend in place, and its native backend gets `DECKY_PLUGIN_LOG_LEVEL=DEBUG`. It is the only switch that turns on debug logging: plugins without the flag get `DECKY_PLUGIN_LOG_LEVEL=INFO`, like Python plugins, whose logger stays at `INFO` whatever the loader's `LOG_LEVEL` is.

Limits:

- Native backends cannot use the `root` flag yet. The loader refuses such plugins.
- Only `loader/call_plugin_method` calls reach a native backend; the legacy `loader/call_legacy_plugin_method` route is rejected before method lookup. Upstream refuses it too for `api_version` 1.
- Without the shim, the upstream loader treats a native plugin as frontend-only, so its backend calls fail there.
- The loader still needs the packaged Python worker at startup, even when every plugin is native, but it does not start the shared Python launcher for native plugins.

#### Plugins for both loaders

The upstream Python loader ignores `backend` and imports `main.py`. To ship one plugin for both loaders, copy [`backend-rust/decky-plugin/shim/main.py`](../backend-rust/decky-plugin/shim/main.py) next to `plugin.json` and set `"api_version": 1`. This loader starts the backend itself and ignores `main.py`. On upstream, the shim starts the same backend with its own socket, forwards frontend calls and events, and stops it with SIGTERM within upstream's five-second stop limit, then SIGKILL. If the backend exits unexpectedly, the relay keeps the worker's loader socket open and rejects calls, rather than exposing backend EOF to the upstream loader. If the worker dies, the kernel sends SIGKILL to the backend. For an uninstall, the shim then runs the backend again with `DECKY_PLUGIN_HOOK=uninstall`, and the crate runs only the `on_uninstall` hook. That hook therefore runs in a new process and cannot use state from the stopped backend.

On upstream, the shim runs a copy of the backend, `.decky-native-backend` in `DECKY_PLUGIN_RUNTIME_DIR`, and removes it after an uninstall. Upstream installs a local ZIP whose file name differs from the plugin name by extracting it over the live plugin folder ([upstream #993](https://github.com/SteamDeckHomebrew/decky-loader/issues/993)). Linux refuses to overwrite a running executable (`ETXTBSY`), so running the packaged file would leave such an update half applied. The shim reuses the staged copy only when the SHA-256 of its actual contents matches the packaged backend; otherwise it atomically replaces the copy. An unreadable staged copy is replaced; an error reading the packaged backend still stops startup.

The shim also patches upstream's worker socket reader so that it waits at EOF instead of spinning. Upstream's listener never yields once the loader closes the socket, so a stop that loses that race ends in SIGKILL after five seconds, and `_unload` and `_uninstall` never run ([upstream #975](https://github.com/SteamDeckHomebrew/decky-loader/issues/975), fixed by the open [#972](https://github.com/SteamDeckHomebrew/decky-loader/pull/972)). If upstream renames the reader, the patch does nothing.

On upstream, the backend does not get `DECKY_AUTH_TOKEN`, `SERVER_HOST` or `SERVER_PORT`, and the `root` flag stays unsupported.

The optional `tests/runtime/test_native_shim_upstream.py` test drives the official upstream `PluginWrapper` and `SandboxedPlugin` using the shim and the SDK example backend. Set `DECKY_UPSTREAM_ROOT` to a directory containing extracted `v3.2.10` and `v3.3.1` source trees, and set `DECKY_EXAMPLE_BACKEND` and `DECKY_EXAMPLE_UPDATED` to equal-size builds of `native_example.rs` that emit `example_event` and `updated_event`, respectively. With upstream's `setproctitle`, `aiohttp`, `certifi`, and `packaging` dependencies installed, run:

```sh
python3 -m unittest discover -s tests/runtime -p test_native_shim_upstream.py
```

The test exercises Linux fork and forkserver workers, the loader's normal socket connection retries, and recovery from a backend crash. Its PSS and latency samples are workstation measurements, not Steam Deck results.

## Validate an owned VM copy

The maintained entry points are:

```sh
python3 scripts/runtime/validation/verify.py --help
python3 scripts/runtime/validation/validate_user.py --help
```

Run these tools in a Python 3.11-or-newer environment with the backend's locked dependencies installed. The HTTP/WebSocket verifier imports `aiohttp`; a bare system Python installation may not provide it.

Stage the validation scripts with their documented support inputs and fixtures. Keep captured evidence and disposable controllers in `TMPDIR`, not in the repository. The tools have different isolation and service effects:

- `verify.py` is an HTTP/WebSocket client for the supplied `--base` URL. It creates no service or network isolation. It makes plugin calls and reloads a fixture plugin, so point it at an owned test instance rather than treating it as a read-only health check.
- `validate_user.py --verify-only` checks the staged bundle and packaged worker without starting a service.
- `validate_user.py` without `--verify-only` starts a uniquely named temporary user service on a separate port. It does not stop or change `plugin_loader.service`. Run it as the plugin account, not as root.

VM results do not establish compatibility with every third-party plugin or replace physical Steam Deck and Steam interface checks. Describe the exact candidate, workload, plugin counts, and measurement limits with each result. Do not infer reduced memory use from process count or from the implementation language.

## Release validation and publication

The `Runtime Builder` workflow runs checks and builds a complete Linux x86-64 artifact. It does not publish a release.

The `Runtime Release` workflow validates the selected source, version, complete file lists, and every payload checksum. Local validation uses `scripts/runtime/release.py`; run its `--help` for the required inputs. Build with the release tag as `--release-version` before validating it. A `dev` bundle is not a release.

The tag selects the channel, and the selected channel must agree with it:

| Tag | Channel | GitHub release |
| --- | --- | --- |
| `vX.Y.Z-rust.N` | stable | latest release |
| `vX.Y.Z-rust.N-rc.N` | preview | prerelease, not latest |

Publication is off by default and requires an explicit `--publish` selection from `refs/heads/main`. An existing tag must resolve to the artifact's exact source commit. Never publish to the official Python release feed.

The workflow's optional `release_notes` input holds Markdown that is appended below the generated line (`Preview Rust runtime release. SDK baseline …; source …`). Locally, write the same text to a file and pass `--notes-file PATH`. Empty or whitespace-only notes leave the generated line alone. The workflow passes the input to the script through an environment variable and a file, never as shell text, so the notes cannot inject commands:

```sh
gh workflow run runtime-release.yml --repo beallio/decky-loader --ref main \
  -f release_tag=v3.3.1-rust.1-rc.11 -f release_channel=preview -f publish=true \
  -f release_notes="$(cat notes.md)"
```

The [Deck installer](../scripts/install-to-deck.sh) downloads the latest stable fork release by default, the newest preview with `--channel preview`, or one exact tag with `--version`. It checks the ZIP against the release's `.sha256` file. Offline installs use `--bundle ZIP --sha256 HASH --version TAG`.

## Upstream sync

The `Upstream Sync` workflow runs every week and can be started by hand. It runs `scripts/runtime/upstream_check.py`, which compares the pinned SDK tag in [build-config.json](../backend-rust/build-config.json) with the newest upstream tag. Stable tags `vX.Y.Z` always count, and a stable release ranks above its prereleases. Prerelease tags `vX.Y.Z-preN` count only while the pin is itself a prerelease. When a newer tag exists, the workflow opens one issue, `Upstream vX.Y.Z is available`, with the `upstream-sync` label. It updates that issue on later runs. When the fork is up to date, it does nothing.

The report has four parts:

- Each fork overlay file gets a three-way merge: base is the pinned tag, ours is the fork `HEAD`, theirs is the new tag. The result is `clean`, `conflict`, `unchanged-upstream`, or `deleted-upstream`.
- Each removed file shows whether upstream changed it.
- Other changes in `backend/decky_loader` and `frontend` come into the fork as they are.
- Each runtime Python package whose version in the new tag's `poetry.lock` differs from `backend/uv.lock`.

To run the check yourself, use `python3 scripts/runtime/upstream_check.py`. It prints JSON. Give a Git remote or path as an argument to use another source.

Add `--tag TAG` to compare against one exact tag. The tag must be `vX.Y.Z` or `vX.Y.Z-preN`. Use this option to measure a prerelease while the pin is a stable release, or to test a candidate tag before you change the pin.

To move to a new upstream tag:

1. Fetch the tag: `git fetch --no-tags https://github.com/SteamDeckHomebrew/decky-loader.git refs/tags/vX.Y.Z:refs/tags/vX.Y.Z`.
2. Merge the upstream changes into `backend/decky_loader` and `frontend`. For each overlay file, merge by hand, or run `git merge-file` with the old tag as base. Keep the fork changes. For each removed file, check that the change does not matter, then keep it removed. Keep the fork's `backend/pyproject.toml` and `backend/uv.lock`, and do not bring back `backend/poetry.lock`.
3. In `build-config.json`, set `sdk.tag`, `sdk.commit` (`git rev-parse vX.Y.Z^{commit}`), `sdk.backend_tree` (`git rev-parse vX.Y.Z:backend/decky_loader`), and `sdk.frontend_tree` (`git rev-parse vX.Y.Z:frontend`). Update the base version named in this guide. Remove overlay entries that now equal upstream.
4. Set `version` in `backend/pyproject.toml` to the new tag without the `v`. For each package that the report lists, match upstream: change the dependency range in `pyproject.toml` if upstream changed it, then `UV_NO_CONFIG=1 uv lock --upgrade-package NAME==VERSION` in `backend`. `python3 scripts/runtime/python_parity.py` must pass.
5. Run the local checks and a complete build.
6. Release as `vX.Y.Z-rust.N` (use `-rc.N` for a preview). See [Release validation and publication](#release-validation-and-publication).

When a change adds or modifies an upstream SDK file, add that path to `SDK_OVERLAYS` in [`scripts/runtime/prepare_bundle.py`](../scripts/runtime/prepare_bundle.py). Bundle assembly checks the overlay list against the pinned SDK baseline, and CI fails if a changed upstream file is missing from the list. For example, the current overlays include `backend/decky_loader/updater.py` and `frontend/src/components/modals/TestingInstallModal.tsx`.

### UI library

The frontend has three `@decky/ui` entries:

| Package | Version | Role |
| --- | --- | --- |
| `@decky/ui` | 5.0.4 | Types for loader code. The `dfl-global` rule replaces this import at build time. |
| `@decky/ui-v5` | 5.0.4 | Runtime library that the ES module client boots. |
| `@decky/ui-legacy` | 4.16.4 | Runtime library that the Webpack client boots. |

Keep the versions that the pinned SDK tag locks in `frontend/pnpm-lock.yaml`; `frontend/package.json` and the lockfile are upstream files, so a different version needs `SDK_OVERLAYS` entries. The `Upstream UI Library` workflow runs every day and can be started by hand. It runs `scripts/runtime/upstream_ui_check.py`, which strictly compares every active track in `frontend/pnpm-lock.yaml` against upstream: in dual-client mode, `@decky/ui` and `@decky/ui-v5` must equal upstream `main`, and `@decky/ui-legacy` must equal the frozen `v3.3.1` baseline (`4.16.4`), the last upstream release that supported the Steam Stable / Webpack client. This baseline stays fixed after upstream `v4.0.0` drops Webpack support. Once the Stable branch is removed, the check falls back to comparing `@decky/ui` against upstream `main` and the newest upstream stable release. When any track differs, it opens one issue with the `upstream-ui` label and updates it on later runs. When all tracks strictly match again, it closes the issue.

The `dfl-global` rule in [rollup.config.js](../frontend/rollup.config.js) maps the bare import `@decky/ui` to `window.DFL`. Loader code therefore reads the library at runtime, as plugins do. Code that runs before `window.DFL` exists must not import `@decky/ui`, directly or through a static import. The build fails if [index.ts](../frontend/src/index.ts), [wsrouter.ts](../frontend/src/wsrouter.ts), [logger.ts](../frontend/src/logger.ts), or a file in `frontend/src/stable/` does this. Those files import `@decky/ui-v5` or `@decky/ui-legacy` when they need the real library.

A new library version that removes exports breaks plugins built against the old one. Neither 4.16.4 nor 5.x exports these values from the package root, so [index.ts](../frontend/src/index.ts) adds them on `window.DFL` on both clients:

| Missing export | Source |
|---|---|
| `EResult`, `EUIComposition` | `globals/steam-client/shared.js` |
| `QuickAccessTab.Music` (7) | renamed `Soundtrack` in `globals/stores/steamuistore/menu.js` |

`window.DFL` is a frozen module namespace, and some exports are `let` bindings that change later (`modules`, `Navigation`). Do not copy it with spread; add the aliases on an object that has the namespace as its prototype. When the locked version changes, compare its root exports and enum members with the previous version and update the aliases.

### Steam clients: ES modules and Webpack

Newer Steam clients load the Steam UI as native ES modules (Vite/Rolldown, Oxc minifier). Older clients load it as Webpack chunks. Stable and Beta can both use ES modules, so the channel does not tell which build a client has. Upstream `v4.0.0` supports only the ES module client. This fork supports both clients in one release.

At start-up, [index.ts](../frontend/src/index.ts) first claims the boot. A duplicate boot in the same context stops there. It then fetches the auth token and imports the WebSocket router concurrently. It imports `IS_ESM_CLIENT` from [stable/client.ts](../frontend/src/stable/client.ts), which looks for `script[type=module][src*="library.js"]`. After the router connects, [index.ts](../frontend/src/index.ts) boots one of two paths:

- **ES module client (newer):** The loader starts the `@decky/ui-v5/dist/module-system` import while it waits for SteamApp initialization, then calls `initModules`. Module scopes contain non-exported variables, not only exports. `initModules` resolves a scope through the callback that [index.ts](../frontend/src/index.ts) gives it. The callback calls the backend route `instrumentation/resolve_scope` over the WebSocket. [cef.rs](../backend-rust/src/cef.rs) keeps one lazily connected CDP session to `SharedJSContext`. Concurrent requests share it, with one request id per call. Each resolve uses one CDP object group and always releases it. `window.DFL` is then `@decky/ui-v5`.
- **Webpack client (older):** [stable/boot.ts](../frontend/src/stable/boot.ts) sets `window.SP_REACT` and `window.SP_JSX` from Webpack, then boots `@decky/ui-legacy` (4.16.4). It adds the 5.x names that loader code reads (`findVar`, `findModuleScopeByVar`, `findScopeDetailsByVar`, `findScope`, `createScopeMapping`, `createVarMapping`, `moduleScopes`, `processedModules`, `toastClasses`, `tabsClasses`) on an object that inherits from the 4.16.4 namespace.

Plugins see on each client what upstream gives them:

| Client | Plugin view |
| --- | --- |
| Beta | Upstream v4: `@decky/ui` 5. |
| Stable | Upstream `v3.3.1` behaviour: `@decky/ui` 4.16.4 plus the 5.x names. |

On Stable, `findVar` finds module exports only, because Webpack has no module scopes. The compatibility aliases listed above exist on both clients.

Finders that match Steam source text accept both quote forms. Webpack prints `"x"` and the Oxc minifier on Beta prints `` `x` ``. For example, [toaster.tsx](../frontend/src/hooks/toaster.tsx) and [vr-dashboard-bar.tsx](../frontend/src/hooks/vr-dashboard-bar.tsx) match both forms.

Upstream also adds early Steam Frame support: the VR dashboard bar. It needs a lock-screen PIN on Frame. This is an upstream limitation.

#### Removal plan for the Stable branch

Steam Stable ships ES modules when its `CLSTAMP` is at least `11255874` and the boot log shows `[Decky:Boot] Steam client: ES modules`. Then remove the Stable branch:

- [ ] Delete `frontend/src/stable/`.
- [ ] Delete the Stable branch in [index.ts](../frontend/src/index.ts).
- [ ] Delete the `@decky/ui-legacy` dependency.
- [ ] Delete every `// Stable:` call site, for example the popup class switch in [Toast.tsx](../frontend/src/components/Toast.tsx).

The dual-quote finder regexes can stay.

For plugin author guidance, see [the Steam UI hooking guide](vite-esm-hooking.md).
