# For Plugin Authors

Plugins written for Official Decky generally work unchanged in this fork. Start with the [SteamDeckHomebrew Plugin Template](https://github.com/SteamDeckHomebrew/decky-plugin-template), then take advantage of the fork capabilities below when relevant.

---

## Root Flag & Folder Permissions

If your `plugin.json` sets `"flags": ["root"]`:

- Your plugin runs only if the user explicitly enabled root plugin support (see [Root Plugins Guide](./root-plugins.md)).
- Your plugin executes inside the isolated `decky-root-plugins` worker process (`root`), while its configuration/settings directories still live under the user's `homebrew` folder.
- Your plugin can **read** its plugin code directory at `DECKY_PLUGIN_DIR`, but **cannot write** inside `DECKY_PLUGIN_DIR` (write runtime/user state under `DECKY_PLUGIN_SETTINGS_DIR` / `DECKY_PLUGIN_RUNTIME_DIR`).

---

## Fast JSON Encoder for Python Plugins

This fork includes a native Rust JSON encoder exposed through `decky.native.dumps`:

```python
from decky import native

text = native.dumps({"name": "Deck", "values": [1, 2, 3]})
```

- Matches `json.dumps` with default formatting (`ensure_ascii=False` is the only supported option).
- Available **only in this fork**. If your plugin targets both Official Decky and this fork, guard the import/attribute:

```python
import json
import decky

dumps = decky.native.dumps if hasattr(decky, "native") else json.dumps
```

---

## Pull Request Test Builds

Users can install test builds of your pull requests from Decky's **Testing** page. Copy two files into your repository to publish them: see [Publish Pull Request Builds of Your Plugin](./plugin-pr-builds.md).

---

## Native Rust / Compiled Backends

You can ship a native compiled backend (such as Rust) instead of `main.py`, eliminating Python runtime startup and per-plugin Python memory overhead (see [Speed & Memory Benchmarks](./benchmarks.md#python-plugins-vs-native-rust-plugins)):

- Example SDK crate & sample plugin: [`backend-rust/decky-plugin/examples/native_example.rs`](../../backend-rust/decky-plugin/examples/native_example.rs)
- Full contract & IPC details: [Native plugin backends](../development.md#native-plugin-backends)

---

## Steam Frontend Compatibility (ES Modules / Webpack)

Newer Steam clients run Gaming Mode as native ES modules (Vite + Rolldown + Oxc + LightningCSS). Older clients use Webpack. Steam first shipped the ES module build on Beta in November 2026 and later brought it to Stable, so the Steam channel does not tell you which build a client has. The loader checks the script type, and one Decky release runs on both clients.

Plugins get the same `@decky/ui` API that Official Decky gives them on each client:

| Steam client build | `@decky/ui` version | Same as |
|---|---|---|
| ES modules (newer Stable and Beta) | `@decky/ui` 5 | Official Decky `v4.0.0` |
| Webpack (older clients) | `@decky/ui` 4.16.4 plus the 5.x finder names | Official Decky `v3.3.1` plus shims |

- **Use the finder names from `@decky/ui` 5.** On ES module builds, `findVar` finds module-scope bindings. On Webpack clients, `findVar` finds exported values only, because Webpack has no module scopes. Guard the result against `undefined`.
- **Patch Steam's Quick Access tabs with `tabsHook`.** `@decky/api` 1.2.0 adds `tabsHook.addPatch(tab, patch)` and `removePatch`, as in Official Decky `v4.0.0`. It works on both Steam clients.
- **Match Steam source text in both quote forms.** Webpack prints `"text"`. The Oxc minifier on ES module builds prints `` `text` ``. A finder that matches one form can fail on the other client:
  ```ts
  /controller:[`"]notification[`"],method:/
  ```
- **Guard Steam CSS class objects.** LightningCSS removes or renames most class names in the JavaScript on ES module builds. Check for missing keys and objects.
- **Use `IconsModule` for Steam's icons.** `IconsModule` from `@decky/ui` gives Steam's named icon set, with keys such as `User`, `Clock`, and `Reload`. On Webpack clients, this fork's loader uses the same named set when Steam has it, and otherwise the older icon module. Names can differ or be missing between Steam clients, so always provide a fallback. Do not copy Valve's SVG data into your plugin.
- For patterns, safe component discovery, and testing, see the [Steam UI plugin hooking guide](../vite-esm-hooking.md).

---

## Network Requests and Timeouts

`fetchNoCors` accepts standard `fetch` options, including `signal`. Give each finite request a deadline that covers the response headers and the whole body:

```ts
import { fetchNoCors } from '@decky/api';

const response = await fetchNoCors(url, {
  signal: AbortSignal.timeout(10_000),
});
```

To cancel when the user acts, pass your own `AbortController().signal`; aborting stops a body that is still arriving. Do not pass a short deadline for audio or video streams.

---

## Building & Contributing to This Fork

To build the loader, run tests, or inspect internal architecture:

- [Development Guide](../development.md)
- [Root Plugin Host Design](../root-plugin-host.md)
- [Steam UI Plugin Hooking Guide](../vite-esm-hooking.md)
