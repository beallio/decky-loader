import assert from 'node:assert/strict';
import test from 'node:test';

import {
  directionForKey,
  localizeText,
  nextFocusIndex,
  type RecoveryDirection,
} from '../../frontend/src/recoveryLogic.ts';

test('focus navigation wraps through every control and stays in range', () => {
  const count = 4;
  const visited: number[] = [];
  let index = 0;
  for (let i = 0; i < count; i++) {
    visited.push(index);
    index = nextFocusIndex(index, count, 'down');
  }
  assert.deepEqual(visited, [0, 1, 2, 3]);
  assert.equal(index, 0);
  assert.equal(nextFocusIndex(0, count, 'up'), count - 1);
  assert.equal(nextFocusIndex(0, count, 'left'), count - 1);
  assert.equal(nextFocusIndex(count - 1, count, 'right'), 0);
  assert.equal(nextFocusIndex(-1, count, 'down'), 0);
  assert.equal(nextFocusIndex(-1, count, 'up'), count - 1);
  assert.equal(nextFocusIndex(0, 0, 'down'), -1);
  assert.equal(nextFocusIndex(0, 1, 'up'), 0);
  assert.equal(nextFocusIndex(0, 1, 'down'), 0);
});

test('arrow keys map to focus directions only', () => {
  const expected: Array<[string, RecoveryDirection | undefined]> = [
    ['ArrowUp', 'up'],
    ['ArrowDown', 'down'],
    ['ArrowLeft', 'left'],
    ['ArrowRight', 'right'],
    ['Enter', undefined],
    [' ', undefined],
  ];
  for (const [key, direction] of expected) {
    assert.equal(directionForKey(key), direction);
  }
});

test('localization uses translations and falls back to English defaults with parameters', () => {
  const translated = localizeText(
    (key, options) => `${key}:${String(options?.name)}`,
    'DeckyErrorBoundary.test',
    'Default {{name}}',
    {
      name: 'Plugin',
    },
  );
  assert.equal(translated, 'DeckyErrorBoundary.test:Plugin');

  assert.equal(
    localizeText(undefined, 'DeckyErrorBoundary.test', 'Default {{name}}', {
      name: 'Plugin',
    }),
    'Default Plugin',
  );
  assert.equal(localizeText(undefined, 'DeckyErrorBoundary.test', 'Default {{missing}}'), 'Default {{missing}}');

  const failures: Array<() => unknown> = [
    () => {
      throw new Error('not initialized');
    },
    () => '',
    () => 'DeckyErrorBoundary.test',
    () => 42,
    () => null,
  ];
  for (const translate of failures) {
    assert.equal(
      localizeText(translate, 'DeckyErrorBoundary.test', 'Fallback {{name}}', {
        name: 'Plugin',
      }),
      'Fallback Plugin',
    );
  }
});
