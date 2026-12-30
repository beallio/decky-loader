import assert from 'node:assert/strict';
import test from 'node:test';

import { missingChecksum } from '../../frontend/src/installChecksum.ts';

test('install prompts warn only for entries without an expected checksum', () => {
  const digest = 'ab'.repeat(32);
  const hashes = [digest, '', null, false, 'False'] as const;
  assert.deepEqual(hashes.map(missingChecksum), [false, true, true, true, true]);
});
