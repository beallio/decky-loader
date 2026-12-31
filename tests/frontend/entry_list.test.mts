// Run with: node --test 'tests/frontend/*.test.mts'
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createEntryList } from '../../frontend/src/hooks/entryList.ts';

test('a reinstalled plugin replaces its route although the count stays the same', () => {
  const routes = new Map([
    ['/a', { component: 'old a' }],
    ['/b', { component: 'b' }],
  ]);
  const elements = createEntryList(({ component }: { component: string }, path) => `${path}: ${component}`);
  const first = elements(routes);
  assert.deepEqual(first, ['/a: old a', '/b: b']);
  assert.equal(elements(routes), first, 'unchanged routes must keep their elements');

  routes.set('/a', { component: 'new a' });
  assert.deepEqual(elements(routes), ['/a: new a', '/b: b']);

  routes.delete('/a');
  routes.set('/a', { component: 'newer a' });
  assert.deepEqual(elements(routes), ['/b: b', '/a: newer a']);

  routes.set('/c', { component: 'c' });
  assert.deepEqual(elements(routes), ['/b: b', '/a: newer a', '/c: c']);

  routes.clear();
  assert.deepEqual(elements(routes), []);
});
