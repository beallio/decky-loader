// Fork: append newly imported plugins at the end, like the backend install reconcile.
export function reconcilePluginOrder(order: string[], names: string[]): string[] {
  const known = new Set(order);
  const appended: string[] = [];
  for (const name of names) {
    if (known.has(name)) continue;
    known.add(name);
    appended.push(name);
  }
  return appended.length > 0 ? [...order, ...appended] : order;
}
