// Fork: pull request builds that plugins publish for testing (docs/guides/plugin-pr-builds.md).
// Keep this file free of value imports so that `node --test` can load it directly (tests/frontend).

/** The installed pull request build of a plugin, as the backend saves it. */
export interface TestingRecord {
  repository: string;
  pr: number;
  title: string;
  author: string;
  headSha: string;
  version: string;
  /** The build before this one. It is still installed if the install of this one did not finish. */
  previous?: TestingRecord;
}

/** The loader setting `pluginTestingBuilds`, by plugin name. */
export type TestingRecords = Record<string, TestingRecord>;

/** A published build from a plugin's index.json. */
export interface TestingBuild {
  pr: number;
  title: string;
  author: string;
  fork: boolean;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  headSha: string;
  version: string;
  root: boolean;
}

export interface TestingGroup {
  name: string;
  /** Null when the plugin publishes no builds now. */
  repository: string | null;
  builds: TestingBuild[];
  installed: TestingRecord | null;
}

/** Removes the updates of installed pull request builds. */
export function dropTestingUpdates(
  updates: Map<string, unknown>,
  records: TestingRecords,
  plugins: { name: string; version?: string }[],
) {
  for (const plugin of plugins) {
    if (activeTestingRecord(records, plugin)) updates.delete(plugin.name);
  }
}

/** The record of an installed plugin, unless another version was installed since (for example by hand). */
export function activeTestingRecord(
  records: TestingRecords,
  plugin: { name: string; version?: string },
): TestingRecord | undefined {
  const record = Object.prototype.hasOwnProperty.call(records, plugin.name) ? records[plugin.name] : undefined;
  return [record, record?.previous].find((record) => record && record.version === plugin.version);
}
