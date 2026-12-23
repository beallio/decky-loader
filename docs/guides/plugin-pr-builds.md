# Publish Pull Request Builds of Your Plugin

Decky Loader can show test builds of your plugin on its **Testing** page. A user who has your plugin can then install a pull request (PR), try it, and go back to the store version with one button.

You copy two files into your repository. GitHub Actions then does the rest:

- Each PR from your own repository gets a test build when your CI passes.
- A PR from a fork gets a test build only after you approve its exact commit.
- A build is removed when its PR closes or gets a new commit. For a closed PR from a fork, or one that you opened before you added the workflow, this can take a day, but the loader refuses to install it from the moment the PR closes.

The builds are in a prerelease named `pr-builds`. They do not appear as normal versions of your plugin in this loader.

---

## Setup

### 1. Copy the files

| Copy this file | To this place in your repository |
|---|---|
| [`publish-pr-build.yml`](../../templates/plugin-pr-builds/publish-pr-build.yml) | `.github/workflows/publish-pr-build.yml` |
| [`publish_pr_build.py`](../../templates/plugin-pr-builds/publish_pr_build.py) | `.github/scripts/publish_pr_build.py` |

Do not change the script. Enter your settings in the workflow file:

| Setting | Meaning |
|---|---|
| `workflows: ["CI"]` | The `name:` of your CI workflow |
| `CI_WORKFLOW` | The file name of your CI workflow |
| `PLUGIN_NAME` | The `name` in your `plugin.json` |
| `ASSET_PREFIX` | The name of your ZIP without `.zip`. Use letters, digits, dots, hyphens and underscores only. |
| `ARTIFACT_NAME` | The name of the artifact that your CI uploads |

### 2. Make the build in your CI

Your CI must run on `pull_request`. Add steps like these after your tests. Use your own command to make the ZIP.

```yaml
- name: Set the pull request version
  if: github.event_name == 'pull_request'
  env:
    PR: ${{ github.event.pull_request.number }}
    SHA: ${{ github.event.pull_request.head.sha }}
  run: |
    version="$(jq -r .version package.json)-dev.pr${PR}.g${SHA::7}"
    jq --arg version "$version" '.version = $version' package.json > package.json.new
    mv package.json.new package.json

- name: Make the plugin ZIP
  run: ./your-packaging-command   # makes My-Plugin.zip

- name: Upload the pull request build
  if: github.event_name == 'pull_request'
  uses: actions/upload-artifact@v7
  with:
    name: plugin-pr-build         # ARTIFACT_NAME
    path: My-Plugin.zip           # <ASSET_PREFIX>.zip
    if-no-files-found: error
```

The ZIP is the same installable ZIP that you give to users: one folder that holds `plugin.json`, `package.json` and your files. The version in its `package.json` must end in `-dev.pr<number>.g<first 7 digits of the commit>`.

### 3. Name your repository in `package.json`

```json
"repository": { "type": "git", "url": "git+https://github.com/you/your-plugin.git" }
```

The loader finds your builds with this field. The official store does not tell the loader where your repository is.

### 4. Merge, then test

The workflow works only after it is on your **default branch**. Merge it, open a small draft PR, and wait for your CI. Then open this address:

`https://github.com/you/your-plugin/releases/download/pr-builds/index.json`

It must list your PR.

---

## Approve a fork PR

A build runs on the devices of your users, so read the code first.

1. Review the full change, **including the files in `.github/workflows/`**. A PR can change how its own build is made.
2. Copy the full commit (40 digits) that you reviewed.
3. Open **Actions** -> **Publish PR Build** -> **Run workflow**. Enter the PR number and the commit.

A new commit removes the build, and you must approve again. If GitHub shows your run as **cancelled**, another run took its place in the queue: start it again.

---

## Troubleshooting

| Problem | What to do |
|---|---|
| `index.json` is missing | Make sure that the workflow is on the default branch and that the CI name in it is correct. |
| The PR is not in the list | Open the last **Publish PR Build** run. It gives the reason for each PR. |
| The list is wrong or old | GitHub can send the old file for a few minutes after a change. If it stays wrong, run the workflow by hand and leave both fields empty. It repairs the list. |
| The loader shows nothing | Press **Refresh** on the Testing page. The user must have your plugin installed. |
| The build changes the `root` flag | The loader refuses it. The user must uninstall the plugin first. The same applies on the way back to a store version. |

PR builds of plugins that need root use the same install path as store versions of such plugins. This path has not been tested with a root PR build yet, not on a device and not from start to end in the automated tests.

---

## The `index.json` format

The template makes this file. You need this section only if you make it with your own tools.

```json
{
  "schemaVersion": 1,
  "pluginName": "My Plugin",
  "repository": "you/your-plugin",
  "generatedAt": "2026-12-22T00:00:00Z",
  "builds": [
    {
      "pr": 12,
      "title": "PR title",
      "author": "login",
      "fork": false,
      "draft": false,
      "createdAt": "2026-12-20T00:00:00Z",
      "updatedAt": "2026-12-22T00:00:00Z",
      "headSha": "0123456789abcdef0123456789abcdef01234567",
      "version": "1.2.3-dev.pr12.g0123456",
      "root": false,
      "artifactUrl": "https://github.com/you/your-plugin/releases/download/pr-builds/My-Plugin-pr-12.zip",
      "sha256": "<64 lowercase hex digits>"
    }
  ]
}
```

- All fields are required. The loader does not use `generatedAt`, and it ignores fields that it does not know.
- The ZIP must be in the `pr-builds` release of the same repository.
- One wrong build makes the loader ignore the whole file.
- The limits are 100 builds, 1 MiB for the file, and 300 characters for each title, author, version and date.

## Template versions

The version is at the top of `publish_pr_build.py`. To update, copy the new script over your old one.

| Version | Change |
|---|---|
| 1 | First version |
