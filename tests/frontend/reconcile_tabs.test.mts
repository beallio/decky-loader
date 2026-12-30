import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reconcileTabs } from '../../frontend/src/hooks/reconcileTabs.ts';

const register = (id: number) => ({ id, title: null, icon: `icon ${id}`, content: `panel ${id}` });
const render = ({ id, title, icon, content }: ReturnType<typeof register>) => ({
  key: id,
  title,
  tab: icon,
  panel: content,
  decky: true,
});

test('reused QAM keeps the same tab and its visibility setter across additions and removals', () => {
  const native = Array.from({ length: 6 }, (_, key) => ({ key, panel: null, title: null, tab: null }));
  const visibility: boolean[] = [];
  const loader = { ...render(register(999)), qAMVisibilitySetter: (visible: boolean) => visibility.push(visible) };
  const current: Parameters<typeof reconcileTabs>[0] = [...native, loader];
  const tabs = [register(999), register(9901)];
  for (const visible of [true, false, true, false, true, false]) {
    reconcileTabs(current, tabs, visible, render);
    assert.equal(current.length, 8);
    assert.equal(current[6], loader);
    assert.equal(current[7].key, 9901);
    assert.equal(current[7].initialVisibility, visible);
  }
  reconcileTabs(current, [tabs[0]], true, render);
  assert.deepEqual(current, [...native, loader]);
  assert.deepEqual(visibility, [true, false, true, false, true, false, true]);
});

test('same-count replacement changes icon and panel without replacing surviving tabs', () => {
  const keep = render(register(999));
  const current = [render(register(9901)), keep];
  reconcileTabs(current, [register(999), register(9902)], true, render);
  assert.equal(current[0], keep);
  assert.equal(current[1].tab, 'icon 9902');
  assert.equal(current[1].panel, 'panel 9902');
});

test('stale and duplicate entries are removed without touching native tabs, even on ID collision', () => {
  const native = { key: 999, tab: null, title: null, panel: null };
  const another = { ...native, key: 1 };
  const first = render(register(999));
  const current = [native, first, another, render(register(999)), render(register(9901))];
  reconcileTabs(current, [register(999), register(999)], false, render);
  assert.equal(current.length, 3);
  assert.equal(current[0], native);
  assert.equal(current[1], first);
  assert.equal(current[2], another);
  reconcileTabs(current, [], true, render);
  assert.deepEqual(current, [native, another]);
});
