// Run with: node --test 'tests/frontend/*.test.mts'
import assert from 'node:assert/strict';
import test from 'node:test';

import { createToggleSetting } from '../../frontend/src/toggleSetting.ts';

for (const initial of [false, true]) {
  test(`failed ${initial ? 'Off' : 'On'} leaves the saved switch and controller unchanged until retry`, async () => {
    let disk = initial;
    let writable = false;
    const applied: boolean[] = [];
    const toggle = createToggleSetting(
      async () => disk,
      async (value) => {
        if (!writable) throw new Error('Read-only');
        disk = value;
      },
      (value) => applied.push(value),
    );
    const read = toggle.load();
    assert.equal(toggle.getSnapshot().pending, true);
    await read;
    const save = toggle.save(!initial);
    // The value must change and change back, or Steam's own switch keeps the pressed look.
    assert.deepEqual(toggle.getSnapshot(), { value: !initial, pending: true });
    assert.deepEqual(applied, [initial]);
    await save;
    assert.deepEqual(toggle.getSnapshot(), { value: initial, pending: false, error: 'save' });
    assert.equal(disk, initial);
    assert.deepEqual(applied, [initial]);

    writable = true;
    await toggle.save(!initial);
    assert.equal(toggle.getSnapshot().value, !initial);
    assert.equal(toggle.getSnapshot().error, undefined);
    assert.equal(toggle.getSnapshot().pending, false);
    assert.equal(disk, !initial);
    assert.deepEqual(applied, [initial, !initial]);
  });
}

test('a failed initial read can be retried without overwriting the saved setting', async () => {
  let readable = false;
  const toggle = createToggleSetting(
    async () => {
      if (!readable) throw new Error('Not readable');
      return true;
    },
    async () => assert.fail('loading must not write'),
  );
  await toggle.load();
  assert.equal(toggle.getSnapshot().error, 'read');
  assert.equal(toggle.getSnapshot().pending, false);
  readable = true;
  await toggle.load();
  assert.equal(toggle.getSnapshot().error, undefined);
  assert.equal(toggle.getSnapshot().value, true);
});

test('a delayed On cannot overwrite a newer Off or start the controller', async () => {
  const first = Promise.withResolvers<void>();
  let disk = false;
  const toggle = createToggleSetting(
    async () => disk,
    async (value) => {
      if (value) await first.promise;
      disk = value;
    },
    (value) => assert.equal(value, false),
  );
  await toggle.load();
  const on = toggle.save(true);
  const off = toggle.save(false);
  first.resolve();
  await Promise.all([on, off]);
  assert.equal(disk, false);
  assert.equal(toggle.getSnapshot().value, false);
  assert.equal(toggle.getSnapshot().pending, false);
});

test('when the last change fails the previous successful write is applied', async () => {
  const applied: boolean[] = [];
  const toggle = createToggleSetting(
    async () => false,
    async (value) => {
      if (!value) throw new Error('Read-only');
    },
    (value) => applied.push(value),
  );
  await toggle.load();
  await Promise.all([toggle.save(true), toggle.save(false)]);
  assert.deepEqual(toggle.getSnapshot(), { value: true, pending: false, error: 'save' });
  assert.deepEqual(applied, [false, true]);
});

test('deinit prevents a late load from starting the controller', async () => {
  const applied: boolean[] = [];
  const toggle = createToggleSetting(
    async () => true,
    async () => {},
    (value) => applied.push(value),
  );
  const load = toggle.load();
  toggle.invalidate();
  await load;
  assert.deepEqual(applied, []);
});
