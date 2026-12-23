import assert from 'node:assert/strict';
import test from 'node:test';

import { activeTestingRecord } from '../../frontend/src/pluginTesting.ts';

const record = { repository: 'o/r', pr: 1, title: '', author: '', headSha: '', version: '1.0.1-dev.pr1.gaaaaaaa' };

test('a test build record applies only to the version it was saved for', () => {
  const records = { Example: record };
  assert.equal(activeTestingRecord(records, { name: 'Example', version: record.version }), record);
  assert.equal(activeTestingRecord(records, { name: 'Example', version: '1.0.1' }), undefined);
  assert.equal(activeTestingRecord(records, { name: 'Other', version: record.version }), undefined);
  // Plugin names are not object properties.
  assert.equal(activeTestingRecord(records, { name: 'constructor' }), undefined);
});
