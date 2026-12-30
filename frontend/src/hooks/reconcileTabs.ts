import type { Tab, TabData } from '../components/DeckyQAMState';

type RenderedTab = TabData & { qAMVisibilitySetter?: (visible: boolean) => void };

// Fork: Steam reuses the array, and the visibility provider holds the original tab object.
export function reconcileTabs(
  current: RenderedTab[],
  registered: Tab[],
  visible: boolean,
  createTab: (tab: Tab) => TabData,
) {
  const existing = new Map<number, RenderedTab>();
  for (const tab of current) {
    if (tab?.decky && !existing.has(tab.key)) existing.set(tab.key, tab);
  }

  const seen = new Set<number>();
  let index = 0;
  for (const entry of registered) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const tab: RenderedTab = existing.get(entry.id) ?? createTab(entry);
    if (tab.qAMVisibilitySetter) tab.qAMVisibilitySetter(visible);
    else tab.initialVisibility = visible;

    while (index < current.length && !current[index]?.decky) index++;
    if (current[index] !== tab) current[index] = tab;
    index++;
  }
  for (let i = current.length - 1; i >= index; i--) {
    if (current[i]?.decky) current.splice(i, 1);
  }
}
