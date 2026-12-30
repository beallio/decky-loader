import type { StorePluginVersion } from './store';
import type { MergedStorePlugin } from './storeSources';

export interface StoreLookup {
  plugins: MergedStorePlugin[];
  failed: string[];
  stale: unknown[];
}

export type ReinstallLookup = { version: StorePluginVersion } | { error: 'not_found' | 'store_unavailable' };

export function findInstalledVersion(
  { plugins, failed, stale }: StoreLookup,
  name: string,
  currentVersion?: string,
): ReinstallLookup {
  const version = plugins
    .find((plugin) => plugin.name === name)
    ?.versions?.find((version) => version.name === currentVersion);
  if (version) return { version };
  return { error: failed.length > 0 || stale.length > 0 ? 'store_unavailable' : 'not_found' };
}
