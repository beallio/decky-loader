import assert from 'node:assert/strict';
import test from 'node:test';

import { createToastLifecycle } from '../../frontend/src/hooks/toastLifecycle.ts';

test('dismiss closes the active popup and cleans up once', () => {
  const calls: string[] = [];
  const lifecycle = createToastLifecycle({
    cleanup: () => calls.push('cleanup'),
    getActiveDismiss: () => () => calls.push('active'),
  });
  lifecycle.dismiss();
  lifecycle.dismiss();
  lifecycle.expire();
  assert.deepEqual(calls, ['active', 'cleanup']);
});

test('expire leaves the popup on screen, and a later dismiss closes only the popup', () => {
  const calls: string[] = [];
  const lifecycle = createToastLifecycle({
    cleanup: () => calls.push('cleanup'),
    getActiveDismiss: () => () => calls.push('active'),
  });
  lifecycle.expire();
  assert.deepEqual(calls, ['cleanup']);
  lifecycle.dismiss();
  lifecycle.dismiss();
  lifecycle.expire();
  assert.deepEqual(calls, ['cleanup', 'active']);
});

test('dismiss before display does not wait for a popup and still cleans up', () => {
  const calls: string[] = [];
  const lifecycle = createToastLifecycle({
    cleanup: () => calls.push('cleanup'),
    getActiveDismiss: () => undefined,
  });
  lifecycle.dismiss();
  lifecycle.expire();
  assert.deepEqual(calls, ['cleanup']);
});

test('cleanup still runs if the active popup dismiss throws', () => {
  const calls: string[] = [];
  const lifecycle = createToastLifecycle({
    cleanup: () => calls.push('cleanup'),
    getActiveDismiss: () => () => {
      throw new Error('dismiss failed');
    },
  });
  assert.throws(() => lifecycle.dismiss(), /dismiss failed/);
  assert.deepEqual(calls, ['cleanup']);
  lifecycle.dismiss();
  assert.deepEqual(calls, ['cleanup']);
});
