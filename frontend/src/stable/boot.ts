// Stable: Steam Stable still runs Webpack, so the loader boots @decky/ui 4.x from it and shims the
// 5.x names the loader reads. Delete src/stable/ once Steam Stable ships ES modules.

export async function bootStable(): Promise<void> {
  // Fork: index.ts has already checked the same React and JSX globals as on ES modules.
  console.debug('[Decky:Boot] Setting up @decky/ui...');
  const legacy = await import('@decky/ui-legacy');
  const shims = Object.getOwnPropertyDescriptors({
    // 4.x has no module scopes, so the 5.x names map onto the Webpack module cache.
    findVar: legacy.findModuleExport,
    findModuleScopeByVar: legacy.findModuleByExport,
    findScopeDetailsByVar: legacy.findModuleDetailsByExport,
    findScope: legacy.findModule,
    createScopeMapping: legacy.createModuleMapping,
    IconsModule: legacy.findModuleExport((e) => e?.ABXYButton && e?.VR) || legacy.IconsModule,
    // Same shape as 5.x createVarMapping, over Webpack export values instead of module scopes.
    createVarMapping(filter: (variable: unknown) => boolean) {
      const mapping = new Map<string, unknown>();
      for (const [id, mod] of legacy.modules) {
        for (const key in mod) {
          try {
            if (filter(mod[key])) mapping.set(`${id}#.${key}`, mod[key]);
          } catch (e) {
            console.debug('[Decky:Modules] Var mapping error', e);
          }
        }
      }
      return mapping;
    },
    get moduleScopes() {
      return legacy.modules;
    },
    processedModules: [],
    toastClasses: legacy.findClassModule((m) => m.ShortTemplate && m.StandardTemplateContainer) ?? {},
    tabsClasses: legacy.findClassModule((m) => m.TabCount && m.TabTitle) ?? {},
  });
  // The namespace holds live bindings (e.g. modules), so inherit from it instead of copying it.
  // Object.create is untyped and window.DFL is `any` in start.tsx.
  window.DFL = Object.create(legacy, shims) as unknown as typeof window.DFL;
}
