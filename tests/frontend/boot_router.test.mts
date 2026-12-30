// Run with: node --test 'tests/frontend/*.test.mts'
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { FrontendBootHost } from '../../frontend/src/bootGuard.ts';
import { findReactModules, runFrontendBoot } from '../../frontend/src/bootGuard.ts';
import { buildWsUrl, createClientId } from '../../frontend/src/wsUrl.ts';

test('boot stays starting through registration and ignores duplicate injections before and after it', async () => {
  const host: FrontendBootHost = {};
  const registration = Promise.withResolvers<void>();
  let starts = 0;
  const start = () => {
    starts++;
    return registration.promise;
  };
  const boot = runFrontendBoot(host, start);
  assert.equal(host.__deckyFrontendBoot, 'starting');
  await runFrontendBoot(host, start);
  registration.resolve();
  await boot;
  assert.equal(host.__deckyFrontendBoot, 'ready');
  await runFrontendBoot(host, start);
  assert.equal(starts, 1);
});

const react = { Component: class {}, PureComponent: class {}, useLayoutEffect() {}, Fragment: Symbol() };
const reactDOM = { createPortal() {}, createRoot() {} };
const jsx = () => 'element';
const findIn =
  (...modules: object[]) =>
  (filter: (module: object) => boolean) =>
    modules.find(filter);

test('a missing JSX module fails this boot, not the next context', async () => {
  const failed: FrontendBootHost = {};
  await assert.rejects(
    runFrontendBoot(failed, async () => {
      findReactModules(findIn(react, reactDOM));
    }),
    /JSX module not found/,
  );
  assert.equal(failed.__deckyFrontendBoot, 'failed');
  await runFrontendBoot(failed, async () => assert.fail('must not create a second router'));
  const fresh: FrontendBootHost = {};
  await runFrontendBoot(fresh, async () => {
    const full = { jsx, jsxs: () => 'elements', Fragment: react.Fragment };
    assert.equal(findReactModules(findIn(react, reactDOM, full)).SP_JSX, full);
  });
  assert.equal(fresh.__deckyFrontendBoot, 'ready');
});

test('jsx-only modules reuse jsx for jsxs and React for Fragment', () => {
  const modules = findReactModules(findIn(react, reactDOM, { jsx }));
  assert.deepEqual(modules.SP_JSX, { jsx, jsxs: jsx, Fragment: react.Fragment });
});

test('missing React globals name the missing module', () => {
  assert.throws(() => findReactModules(findIn({ jsx }, reactDOM)), /React module not found/);
  assert.throws(() => findReactModules(findIn({ jsx }, react)), /ReactDOM module not found/);
});

test('createClientId generates distinct non-empty client identifiers', () => {
  const first = createClientId();
  const second = createClientId();
  assert.ok(first.length > 0);
  assert.ok(second.length > 0);
  assert.notEqual(first, second);
});

test('buildWsUrl encodes auth token and stable client_id query parameter', () => {
  const url = buildWsUrl('tok+1/2', 'client-abc');
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'ws://127.0.0.1:1337');
  assert.equal(parsed.pathname, '/ws');
  assert.equal(parsed.searchParams.get('auth'), 'tok+1/2');
  assert.equal(parsed.searchParams.get('client_id'), 'client-abc');
});
