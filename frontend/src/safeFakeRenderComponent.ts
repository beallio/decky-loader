// Runs during boot before start.ts; imported only by src/index.ts so Rollup keeps it inside index.js.

export interface FakeRenderDflLike {
  applyHookStubs?: (customHooks?: Record<string, unknown>) => unknown;
  removeHookStubs?: () => void;
  fakeRenderComponent?: (fun: (hooks: unknown) => unknown, customHooks?: Record<string, unknown>) => unknown;
}

interface DispatcherHolder {
  get: () => unknown;
  set: (value: unknown) => void;
}

interface ReactHostLike {
  SP_REACT?: unknown;
}

const getActiveReactDispatcherHolder = (host: ReactHostLike): DispatcherHolder | null => {
  const react = host.SP_REACT as Record<string, unknown> | undefined;
  if (!react || typeof react !== 'object') return null;

  const modern = react.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE as
    | Record<string, unknown>
    | undefined;
  if (modern && typeof modern === 'object' && 'H' in modern) {
    return {
      get: () => modern.H,
      set: (value) => {
        modern.H = value;
      },
    };
  }

  const legacy = react.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED as
    | { ReactCurrentDispatcher?: { current?: unknown } }
    | undefined;
  const currentDispatcher = legacy?.ReactCurrentDispatcher;
  if (currentDispatcher && typeof currentDispatcher === 'object' && 'current' in currentDispatcher) {
    return {
      get: () => currentDispatcher.current,
      set: (value) => {
        currentDispatcher.current = value;
      },
    };
  }

  return null;
};

/**
 * Wraps @decky/ui's fakeRenderComponent so plugins calling it during an active React render
 * (or when the probed component throws) cannot corrupt React's live hook dispatcher.
 *
 * Upstream @decky/ui caches React's idle dispatcher once at boot (INTERNAL_HOOKS) and calls
 * fun(hooks) without try/finally. On React 19 (Steam Stable/Beta), calling fakeRenderComponent
 * during render mutates the idle dispatcher while leaving the active render dispatcher (H)
 * untouched, causing hooks inside fun() to attach to the outer component's fiber.
 */
export function createSafeFakeRenderComponent(
  dfl: FakeRenderDflLike,
  host: ReactHostLike = globalThis as ReactHostLike,
): (fun: (hooks: unknown) => unknown, customHooks?: Record<string, unknown>) => unknown {
  return function safeFakeRenderComponent(fun, customHooks) {
    if (typeof dfl.applyHookStubs !== 'function' || typeof dfl.removeHookStubs !== 'function') {
      if (typeof dfl.fakeRenderComponent === 'function') {
        return dfl.fakeRenderComponent(fun, customHooks);
      }
      return fun({});
    }

    const hooks = dfl.applyHookStubs(customHooks);
    const dispatcher = getActiveReactDispatcherHolder(host);
    const previous = dispatcher ? dispatcher.get() : undefined;
    const shouldSwap = Boolean(dispatcher && hooks && typeof hooks === 'object' && previous !== hooks);
    if (shouldSwap) dispatcher!.set(hooks);

    try {
      return fun(hooks);
    } finally {
      if (shouldSwap) dispatcher!.set(previous);
      dfl.removeHookStubs();
    }
  };
}
