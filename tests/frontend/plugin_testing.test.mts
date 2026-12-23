import assert from 'node:assert/strict';
import test from 'node:test';

import { activeTestingRecord, dropTestingUpdates } from '../../frontend/src/pluginTesting.ts';

const record = { repository: 'o/r', pr: 1, title: '', author: '', headSha: '', version: '1.0.1-dev.pr1.gaaaaaaa' };

test('a test build record applies only to the version it was saved for', () => {
  const records = { Example: record };
  assert.equal(activeTestingRecord(records, { name: 'Example', version: record.version }), record);
  assert.equal(activeTestingRecord(records, { name: 'Example', version: '1.0.1' }), undefined);
  assert.equal(activeTestingRecord(records, { name: 'Other', version: record.version }), undefined);
  // Plugin names are not object properties.
  assert.equal(activeTestingRecord(records, { name: 'constructor' }), undefined);
});

test('an install that did not finish leaves the record of the earlier test build active', () => {
  const next = { ...record, pr: 2, version: '1.0.1-dev.pr2.gbbbbbbb', previous: record };
  const active = (version?: string) => activeTestingRecord({ Example: next }, { name: 'Example', version });
  assert.equal(active(record.version), record);
  assert.equal(active(next.version), next);
  assert.equal(active('1.0.1'), undefined);
  assert.equal(active(), undefined);
});

test('an installed test build loses its update, other plugins keep theirs', () => {
  const updates = new Map([['Example', '1.1.0'], ['Other', '2.0.0']]);
  const plugins = (version: string) => [{ name: 'Example', version }, { name: 'Other', version: '1.0.0' }];
  // The record can arrive before the new plugin version.
  dropTestingUpdates(updates, { Example: record }, plugins('1.0.0'));
  assert.deepEqual([...updates.keys()], ['Example', 'Other']);
  dropTestingUpdates(updates, { Example: record }, plugins(record.version));
  assert.deepEqual([...updates.keys()], ['Other']);
});
