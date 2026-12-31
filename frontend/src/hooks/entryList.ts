/** Fork: build a list from a map, and build it again when an entry changed, not only when the count changed. */
export function createEntryList<V, E>(build: (value: V, key: string) => E): (entries: Map<string, V>) => E[] {
  let values: V[] = [];
  let list: E[] = [];
  return (entries) => {
    const next = [...entries.values()];
    if (next.length !== values.length || next.some((value, index) => value !== values[index])) {
      values = next;
      list = Array.from(entries, ([key, value]) => build(value, key));
    }
    return list;
  };
}
