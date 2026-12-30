interface ToggleState {
  value: boolean;
  pending: boolean;
  error?: 'read' | 'save';
}

export function createToggleSetting(
  read: () => Promise<boolean>,
  write: (value: boolean) => Promise<void>,
  apply?: (value: boolean) => void,
) {
  let state: ToggleState = { value: false, pending: true };
  const listeners = new Set<() => void>();
  let generation = 0;
  let saved = false;
  let applied: boolean | undefined;
  let queue = Promise.resolve();

  function publish(next: ToggleState) {
    state = next;
    for (const notify of listeners) notify();
  }

  function update(value?: boolean) {
    const current = ++generation;
    // Steam's switch flips itself and only follows a changed value, so show the request, then the result.
    publish({ value: value ?? state.value, pending: true });
    // Serialize writes on disk too, including when Settings reopens during a save.
    queue = queue.then(async () => {
      let error: ToggleState['error'];
      try {
        if (value === undefined) {
          saved = Boolean(await read());
        } else {
          await write(value);
          saved = value;
        }
      } catch {
        error = value === undefined ? 'read' : 'save';
      }
      if (current !== generation) return;
      if (saved !== applied) apply?.((applied = saved));
      publish({ value: saved, pending: false, error });
    });
    return queue;
  }

  return {
    getSnapshot: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    load: () => update(),
    save: (value: boolean) => update(value),
    invalidate() {
      generation++;
    },
  };
}
