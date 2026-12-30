# Decky Settings

Open Decky settings from the Quick Access Menu to manage plugins, stores, updates, and developer options. The **Developer** and **Testing** pages show only when **Developer mode** is on: open **General** -> **Other** and turn on **Developer mode**.

## General

The **General** page has update settings and plugin stores. Scroll to **Plugin stores** to manage stable and pre-release stores. See the [Plugin Stores Guide](./plugin-stores.md).

### Right-stick navigation

Turn on **General** -> **Other** -> **Right-stick navigation** to move through Steam menus and Decky with the right stick, the same way as with the D-pad. It works in Steam's own screens, such as the Quick Access Menu and the main menu. While a game runs, it works only when a Steam menu is open over the game, and it does not change how the right stick works in the game. The setting is off by default.

## Plugins

Use **Enable all** or **Disable all** to change every plugin's state. Decky processes plugins one at a time. If one change fails, Decky shows an error and continues with the others. **Enable all** also enables plugins that you had turned off before.

![Plugins settings with Enable all, Disable all, and Update buttons](../images/screenshots/settings-plugins.png)

## Developer

The **IP** setting for React DevTools accepts an IPv4 address. Enter four numbers from 0 to 255, separated by dots.

Turn on **Disable Installer Backups** to skip creating `~/decky-user-backups` archives during desktop and command-line installs and updates. Existing archives are not deleted. Legacy migrations and restores still create a backup unless you pass `--no-backup` on the command line, and passing `--backup-dir` overrides the toggle.

![Developer settings with the React DevTools IP setting](../images/screenshots/settings-developer.png)

## Testing

The **Testing** page lists pull request builds of Decky and of your installed plugins. They are not verified for functionality or security, and they may be outdated.

### Decky builds

You can sort the list by updated date, opened date, pull request number, author, or title.

![Testing page with pull request builds](../images/screenshots/settings-testing.png)

Select the sort label (for example **Updated**) to choose a sort field. Select the arrow icon next to it to switch between ascending and descending order. The value on the right side of each row shows the field you sort by.

![Sort menu on the Testing page](../images/screenshots/testing-sort-menu.png)

To install a build and return to a regular update channel, see [Trying a Pull Request Build](./installation.md#trying-a-pull-request-build).

### Plugin builds

**Plugin pull requests** shows test builds of plugins that you have installed. A plugin appears only if its author publishes test builds. Select **Refresh** to look for new builds.

1. Select the download button next to a pull request.
2. Read the warning, then confirm. A test build can contain errors, and it can change the plugin's saved data.

While a test build is installed, the **Plugins** page shows `PR #` and its number next to the plugin. Decky does not offer updates for the plugin until you leave the test build.

To leave it, select **Return to store version** on the **Testing** or **Plugins** page. This installs the latest version from your stores, also if it is older. It does not undo changes to the plugin's saved data.

Plugin authors: see [Publish Pull Request Builds of Your Plugin](./plugin-pr-builds.md).
