# Implementation Plan: Plugin Pull Request Builds

Status: approved 2026-12-23. This file records the design; the guides describe the use.

## Problem Definition

The Testing page installs pull request (PR) builds of Decky Loader only. Users also need to find, install and leave PR builds of their installed plugins.

A survey of 374 plugin repositories found 129 with open PRs, but only 11 with an installable build in GitHub Actions. Those builds have different names and layouts, many are a ZIP inside a ZIP, and some come from forks that no maintainer approved. The loader will therefore install only builds that a plugin **publishes for testing** in a `pr-builds` prerelease. Decky-Metadata does this now.

The first two plugins are Decky-Metadata and SDH-Ludusavi.

### In scope

- A public template that plugin authors copy, and its use in both plugins.
- A plugin section on the Testing page, for normal and root plugins that are installed.
- A saved record of the installed PR build, and a way back to the store version.

### Out of scope

- GitHub Actions artifacts, `nightly.link` and nested ZIP unwrapping in the loader.
- GitHub tokens, automatic PR updates, plugins that are not installed, and hosts other than GitHub.
- Undoing changes that a PR build made to a plugin's saved data.

## Architecture Overview

```mermaid
flowchart LR
  A[Plugin CI on a PR] --> B[Publish PR Build workflow]
  M[Maintainer approves fork commit] --> B
  B --> C[pr-builds prerelease and index.json]
  C --> D[Loader backend]
  D --> E[Testing page]
  E --> F[Existing plugin installer]
```

### Decisions

| Decision | Reason |
|---|---|
| Publish a template that authors copy, not a shared action | Each plugin owns its copy. No other repository gets write access to its releases, and a change elsewhere cannot break it. The cost is that authors must copy later fixes themselves. |
| Keep the template in this repository | Few changes are expected after it is stable. The format, the loader code that reads it and the tests stay together. Plugins copy the files, so they do not depend on this repository when they run. |
| Ask authors for one ZIP only | The publisher makes the checksum, manifest and index itself. It takes the PR number and commit from GitHub, not from the build. |
| Read `index.json` as a release download | Three test downloads from the `pr-builds` release used none of the 60 anonymous API requests per hour. An unchanged (`304`) API response did use one. |
| Rebuild the full index on each run | GitHub keeps only one waiting run in a concurrency group. A rebuild repairs a dropped run for a same-repository PR. A dropped fork approval must be run again by hand, because its PR number and commit are lost. |
| Approve a fork build by its exact commit, with no label | Only a person with write access can start the manual run. A label adds a step but no protection. |
| Publish a ZIP, checksum and manifest for each PR in every plugin | The index is rebuilt from the manifests. Installed Decky-Metadata versions also read these files, so one format serves both. |

## Core Data Structures

### `index.json` (schema 1)

URL: `https://github.com/<owner>/<repo>/releases/download/pr-builds/index.json`

```json
{
  "schemaVersion": 1,
  "pluginName": "SDH-Ludusavi",
  "repository": "beallio/SDH-Ludusavi",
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
      "headSha": "<40 lowercase hex digits>",
      "version": "0.5.5-dev.pr12.g0123456",
      "root": false,
      "artifactUrl": "https://github.com/beallio/SDH-Ludusavi/releases/download/pr-builds/SDH-Ludusavi-pr-12.zip",
      "sha256": "<64 lowercase hex digits>"
    }
  ]
}
```

- `pluginName` is the `name` in `plugin.json`. The loader matches it to the installed plugin name.
- PR title, author, dates, fork and draft come from the GitHub API, never from the build.
- `root` comes from the `flags` in the packaged `plugin.json`. It is for display only; the installer reads the real flag from the ZIP.
- The loader makes the PR link from `repository` and `pr`. It never opens a link from the index.
- Schema 1 was approved on 2026-12-23. The loader ignores unknown fields. A change that old loaders cannot read needs a new `schemaVersion`.
- The version is `<base>-dev.pr<number>.g<first 7 digits of headSha>`.

### Saved record

Loader setting `pluginTestingBuilds`, keyed by plugin name:

```json
{ "SDH-Ludusavi": { "repository": "beallio/SDH-Ludusavi", "pr": 12, "title": "PR title", "author": "login",
  "headSha": "...", "version": "0.5.5-dev.pr12.g0123456" } }
```

The installer refuses a build whose `package.json` does not have this `version`. The record applies only while the installed plugin has that version. A record that is out of date after a manual file copy is then ignored.

When a PR build replaces another PR build, the new record holds the earlier one in `previous`. The version on disk decides which of the two applies. Both are necessary: if the loader stops during a root install, the root host can still finish or drop that install.

## Public Interfaces

### Template files

Authors copy two files from `templates/plugin-pr-builds/` into the plugin repository:

- `.github/workflows/publish-pr-build.yml`: triggers, permissions and the settings below.
- `.github/scripts/publish_pr_build.py`: the publisher. Its first lines hold the template version and source URL.

| Setting | Metadata | Ludusavi |
|---|---|---|
| `PLUGIN_NAME` | `Decky Metadata` | `SDH-Ludusavi` |
| `ASSET_PREFIX` | `Decky-Metadata` | `SDH-Ludusavi` |
| `ARTIFACT_NAME` | `decky-metadata-pr` | `sdh-ludusavi-pr` |
| CI workflow name in `workflow_run` | `CI` | `CI` |
| `CI_WORKFLOW` | `ci.yml` | `ci.yml` |

The author's CI must upload an artifact named `ARTIFACT_NAME` that holds `<ASSET_PREFIX>.zip`. This is the normal installable plugin ZIP, with the PR version in its `package.json`. Other files in the artifact are ignored.

### Loader RPCs

- `utilities/plugin_testing/list(repositories, refresh)`: returns the groups of builds and saved records. `repositories` holds the store repository for each plugin, as a fallback.
- `utilities/plugin_testing/install(name, repository, pr, head_sha)`: checks the build again, then opens the normal install window.

## Phase 1: Author template (this repository)

New files:

- `templates/plugin-pr-builds/publish-pr-build.yml` and `publish_pr_build.py`. They are outside `.github/`, so they never run in this repository.
- `docs/guides/plugin-pr-builds.md`: the setup guide and the `index.json` format.
- `tests/runtime/test_publish_pr_build.py`: runs in the existing runtime test job.

Decky-Metadata is the first end-to-end test. Its CI already makes a correct build.

**Setup guide for authors:**

1. Copy the two files and enter the settings.
2. Add the CI example. It writes the PR version to `package.json`, makes the plugin ZIP and uploads it as an artifact.
3. Set `repository` in `package.json`. The official store gives the loader no GitHub link, so plugins there need this field.
4. Merge to the default branch. The workflow does not run before that.
5. Open a small draft PR and check that `index.json` appears in `pr-builds`.
6. To approve a fork PR, review its full diff, including `.github/workflows/`. Then run the workflow manually with the PR number and commit. If that run shows as cancelled, run it again.

**Workflow rules:** the job runs only for these events:

- `workflow_run`, when the CI event is `pull_request`. A failed CI run counts too, because the build of the previous commit must go away.
- `pull_request` with type `closed`, for branches in the same repository. GitHub blocks `pull_request_target` in public repositories by default since 2026-12-02, and gives `pull_request` runs from forks no write access.
- `schedule`, once a day, to remove the builds of closed fork PRs, and of PRs whose merge commit is older than the workflow.
- `workflow_dispatch`, with **optional** PR number and commit. Without them, the run only repairs the release and index.

The checkout must set `ref` to `github.event.repository.default_branch`. Without it, `pull_request` uses the PR's merge commit. Never check out or run PR code. All publishing jobs share one concurrency group with `cancel-in-progress: false`. The group is on the job, not the workflow, so that a skipped run cannot take the place of a waiting one. The release target is the default branch.

On each run, the script does these steps:

1. Read all open PRs and the current `pr-builds` release. Create the prerelease if it does not exist. Never mark it as latest.
2. For each open same-repository PR, find the newest successful `pull_request` run of `ci-workflow` for the current commit. Skip the PR if that commit is already published.
3. For a manual approval, accept only an open fork PR whose current commit equals the given commit. Use the successful `pull_request` CI run for that commit.
4. Check the build **as data; never run it**:
   - The ZIP has exactly one top-level folder with `plugin.json`, and its `name` equals `PLUGIN_NAME`.
   - The version in `package.json` ends in `-dev.pr<number>.g<commit>`, with the PR number and commit from GitHub.
   - No unsafe paths or symbolic links, and limits on the file count and unpacked size.
   - Calculate the SHA-256. Write `<64 hex>  <asset name>` to the checksum file. Write these manifest fields: `schemaVersion` (1), `pluginName`, `packageName`, `version`, `sourceVersion`, `tag` (`v` + version), `channel` (`dev`), `assetName`, `sha256`, `generatedAt`, `prNumber`, `headSha`. Installed Decky-Metadata versions refuse a manifest without them.
5. Remove the PR's old manifest. Upload the ZIP first, then the checksum and manifest. If the run stops between the uploads, the next run publishes the build again.
6. Build `index.json` from the published manifests and current PR data. Upload it after all builds.
7. Remove the files of closed PRs, and of PRs whose current commit is not the published commit. This is last, so that the index never lists a removed file. A new commit to a fork PR needs a new approval. Never change the `headSha` of a published build.

One invalid PR build must not stop the other PRs. The script reports it and ends with a failure after the index is uploaded. A GitHub error stops the run before it writes the index or removes old builds, so that the error cannot remove a good build.

**Tests:** same-repository PR; approved fork; fork that is not approved; new commit after approval; closed PR; wrong version; wrong plugin name; unsafe path; two top-level folders; failed CI; second run with no changes; manual run without inputs; one invalid build beside one valid build.

## Phase 2: Decky-Metadata

Change the publishing workflow only. The CI workflow, the packaging and the plugin code stay the same. CI already uploads `Decky-Metadata.zip` in `decky-metadata-pr` with the correct version form. The publisher ignores the checksum and manifest in that artifact and makes its own.

1. Replace the inline script with the two template files.
2. Use the template's triggers and job condition. Closing a PR then removes its build at once. Before this change, a build stays until the next PR build: merged PR #146 stayed until PR #148 replaced it.
3. Create the `test-build` label. The repository does not have it. Metadata's CI and the Testing tab in installed versions still need it for fork PRs, so add it there as well as the manual approval.

**Check:** `./scripts/quality-gates`. Then confirm that the Testing tab in an installed Decky-Metadata still lists and prepares a PR build.

## Phase 3: SDH-Ludusavi

1. **`.github/workflows/ci.yml`:**
   - In `ci-gate`, after the dry-run package passes, build a second package for every PR. Use the PR version and the PR head commit. No new trigger is needed.
   - Write it to its own folder, not `out/`, because `dry-run-artifacts` uploads all of `out/`. Do not use `--versioned-output`.
   - Do not pass `--release-tag`. It would point the plugin image to a tag that does not exist.
   - Check the ZIP with `scripts/validate_plugin_zip.py`, then upload it as `SDH-Ludusavi.zip` in the artifact `sdh-ludusavi-pr`.
   - Keep the current `PKG_VER` line. `tests/test_release_workflows.py` checks for it.
2. **Publishing:** copy the two template files and enter the Ludusavi settings.
3. Add workflow tests first, as the repository's TDD rule requires.
4. Keep the copied script clean under Ludusavi's `ruff` rules (100 columns), because `quality_gates.sh` checks the full repository.

Ludusavi's updater ignores the new release, because it accepts only tags that start with `v` (`backend/src/updater.rs`, `prevalidate_release_candidate`). It does treat an installed PR build as a development build, so it can offer another version. That is a choice the user makes in the plugin. Leave it as it is, and describe it in the plugin's help text.

**Check:** `./run.sh bash scripts/quality_gates.sh check`.

**First build:** use a small same-repository draft PR. PR #5 is not a good first test: it comes from a fork, and its last CI run failed on 2026-11-11. When its CI passes, review the exact commit, then run the publisher manually with the PR number and commit.

## Phase 4: Loader backend

New file: `backend-rust/src/plugin_testing.rs`. Other changes: `backend.rs` (routes) and `plugin_manager.rs` (saved record).

1. **Find the repository.** Read `repository` from the installed `package.json`. Accept the `github:owner/repo`, `git+https` and plain GitHub URL forms. Use the store repository if that field is absent or has no index, but not if GitHub did not answer. The frontend sends only repositories from its saved store lists, so a slow store cannot delay the page.
2. **Read the indexes.** Read a few at a time, with a 10-second limit and a size limit. Keep valid results in memory for 10 minutes and `404` for 1 minute. Do not keep network or server errors. **Refresh** ignores the saved results.
3. **Check each index.** Require schema 1, the installed plugin name, the expected repository, valid hashes, unique PR numbers, and the exact ZIP URL for that repository's `pr-builds` release. Limit the number of builds and the text lengths. Ignore an invalid index and log the reason.
4. **Install.** Read the index again. Use one API request to confirm that the PR is open and its commit still matches. If GitHub limits requests, stop and return the retry time. Always send the SHA-256 to the installer, because it accepts an empty hash.
5. **Refuse a build that changes the root flag**, and also a store version that changes it back. If a root plugin becomes a normal plugin, the installer tries to delete the root-owned backup as the normal user and fails after the new files are in place (`plugin_manager.rs`, `FilesystemReplacement::finish`). Fixing that is separate work.
6. **Send PR details to the install window.** Add one optional object to `InstallRequest` and to the `loader/add_plugin_install_prompt` event. The event has only five values now.
7. **Do not count the install** in store statistics.
8. **Save the record** just before the files change, for both the normal and root paths, so that a failed write cannot leave a PR build without one. The earlier record stays in `previous`. A batch update skips a plugin whose PR build is installed. A record counts only while its version is installed. Remove it after any other successful install and after every uninstall, including a plugin that failed to load. `uninstall_plugin` skips its settings clean-up in that case now. After a failed install, the earlier record still applies.
9. **Tell the frontend** when the records change, so that the update check does not use old records.

**Tests:** repository forms; wrong plugin name; URL in another repository; missing hash; closed PR; changed commit; `404`; one slow repository; rate limit; changed root flag; change from one PR to another; disabled plugin; uninstall of a plugin that failed to load; record kept, replaced and removed; failed record write. An install of a root build from start to end has no test: the root host accepts only `https` downloads.

## Phase 5: Loader GUI

1. **Testing page (`pages/testing/index.tsx`):**
   - Loader loading, error and empty states must not hide the plugin section. They end the page early now.
   - Add **Plugin pull requests** with a Refresh button and one group for each plugin that has a build available **or** installed.
   - Use the same row for loader and plugin PRs. Add Fork, Draft and Root labels.
   - If the installed build is no longer published, keep its row and say so.
   - If there are no groups, show one line that explains why.
2. **Install window (`PluginInstallModal.tsx`):** show the PR number, author, commit and a warning that the build is not reviewed by Decky. Use the existing window, not a second one. A root plugin still shows its password window after it.
3. **Plugins page (`pages/plugin_list/index.tsx`):**
   - Show a `PR #12` label.
   - Replace **Reinstall** with **Return to store version** for a PR build. Reinstall does nothing now when the store does not have the installed version.
   - This page stays available when Developer mode is off, so the user can always leave a PR build.
4. **Return to store version:** install the provider store's latest version, even if it is lower. Warn that saved plugin data is not changed back. Hide the button only when every store answered and none has the plugin. If a store did not answer, keep the button. Show an error when the user selects it, unless that store comes after the store that provides the plugin.
5. **Updates (`plugin-loader.tsx`):** remove the updates of plugins with an active record each time the updates, plugins or records change. Load the records before the first check.
6. Add English text to `en-US.json`. Add any new frontend file to `SDK_OVERLAYS` in `scripts/runtime/prepare_bundle.py`.
7. Update the Testing section in `docs/guides/settings.md`. Add a link to the author template in `docs/guides/plugin-authors.md`.

**Checks:** the frontend typecheck, lint, build and `node --test 'tests/frontend/*.test.mts'`; the Rust format, clippy and tests; and `python3 -m unittest discover -s tests/runtime -p 'test_*.py'`.

## Phase 6: Test on `steamdeck-vm`

1. Install a Metadata PR build and a Ludusavi PR build. Check the label, the saved record and that the plugin starts. Then change one plugin from one PR build to another.
2. Close one PR. Check that its row stays, with the return button.
3. Return both plugins to the store version, including one downgrade.
4. Check that **Update all** does not replace a PR build.
5. Clear the saved store lists, disconnect the network and open both pages. The return button must stay visible.
6. Root plugins: neither pilot plugin needs root, so this path has no test from start to end yet. Do the live test with the first root plugin that uses the template. Until then, say so in the guide.
7. Check controller focus on Steam Stable and Beta.

Do not install on the physical Deck without approval.

## Order and Approvals

```mermaid
flowchart LR
  P1[1 Author template] --> P2[2 Metadata]
  P2 --> P3[3 Ludusavi]
  P4[4 Backend] --> P5[5 GUI]
  P2 --> P6[6 VM test]
  P3 --> P6
  P5 --> P6
```

- Phases 1 and 4 can start at the same time after the `index.json` format is approved. Phase 2 needs phase 1, and phase 3 needs phase 2.
- Publish a Decky-Metadata build first. Copy the template to SDH-Ludusavi after that works.
- Do not announce the template to other authors until phase 6 passes.
- The publishing triggers work only from a repository's default branch, which is `main` in both plugins. Each plugin therefore needs an approved `dev` to `main` promotion before its first build.
- SDH-Ludusavi has an external orchestration setup. Use either that or direct OMP edits in its checkout, never both at once.
- Pushes, merges, labels and releases need the user's approval.

## Risks

| Risk | Control |
|---|---|
| A PR build contains harmful code | Same-repository PRs, or a fork commit that a maintainer approved. Clear warning and Developer mode. Checksums prove only that the file did not change. |
| A fork PR changes the CI workflow and makes a false build | The publisher never runs the build. The maintainer reviews workflow changes before approval. |
| Copies of the template become old | Show the template version in the script and in its log. List template fixes in the guide. The loader accepts index schema 1 from every template version. |
| A PR build changes saved data and the store version cannot read it | Warn before install and before return. The loader cannot undo it. |
| `index.json` is missing for a moment while it is replaced | Treat it as "no builds". The saved record keeps the return button visible. |
| A ZIP is replaced while a user installs it | The checksum does not match, so the install stops. The user can refresh and try again. |
| The section is empty for most users | Start with two plugins, then add the other plugins. |

## Dependency Requirements

No new Rust, Node.js or Python dependencies. The template uses the Python standard library and `gh`, which GitHub runners include.

## Done When

- Both plugins publish a PR build and `index.json`, and closing a PR removes them.
- The loader lists, installs and leaves both PR builds on `steamdeck-vm`.
- The Decky-Metadata Testing tab still works.
- All checks in phases 1 to 5 pass.
