import assert from 'node:assert/strict';
import test from 'node:test';

import type { SortOptions } from '../../frontend/src/components/modals/filepicker/i18n/TSortOptions.tsx';
import {
  firstPage,
  hasMorePages,
  pickerReducer,
  pickerSelection,
  type PickerState,
} from '../../frontend/src/components/modals/filepicker/pickerState.ts';

const query = { path: '/zips', sort: 'name_desc' as SortOptions, max: 1000, showHidden: false, selectedExts: ['zip'] };
const files = Array.from({ length: 1012 }, (_, i) => {
  const name = `${String(i + 1).padStart(4, '0')}.zip`;
  return { name, realpath: `/zips/${name}`, isdir: false, ishidden: false, size: 10, modified: 0, created: 0 };
});

function load(request: PickerState, entries = files.slice(0, 1000), total = files.length) {
  const listing = { files: entries, realpath: request.query.path, total };
  return pickerReducer(request, { type: 'loaded', request, listing });
}

test('Show more appends the last 12 once and keeps the first 1000 while waiting', () => {
  const first = load(firstPage(query));
  assert.ok(hasMorePages(first));
  const next = pickerReducer(first, { type: 'more' });
  assert.equal(next.page, 2);
  assert.deepEqual(next.listing?.files, files.slice(0, 1000));
  assert.equal(pickerReducer(next, { type: 'more' }), next);
  const last = load(next, files.slice(1000));
  assert.deepEqual(last.listing?.files, files);
  assert.ok(!hasMorePages(last));
  assert.equal(pickerReducer(last, { type: 'more' }), last);
  assert.deepEqual(load(next, files.slice(999)).listing?.files, files);
});

test('changing folders, sort, hidden files or extensions clears old rows and starts at page one', () => {
  const second = pickerReducer(load(firstPage(query)), { type: 'more' });
  for (const change of [
    { path: '/other' },
    { sort: 'name_asc' as SortOptions },
    { showHidden: true },
    { selectedExts: ['txt'] },
  ]) {
    const reset = pickerReducer(second, { type: 'change', query: change });
    assert.equal(reset.page, 1);
    assert.deepEqual(reset.query, { ...query, ...change });
    assert.equal(reset.listing, undefined);
    const current = load(reset, [files[1]], 1);
    const delayed = { files: files.slice(1000), realpath: '/zips', total: files.length };
    assert.equal(pickerReducer(current, { type: 'loaded', request: second, listing: delayed }), current);
    assert.equal(pickerReducer(current, { type: 'failed', request: second, error: new Error('late') }), current);
    assert.deepEqual(current.listing?.files, [files[1]]);
  }
});

test('a PyError clears the listing and folder action, and navigation recovers', () => {
  const request = pickerReducer(load(firstPage(query)), { type: 'more' });
  for (const [message, kind] of [
    ['[Errno 13] Permission denied', 'denied'],
    ['[Errno 2] No such file or directory', 'missing'],
    ['[WinError 3] Path not found', 'missing'],
    ['I/O failure', 'unknown'],
  ]) {
    const error = { name: 'Python Exception', message };
    const failed = pickerReducer(request, { type: 'failed', request, error });
    assert.deepEqual(failed.error, { kind, message });
    assert.equal(failed.listing, undefined);
    assert.equal(pickerSelection(false, failed.listing), undefined);
    const back = pickerReducer(failed, { type: 'change', query: { path: '/home' } });
    const recovered = load(back, [], 0);
    assert.equal(recovered.error, undefined);
    assert.deepEqual(pickerSelection(false, recovered.listing), { path: '/home', realpath: '/home' });
  }
});

test('FILE submits only a file row; FOLDER submits the current directory', () => {
  const listing = { realpath: '/', files, total: files.length };
  const directory = { ...files[0], isdir: true };
  assert.equal(pickerSelection(true, listing), undefined);
  assert.equal(pickerSelection(true, listing, directory), undefined);
  assert.deepEqual(pickerSelection(true, listing, files[0]), { path: '/0001.zip', realpath: '/zips/0001.zip' });
  assert.equal(pickerSelection(false, listing, directory), undefined);
  assert.equal(pickerSelection(false, listing, files[0]), undefined);
  assert.deepEqual(pickerSelection(false, listing), { path: '/', realpath: '/' });
});
