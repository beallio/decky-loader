// Runs before window.DFL exists; imported only by src/index.ts so Rollup keeps it inside index.js.
import type { findModule as findSteamModule } from '@decky/ui-v5/dist/module-system';

export interface FrontendBootHost {
  __deckyFrontendBoot?: 'starting' | 'failed' | 'ready';
}

// Fork: even a failed boot may already own a router. Only a fresh context can try again.
export async function runFrontendBoot(host: FrontendBootHost, start: () => Promise<void>) {
  if (host.__deckyFrontendBoot) return;
  host.__deckyFrontendBoot = 'starting';
  try {
    await start();
    host.__deckyFrontendBoot = 'ready';
  } catch (error) {
    host.__deckyFrontendBoot = 'failed';
    throw error;
  }
}

export function findReactModules(findModule: typeof findSteamModule) {
  const react = findModule((m) => m.Component && m.PureComponent && m.useLayoutEffect);
  if (!react) throw new Error('Steam React module not found');

  const jsx = findModule((m) => m.jsx && (m.jsxs || Object.keys(m).length === 1));
  if (!jsx) throw new Error('Steam JSX module not found');

  const reactDOM =
    findModule((m) => m.createPortal && m.createRoot) ||
    findModule((m) => m.createPortal && m.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE);
  if (!reactDOM) throw new Error('Steam ReactDOM module not found');

  return {
    SP_REACT: react,
    SP_REACTDOM: reactDOM,
    SP_JSX: jsx.jsxs ? jsx : { jsx: jsx.jsx, jsxs: jsx.jsx, Fragment: react.Fragment },
  };
}
