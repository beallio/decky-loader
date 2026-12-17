// Run with: node --test 'tests/frontend/*.test.mts'
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { comparePluginVersions } from '../../frontend/src/pluginVersions.ts';

const order = (left: string, right: string) => comparePluginVersions(left, right);

test('fork release candidates rank below their final release', () => {
  assert.equal(order('2.1.4-rust.1-rc.14', '2.1.4-rust.1'), -1);
  assert.equal(order('2.1.4-rust.1', '2.1.4-rust.1-rc.14'), 1);
  assert.equal(order('2.1.4-rust.1-rc.14', '2.1.4-rust.1-rc.2'), 1);
  assert.equal(order('2.1.4-rust.1-rc.2', '2.1.4-rust.1-rc.14'), -1);
});

test('fork release ordering stays numeric and respects the base version', () => {
  assert.equal(order('2.1.4-rust.2-rc.1', '2.1.4-rust.1'), 1);
  assert.equal(order('2.1.4-rust.10', '2.1.4-rust.2'), 1);
  assert.equal(order('2.1.4-rust.1', '2.1.4-rust.1-rc.1'), 1);
});

test('fork releases rank above the upstream release for the same base', () => {
  assert.equal(order('2.1.4-rust.1-rc.1', '2.1.4'), 1);
  assert.equal(order('2.1.4-rust.1', '2.1.4'), 1);
  assert.equal(order('2.1.4', '2.1.4-rust.1'), -1);
  assert.equal(order('2.1.5', '2.1.4-rust.1-rc.14'), 1);
});

test('non-fork versions keep standard semver order', () => {
  assert.equal(order('2.1.4', '2.1.4-f191788'), 1);
  assert.equal(order('2.1.4-beta.10', '2.1.4-beta.2'), 1);
  assert.equal(order('2.1.4', '2.1.4'), 0);
});

test('invalid versions return null', () => {
  assert.equal(order('dev', '2.1.4'), null);
  assert.equal(order('2.1.4', 'not-a-version'), null);
});
