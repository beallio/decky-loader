// Run with: node --test 'tests/frontend/*.test.mts'
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';

import { openCancellableFilePicker } from '../../frontend/src/cancellablePicker.ts';

const abortListeners = (signal: AbortSignal) => getEventListeners(signal, 'abort').length;

const abortError = (error: any) => error?.name === 'AbortError';

function fakeHandle() {
  let close!: () => void;
  const ClosedPromise = new Promise<void>((resolve) => {
    close = resolve;
  });
  return {
    closes: 0,
    Close() {
      this.closes += 1;
      close();
    },
    ClosedPromise,
  };
}

function openPicker(signal?: AbortSignal, handle = fakeHandle()) {
  let submit!: (value: any) => void;
  let cancel!: () => void;
  const promise = openCancellableFilePicker(signal, (onSubmit, onCancel) => {
    submit = onSubmit;
    cancel = onCancel;
    return handle;
  });
  return {
    promise,
    submit: (value: any) => submit(value),
    cancel: () => cancel(),
    handle,
  };
}

test('a picker without a signal resolves the selection as before', async () => {
  const { promise, submit, handle } = openPicker();
  const selected = {
    path: '/home/deck/game.sh',
    realpath: '/home/deck/game.sh',
  };

  submit(selected);

  assert.deepEqual(await promise, selected);
  assert.equal(handle.closes, 0);
});

test('selecting a file resolves and removes the abort listener', async () => {
  const controller = new AbortController();
  const { promise, submit, handle } = openPicker(controller.signal);
  const selected = {
    path: '/home/deck/game.sh',
    realpath: '/home/deck/game.sh',
  };

  submit(selected);

  assert.deepEqual(await promise, selected);
  assert.equal(abortListeners(controller.signal), 0);
  controller.abort();
  assert.equal(handle.closes, 0);
});

test('Cancel rejects with User canceled and a later abort does not close the picker', async () => {
  const controller = new AbortController();
  const { promise, cancel, handle } = openPicker(controller.signal);

  cancel();

  await assert.rejects(promise, (error) => error === 'User canceled');
  assert.equal(abortListeners(controller.signal), 0);
  controller.abort();
  assert.equal(handle.closes, 0);
});

test('an already aborted signal rejects without opening the picker', async () => {
  const controller = new AbortController();
  controller.abort();
  let opened = 0;

  const promise = openCancellableFilePicker(controller.signal, () => {
    opened += 1;
    return fakeHandle();
  });

  await assert.rejects(promise, abortError);
  assert.equal(opened, 0);
  assert.equal(abortListeners(controller.signal), 0);
});

test('aborting while open closes only that picker and removes the abort listener', async () => {
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = openPicker(firstController.signal);
  const second = openPicker(secondController.signal);

  firstController.abort();

  await assert.rejects(first.promise, abortError);
  assert.equal(first.handle.closes, 1);
  assert.equal(second.handle.closes, 0);
  assert.equal(abortListeners(firstController.signal), 0);

  secondController.abort();
  await assert.rejects(second.promise, abortError);
  assert.equal(second.handle.closes, 1);
});

test('closing the picker itself removes the abort listener and a later abort does not close it again', async () => {
  const controller = new AbortController();
  const { handle, promise } = openPicker(controller.signal);

  handle.Close();
  await assert.rejects(promise, (error) => error === 'User canceled');

  assert.equal(abortListeners(controller.signal), 0);
  controller.abort();
  assert.equal(handle.closes, 1);
});

test('an abort raised while the picker is being opened closes it once and rejects', async () => {
  const controller = new AbortController();
  const handle = fakeHandle();
  let opened = 0;

  const promise = openCancellableFilePicker(controller.signal, () => {
    opened += 1;
    controller.abort();
    return handle;
  });

  await assert.rejects(promise, abortError);
  assert.equal(opened, 1);
  assert.equal(handle.closes, 1);
  assert.equal(abortListeners(controller.signal), 0);
});

test('selection settled during opening is not closed by a later synchronous abort', async () => {
  const controller = new AbortController();
  const handle = fakeHandle();
  const file = { path: '/home/deck/file.json', realpath: '/home/deck/file.json' };
  const promise = openCancellableFilePicker(controller.signal, (submit) => {
    submit(file);
    controller.abort();
    return handle;
  });

  assert.deepEqual(await promise, file);
  assert.equal(handle.closes, 0);
  assert.equal(abortListeners(controller.signal), 0);
});

test('a picker that fails to open rejects and removes the abort listener', async () => {
  const controller = new AbortController();

  const promise = openCancellableFilePicker(controller.signal, () => {
    throw new Error('no modal');
  });

  await assert.rejects(promise, /no modal/);
  assert.equal(abortListeners(controller.signal), 0);
});
