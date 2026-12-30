# Troubleshooting

Common issues and quick fixes in plain English.

---

## Decky does not appear in Gaming Mode

1. **Restart your Steam Deck** once after installing or switching back from Desktop Mode.
2. If Decky still does not show up, download and run the **newest installer** again ([Installation Guide](./installation.md)), then restart.
   - Installer scripts from before `v3.3.1-rust.1-rc.5` did not enable Steam remote debugging on a Steam Deck that had never previously had Decky installed.

---

## A plugin shows "This plugin needs root"

Root plugins (such as PowerTools) are disabled by default for security. Open `Install-Decky-Rust.desktop` and pick **Enable Root Plugins**, or see the [Root Plugins Guide](./root-plugins.md).

---

## A plugin shows "Decky could not start"

That individual plugin failed to start cleanly, while Decky itself stayed online. Open Decky settings -> **Plugins**, then update or uninstall that plugin.

---

## Plugins misbehave

Open Decky settings -> **Plugins** and select **Disable all**. Enable plugins one at a time to find the one causing the problem. **Enable all** also turns on plugins that you had disabled before.

---

## A pull request build cannot be installed

Read the error shown in the install window. If an install fails, Decky keeps the update channel it had before the attempt. For details, see [Trying a Pull Request Build](./installation.md#trying-a-pull-request-build).

If **Install** is greyed out, another Decky update is running. Wait for it to finish, then try again.

---

## A plugin shows an error after a Steam update

Steam changed how Gaming Mode is built in November 2026. The change first shipped on Steam Beta and later reached Steam Stable. It renamed almost all CSS class names and moved most React components and internal stores. Some older plugins expect the old names.

- Decky itself works on both older Webpack Steam clients and newer ES module Steam clients, on Steam Stable and Steam Beta. No extra steps are needed.
- A plugin may need an update from its author for the newer build. Open Decky settings -> **Plugins** to check its version, then select **Update plugins**.
- Switching to Steam Stable may not help, because newer Steam Stable builds use the same ES module build. Check your Steam client build (Steam -> Help -> About, or the Steam client version) and the plugin version, then contact the plugin author if no release supports your client.

---

## Self-update fails from an older release

Two older preview ranges cannot self-update inside Gaming Mode because of runtime packaging upgrades:

- **Running `v3.2.10-rust.8-rc.1` through `rc.10`:** Cannot self-update directly to `v3.3.0+`.
- **Error `"bundle requires a frozen CPython 3.11 worker"` (versions up to `v3.3.0-rust.1-rc.12`):** Older CPython 3.11 installers cannot self-update to Python 3.14 builds in Gaming Mode.

**Fix:** Run the graphical installer ([Installation Guide](./installation.md)) or run the terminal installer **once**. After that one update, in-app Gaming Mode updates work again.

---

## A plugin stopped working after updating to a Python 3.14 build

This fork runs **Python 3.14.8** (matching Official Decky `v3.3.0+`). A small number of plugins ship precompiled native extensions built only for Python 3.11. Ask the plugin author for a release built for Python 3.14 / Official Decky `v3.3.0+`.

---

## Another program uses port 1337 or 8080

Decky requires **port 1337** (plugin API) and **port 8080** (Steam Chromium debugger).

- **Syncthing** defaults its web interface to `8080`. Change Syncthing's web GUI port to `8384` (or another free port), then restart Decky or reboot.

---

## Install fails after removing Official Decky by hand

Official Decky runs as administrator (`root`). If you uninstall it from Konsole before moving to this fork, files in `~/homebrew` can stay owned by `root`. The installer stops and names the affected paths, for example:

```text
/home/deck/homebrew contains paths owned by another account that deck must manage: services/PluginLoader (owner uid 0)
```

To check whether this is the cause:

```sh
ls -ld ~/homebrew ~/homebrew/services
find ~/homebrew -maxdepth 2 ! -user "$(id -un)" 2>/dev/null | head
```

The top-level folders can belong to your normal account while files inside them (`services/PluginLoader`, `plugins`, or plugin folders) still belong to `root`. The `find` command is only a quick check: if you use the optional **Root Plugins** feature, it also lists expected root-owned plugin files. The installer error is more precise and excludes approved root-plugin files.

If Official Decky was removed by hand, use one of these fixes:

- If the installer shows **Restore Official Decky**, select it first. Run the installer again and select **Move from Official Decky** to move your plugins and settings to your normal account safely.
- If Official Decky is no longer installed, you have no backup to restore, and you do not need the old plugins or settings, move the old folder to a new name with the current date and time so an existing backup is not overwritten:
  ```sh
  mv ~/homebrew ~/homebrew.old-"$(date +%Y%m%d-%H%M%S)"
  ```
  After the new installation works, delete only that renamed folder if you no longer need it. Use the actual folder name from the command output.

---

## Installer says a homebrew file "cannot be read"

A plugin that runs as administrator (`root`) can leave a file that your normal account cannot read. The installer stops because it cannot put that file in the backup:

```text
Homebrew file /home/deck/homebrew/example.dat is owned by uid 0, not 1000, and cannot be read
```

Give that one file to your account, then run the installer again. Use the path from your message:

```sh
sudo chown "$(id -un)" /home/deck/homebrew/example.dat
```

You do not need to move or delete the `homebrew` folder. The installer skips empty lock files that `root` owns directly in `~/homebrew`, and prints their names.

---

## Installer stops due to low disk space

The installer checks free space before changing anything on disk and aborts safely if space is too low for a backup.

- Free up disk space in `~`, store the backup archive on an SD card or another drive, **or** skip the backup archive with `--no-backup`:
  ```sh
  bash install-to-deck.sh --backup-dir /run/media/mmcblk0p1/decky-backups
  bash install-to-deck.sh --no-backup
  ```

---

## An install stopped partway through / Reporting a bug

If an installation is interrupted or fails, the installer automatically restores the previous working version and prints the path to its log file.

To get help or file a bug report on **[GitHub Issues](https://github.com/beallio/decky-loader/issues)**:

1. Generate a troubleshooting archive using [collect-debug-info.sh](../../scripts/collect-debug-info.sh):
   ```sh
   bash scripts/collect-debug-info.sh
   ```
2. Attach either the installer log file or the `.zip` archive generated by `collect-debug-info.sh` to your issue report.
