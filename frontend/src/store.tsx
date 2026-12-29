import { DisabledPlugin, InstallType, Plugin, installPlugin, installPlugins } from './plugin';
import { comparePluginVersions } from './pluginVersions';
import {
  ListCache,
  MergedStorePlugin,
  SourceResult,
  StoreSettings,
  githubRepo,
  githubRepoPlugins,
  loadFromEachStore,
  loadWithCache,
  mergePluginLists,
  migrateStoreSettings,
  providerVersion,
  returnVersion,
  sanitizeStoreNames,
  storeSources,
  versionsFromPluginList,
  withoutPrereleases,
} from './storeSources';
import { getSetting, setSetting } from './utils/settings';

export enum SortOptions {
  name = 'name',
  date = 'date',
  updated = 'updated',
  downloads = 'downloads',
}

export enum SortDirections {
  ascending = 'asc',
  descending = 'desc',
}

export interface StorePluginVersion {
  name: string;
  hash: string;
  artifact: string | undefined | null;
  // Fork: the store that lists this version, and whether it is a pre-release store.
  store?: string;
  prerelease?: boolean;
  created?: string;
}

export type UpdateEndpointVersions = { [name: string]: [version: string, hash: string, artifact?: string] };

export interface StorePlugin {
  id: number;
  name: string;
  versions: StorePluginVersion[];
  author: string;
  description: string;
  tags: string[];
  image_url: string;
  created?: string;
  updated?: string;
  downloads?: number;
}

export interface PluginInstallRequest {
  plugin: string;
  selectedVer: StorePluginVersion;
  installType: InstallType;
}

// name: version
export type PluginUpdateMapping = Map<string, StorePluginVersion>;

// Fork: an ordered list of stores replaces the single 'store' / 'store-url' choice. Those old
// settings stay untouched, so going back to official Decky keeps the user's old store.
export async function getStoreSettings(): Promise<StoreSettings> {
  const [stores, prereleaseStores, includePrereleases, storeNames] = await Promise.all([
    getSetting<string[] | null>('store_urls', null),
    getSetting<string[]>('prerelease_store_urls', []),
    getSetting<boolean>('include_prereleases', false),
    getSetting<unknown>('store_names', {}),
  ]);
  if (Array.isArray(stores)) {
    return {
      stores,
      prereleaseStores,
      includePrereleases,
      storeNames: sanitizeStoreNames(storeNames),
    };
  }
  const [oldStore, oldUrl] = await Promise.all([getSetting('store', null), getSetting('store-url', null)]);
  const settings = migrateStoreSettings(oldStore, oldUrl);
  await saveStoreSettings(settings);
  return settings;
}

export async function saveStoreSettings(settings: StoreSettings) {
  // store_urls last: it marks the migration as done.
  await setSetting('prerelease_store_urls', settings.prereleaseStores);
  await setSetting('include_prereleases', settings.includePrereleases);
  await setSetting('store_names', sanitizeStoreNames(settings.storeNames));
  await setSetting('store_urls', settings.stores);
}

// Fork: store data goes through the backend's authenticated /fetch proxy. A browser fetch
// with X-Decky-Version needs a CORS preflight, which static hosts such as GitHub Pages refuse.
async function storeFetch(url: string, signal: AbortSignal): Promise<Response> {
  const currentVersion = await window.DeckyPluginLoader.getCurrentVersion();
  return window.DeckyPluginLoader.fetchNoCors(url, {
    method: 'GET',
    catalog: true,
    headers: {
      'X-Decky-Version': currentVersion,
    },
    excludedHeaders: [],
    signal,
  });
}

// Fork: the most one store may take per list (headers and body); a slower store counts as failed.
const STORE_TIMEOUT_MS = 20000;

async function fromEachStore<T>(load: (url: string, signal: AbortSignal) => Promise<T>): Promise<SourceResult<T>[]> {
  return loadFromEachStore(storeSources(await getStoreSettings()), load, STORE_TIMEOUT_MS);
}

async function fetchPluginList(storeURL: string, signal: AbortSignal): Promise<StorePlugin[]> {
  const repo = githubRepo(storeURL);
  if (repo) {
    // Fork: a GitHub repository as a store: plugin.json from its default branch, versions from its releases.
    const [info, releases] = await Promise.all([
      fetchJSON(`https://raw.githubusercontent.com/${repo}/HEAD/plugin.json`, signal),
      fetchJSON(`https://api.github.com/repos/${repo}/releases?per_page=100`, signal),
    ]);
    return githubRepoPlugins(info, releases);
  }
  const plugins = await fetchJSON(storeURL, signal);
  if (!Array.isArray(plugins)) throw new Error('the store did not return a plugin list');
  return plugins;
}

class StoreRequestError extends Error {
  constructor(public readonly status: number) {
    super(`Plugin store request failed (HTTP ${status})`);
    this.name = 'StoreRequestError';
  }
}

async function fetchJSON(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await storeFetch(url, signal);
  if (!response.ok) throw new StoreRequestError(response.status);
  return response.json();
}

// Fork: each store's plugin list is saved in localStorage for 6 hours (update checks stay live).
const CACHE_PREFIX = 'decky-store-cache:';

const savedLists: ListCache = {
  get(url) {
    try {
      const list = JSON.parse(localStorage.getItem(CACHE_PREFIX + url) ?? 'null');
      return list && typeof list.fetchedAt === 'number' && Array.isArray(list.plugins) ? list : null;
    } catch {
      return null;
    }
  },
  set(url, list) {
    try {
      localStorage.setItem(CACHE_PREFIX + url, JSON.stringify(list));
    } catch (e) {
      console.warn(`Could not save the plugin list of ${url}`, e);
    }
  },
};

/** The merged plugin list of all stores. `force` asks every store again instead of using saved lists. */
export async function getPluginList(
  force = false,
  onPreview?: (plugins: MergedStorePlugin[]) => void,
): Promise<{
  plugins: MergedStorePlugin[];
  failed: string[];
  stale: { url: string; fetchedAt: number }[];
  fetchedAt: number | null;
  /** A store answered 426: it refuses this Decky version. */
  updateRequired: boolean;
}> {
  const settings = await getStoreSettings();
  const sources = storeSources(settings);
  // Forget lists of stores that were removed from the settings. Storage errors only cost the clean-up.
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(CACHE_PREFIX) && !sources.some((source) => CACHE_PREFIX + source.url === key)) {
        localStorage.removeItem(key);
      }
    }
  } catch (e) {
    console.warn('Could not clean the saved plugin lists', e);
  }
  // Filter after reading the cache so changes to the pre-release setting apply to both lists.
  const merge = (lists: SourceResult<StorePlugin[]>[]) =>
    mergePluginLists(
      settings.includePrereleases
        ? lists
        : lists.map(({ source, value }) => ({ source, value: value && withoutPrereleases(value) })),
    );
  let updateRequired = false;
  const { results, stale, fetchedAt } = await loadWithCache(
    sources,
    (url, signal) =>
      fetchPluginList(url, signal).catch((e) => {
        if (e instanceof StoreRequestError && e.status === 426) updateRequired = true;
        throw e;
      }),
    STORE_TIMEOUT_MS,
    savedLists,
    Date.now(),
    force,
    onPreview && ((lists) => onPreview(merge(lists).plugins)),
  );
  return { ...merge(results), stale, fetchedAt, updateRequired };
}

/** Fork: the GitHub repository of each plugin in the saved store lists. Does not ask the stores. */
export async function savedStoreRepositories(): Promise<Record<string, string>> {
  const sources = storeSources(await getStoreSettings());
  const lists = sources.map((source) => ({ source, value: savedLists.get(source.url)?.plugins ?? null }));
  return Object.fromEntries(
    mergePluginLists(lists).plugins.flatMap(({ name, repoUrl }) => (repoUrl ? [[name, repoUrl]] : [])),
  );
}

/** Fork: the store version that replaces a plugin's pull request build. */
export async function latestStoreVersion(name: string) {
  const order = storeSources(await getStoreSettings()).map(({ url }) => url);
  return returnVersion(await getPluginList(), order, name);
}

async function fetchVersionList(storeURL: string, signal: AbortSignal): Promise<UpdateEndpointVersions> {
  // A GitHub repository has no /versions; its plugin list is small.
  if (!githubRepo(storeURL)) {
    try {
      const response = await storeFetch(storeURL + '/versions', signal);
      if (response.ok) {
        const versions = await response.json();
        if (versions && typeof versions === 'object' && !Array.isArray(versions)) return versions;
      }
    } catch (e) {
      console.debug(`Store version list of ${storeURL} unavailable, using the plugin list`, e);
    }
  }
  // Fork: a store that cannot answer <store URL>/versions (for example a single
  // plugins.json file) still gets update checks, from its full plugin list.
  const plugins = await fetchPluginList(storeURL, signal);
  const { includePrereleases } = await getStoreSettings();
  return versionsFromPluginList(includePrereleases ? plugins : withoutPrereleases(plugins));
}

export async function installFromURL(url: string) {
  const splitURL = url.replace(/\/+$/, '').split('/');
  const artifact = splitURL[splitURL.length - 1]?.replace(/\.zip$/i, '') || url;
  if (url.startsWith('file://')) {
    await installPlugin(url, artifact);
    return;
  }
  const promptPromise = DeckyPluginLoader.consumeNextInstallPrompt();
  try {
    await installPlugin(url, artifact);
  } catch (e) {
    DeckyPluginLoader.clearPendingDirectInstall();
    throw e;
  }
  const requestId = await promptPromise;
  await DeckyBackend.call<[string]>('utilities/confirm_plugin_install', requestId);
}

export async function requestPluginInstall(plugin: string, selectedVer: StorePluginVersion, installType: InstallType) {
  const artifactUrl = selectedVer.artifact ?? pluginUrl(selectedVer.hash);
  await installPlugin(
    artifactUrl,
    plugin,
    selectedVer.name,
    selectedVer.hash,
    installType,
    countingStore(selectedVer.store),
  );
}

export async function requestMultiplePluginInstalls(requests: PluginInstallRequest[]) {
  await installPlugins(
    requests.map(({ plugin, installType, selectedVer }) => ({
      name: plugin,
      artifact: selectedVer.artifact ?? pluginUrl(selectedVer.hash),
      version: selectedVer.name,
      hash: selectedVer.hash,
      install_type: installType,
      store_url: countingStore(selectedVer.store),
    })),
  );
}

// Fork: a GitHub repository has no install counter.
function countingStore(store: string | undefined): string | undefined {
  return store && !githubRepo(store) ? store : undefined;
}

export async function checkForPluginUpdatesWithStatus(
  plugins: (Plugin | DisabledPlugin)[],
): Promise<{ updates: PluginUpdateMapping; complete: boolean }> {
  const serverData = await fromEachStore(fetchVersionList);
  const updateMap = new Map<string, StorePluginVersion>();
  for (let plugin of plugins) {
    // Fork: only the store that provides the plugin offers updates for it.
    const remotePlugin = providerVersion(serverData, plugin.name);
    //FIXME: Ugly hack since plugin.version might be null during evaluation,
    //so this will set the older version possible
    const curVer = plugin.version ? plugin.version : '0.0.0';

    if (remotePlugin && plugin.version != remotePlugin.name) {
      const order = comparePluginVersions(remotePlugin.name, curVer);
      if (order !== null && order > 0) updateMap.set(plugin.name, remotePlugin);
    }
  }
  const complete = serverData.length > 0 && serverData.every((entry) => entry.value !== null);
  return { updates: updateMap, complete };
}

export async function checkForPluginUpdates(plugins: (Plugin | DisabledPlugin)[]): Promise<PluginUpdateMapping> {
  return (await checkForPluginUpdatesWithStatus(plugins)).updates;
}

function pluginUrl(hash: string) {
  return `https://cdn.tzatzikiweeb.moe/file/steam-deck-homebrew/versions/${hash}.zip`;
}
