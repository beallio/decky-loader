// Run with: node --test 'tests/frontend/*.test.mts'
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSafeFakeRenderComponent } from '../../frontend/src/safeFakeRenderComponent.ts';

function makeStubDfl() {
  const stubHooks = { kind: 'stub-hooks' };
  let appliedWith: Record<string, unknown> | undefined;
  let applyCount = 0;
  let removeCount = 0;
  const dfl = {
    applyHookStubs(customHooks?: Record<string, unknown>) {
      applyCount += 1;
      appliedWith = customHooks;
      return stubHooks;
    },
    removeHookStubs() {
      removeCount += 1;
    },
  };
  return {
    dfl,
    stubHooks,
    get applyCount() {
      return applyCount;
    },
    get removeCount() {
      return removeCount;
    },
    get appliedWith() {
      return appliedWith;
    },
  };
}

test('isolates React 19 active render dispatcher (H) and restores it after probing', () => {
  const harness = makeStubDfl();
  const activeDispatcher = { kind: 'HooksDispatcherOnMount' };
  const modernInternals = { H: activeDispatcher as unknown };
  const host = {
    SP_REACT: {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: modernInternals,
    },
  };

  const fakeRender = createSafeFakeRenderComponent(harness.dfl, host);
  let observedDispatcher: unknown;
  const customHooks = { useState: () => ['x', () => {}] };
  const result = fakeRender((hooks) => {
    assert.equal(hooks, harness.stubHooks);
    observedDispatcher = modernInternals.H;
    return { type: 'textarea' };
  }, customHooks);

  assert.deepEqual(result, { type: 'textarea' });
  assert.equal(observedDispatcher, harness.stubHooks);
  assert.equal(modernInternals.H, activeDispatcher);
  assert.equal(harness.applyCount, 1);
  assert.equal(harness.removeCount, 1);
  assert.equal(harness.appliedWith, customHooks);
});

test('isolates React 18 ReactCurrentDispatcher.current and restores it after probing', () => {
  const harness = makeStubDfl();
  const activeDispatcher = { kind: 'React18ActiveDispatcher' };
  const legacyInternals = { ReactCurrentDispatcher: { current: activeDispatcher as unknown } };
  const host = {
    SP_REACT: {
      __SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED: legacyInternals,
    },
  };

  const fakeRender = createSafeFakeRenderComponent(harness.dfl, host);
  let observedDispatcher: unknown;
  fakeRender(() => {
    observedDispatcher = legacyInternals.ReactCurrentDispatcher.current;
    return 'ok';
  });

  assert.equal(observedDispatcher, harness.stubHooks);
  assert.equal(legacyInternals.ReactCurrentDispatcher.current, activeDispatcher);
  assert.equal(harness.removeCount, 1);
});

test('restores active dispatcher and removes hook stubs when callback throws', () => {
  const harness = makeStubDfl();
  const activeDispatcher = { kind: 'HooksDispatcherOnUpdate' };
  const modernInternals = { H: activeDispatcher as unknown };
  const host = {
    SP_REACT: {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: modernInternals,
    },
  };

  const fakeRender = createSafeFakeRenderComponent(harness.dfl, host);
  assert.throws(
    () =>
      fakeRender(() => {
        assert.equal(modernInternals.H, harness.stubHooks);
        throw new Error('probe failed');
      }),
    /probe failed/,
  );

  assert.equal(modernInternals.H, activeDispatcher);
  assert.equal(harness.applyCount, 1);
  assert.equal(harness.removeCount, 1);
});

test('works outside render when active dispatcher is already the idle stub object or SP_REACT is absent', () => {
  const harness = makeStubDfl();
  const modernInternals = { H: harness.stubHooks as unknown };
  const idleHost = {
    SP_REACT: {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: modernInternals,
    },
  };
  assert.equal(createSafeFakeRenderComponent(harness.dfl, idleHost)(() => 42), 42);
  assert.equal(modernInternals.H, harness.stubHooks);
  assert.equal(harness.removeCount, 1);

  assert.equal(createSafeFakeRenderComponent(harness.dfl, {})(() => 'no-react'), 'no-react');
  assert.equal(harness.removeCount, 2);
});
