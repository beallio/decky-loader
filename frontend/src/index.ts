// Sets up DFL, then loads start.ts which starts up the loader
// Runs before window.DFL exists; do not statically import modules shared with other chunks or
// Rollup will export them from index.js and cause downstream chunks to re-import ./index.js
// without CEF's ?v=<version> query string.
import type { FrontendBootHost } from './bootGuard';
import { findReactModules, runFrontendBoot } from './bootGuard';
import { createSafeFakeRenderComponent } from './safeFakeRenderComponent';

declare global {
  interface Window extends FrontendBootHost {
    _deckyModuleResolverInternals: {
      scopes: Map<number, unknown>;
      scopedObjects: Map<number, unknown>;
    };
    DFLModules: unknown;
    __deckyReportBootFailure?: (message: string) => void;
  }
}

interface SteamAppInitialization {
  BFinishedInitBeforeLogin?: () => boolean;
  BFinishedInitStageOne?: () => boolean;
}

const isSteamAppInitialized = () => {
  const app = window.App as unknown as SteamAppInitialization | undefined;
  return app?.BFinishedInitBeforeLogin?.() ?? app?.BFinishedInitStageOne?.() ?? false;
};

async function waitForSteamApp() {
  while (!isSteamAppInitialized()) {
    await new Promise((r) => setTimeout(r, 16)); // Can't use DFL sleep here.
  }
}

// Fork: report failures even when loading React or the UI library itself fails.
let stage = 'authentication';
runFrontendBoot(window, async () => {
  console.debug('[Decky:Boot] Frontend init');

  console.debug('[Decky:Boot] Authenticating and connecting to Decky backend...');
  const [authToken, { WSRouter }] = await Promise.all([
    fetch('http://127.0.0.1:1337/auth/token').then((r) => {
      if (!r.ok) throw new Error(`Fetching auth token failed: HTTP ${r.status}`);
      return r.text();
    }),
    import('./wsrouter'),
  ]);
  window.deckyAuthToken = authToken;
  stage = 'backend connection';
  const ws = (window.DeckyBackend = new WSRouter());
  await ws.connect();

  // The ES module build loads library.js as a module; Steam Stable loads it as a classic script.
  const IS_ESM_CLIENT = !!document.querySelector('script[type=module][src*="library.js"]');

  // Overlap fetching the module-system chunk with waiting for SteamApp init.
  stage = 'Steam initialization';
  console.time('[Decky:Boot] Waiting for SteamApp init stage 1 to finish...');
  const [DFLModules] = await Promise.all([
    IS_ESM_CLIENT ? import('@decky/ui-v5/dist/module-system') : null,
    waitForSteamApp(),
  ]);

  console.timeEnd('[Decky:Boot] Waiting for SteamApp init stage 1 to finish...');

  console.debug(`[Decky:Boot] Steam client: ${IS_ESM_CLIENT ? 'ES modules' : 'Webpack (Stable compatibility)'}`);

  if (!DFLModules) {
    stage = 'Webpack React and JSX discovery';
    if (!window.SP_REACT || !window.SP_JSX) {
      const webpack = await import('@decky/ui-legacy/dist/webpack');
      Object.assign(window, findReactModules(webpack.findModule));
    }
  } else {
    stage = 'ES module discovery';
    console.debug('[Decky:Boot] Setting up Module System & React globals...');

    let moduleId = 0;
    const int = (window._deckyModuleResolverInternals = {
      scopes: new Map<number, unknown>(),
      scopedObjects: new Map<number, unknown>(),
    });
    const resolveThroughBackend = ws.callable<[objectKey: number]>('instrumentation/resolve_scope');
    async function resolveModuleScope(objectFromScope: object, moduleForDebug?: string) {
      let ret: unknown;
      const id = ++moduleId;
      try {
        int.scopedObjects.set(id, objectFromScope);
        await resolveThroughBackend(id);
        ret = int.scopes.get(id);
      } catch (e) {
        console.debug(`[Decky:Instrumentation] Scope resolution failed for module ${moduleForDebug}`, e);
      } finally {
        int.scopes.delete(id);
        int.scopedObjects.delete(id);
      }
      return ret;
    }

    await DFLModules.initModules(resolveModuleScope);
    window.DFLModules = DFLModules;
    stage = 'ES module React and JSX discovery';
    Object.assign(window, findReactModules(DFLModules.findModule));
  }

  stage = '@decky/ui initialization';
  const [{ EResult, EUIComposition }] = await Promise.all([
    import('@decky/ui-v5/dist/globals/steam-client/shared'),
    IS_ESM_CLIENT
      ? import('@decky/ui-v5').then((ui) => (window.DFL = ui))
      : import('./stable/boot').then(({ bootStable }) => bootStable()),
  ]);

  // Fork: plugins built against 4.15.1 read these from window.DFL, but neither 4.16.4 nor 5.x exports
  // them from the package root. The namespace is sealed with live bindings, so the aliases go on an
  // object that inherits from it.
  const { QuickAccessTab } = window.DFL as { QuickAccessTab: { Soundtrack: number } };
  const compatAliases = Object.getOwnPropertyDescriptors({
    EResult,
    EUIComposition,
    // 4.16.4 renamed the soundtrack tab; 4.15.1 plugins still use Music.
    QuickAccessTab: { ...QuickAccessTab, Music: QuickAccessTab.Soundtrack },
    // Fork: isolate React's active dispatcher (React 19 H / React 18 ReactCurrentDispatcher)
    // and always restore stubs in finally so fakeRenderComponent cannot corrupt a live render.
    fakeRenderComponent: createSafeFakeRenderComponent(window.DFL as Record<string, unknown>),
  });
  window.DFL = Object.create(window.DFL, compatAliases) as unknown as typeof window.DFL;

  stage = 'loader startup';
  console.debug('[Decky:Boot] Starting Decky!');
  await (await import('./start')).start();
}).catch(async (error) => {
  let build: number | string = 'unknown';
  try {
    build = (await SteamClient.System.GetSystemInfo()).nSteamVersion;
  } catch {
    // SteamClient may itself be unavailable during early startup.
  }
  const message = `[Decky:Boot] Failed during ${stage} (Steam build ${build}): ${error}`;
  console.error(message, error);
  window.__deckyReportBootFailure?.(message);
});
