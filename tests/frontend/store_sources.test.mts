// Run with: node --test 'tests/frontend/*.test.mts'
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EXTENDED_STORE,
  EXTENDED_TESTING_STORE,
  MAX_STORE_NAME_LENGTH,
  NO_STORE_FILTERS,
  OFFICIAL_STORE,
  OFFICIAL_TESTING_STORE,
  STORE_CACHE_MS,
  createUpdateCheckDeduplicator,
  filterStorePlugins,
  githubRepo,
  githubRepoPlugins,
  githubRepoUrl,
  loadFromEachStore,
  loadWithCache,
  mergePluginLists,
  migrateStoreSettings,
  providerVersion,
  restoreStoreView,
  returnVersion,
  sanitizeStoreNames,
  sortStorePlugins,
  storeLabel,
  storeResultState,
  storeURLError,
  tagGroups,
  updateStoreNames,
  validateStorePlugins,
  validatedStorePlugins,
  versionsFromPluginList,
  withoutPrereleases,
} from '../../frontend/src/storeSources.ts';
import { cardScrollDelta } from '../../frontend/src/components/store/cardScroll.ts';

const official = { url: OFFICIAL_STORE, prerelease: false };
const testing = { url: OFFICIAL_TESTING_STORE, prerelease: true };

const plugin = (name: string, ...versions: string[]) => ({
  id: 1,
  name,
  author: 'a',
  description: '',
  tags: [],
  image_url: '',
  versions: versions.map((version) => ({ name: version, hash: `${name}-${version}`, artifact: null })),
});

const digest = (char: string) => `sha256:${char.repeat(64)}`;
const ghRelease = (tag: string, published: string, assets: object[], extra: object = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: published,
  assets,
  ...extra,
});
const ghZip = (char: string, downloads = 1) => ({
  name: 'Plugin.zip',
  digest: digest(char),
  browser_download_url: `https://github.com/o/r/releases/download/${char}/Plugin.zip`,
  download_count: downloads,
});

test('only a GitHub repository page is a repository store', () => {
  assert.equal(githubRepo('https://github.com/owner/repo'), 'owner/repo');
  assert.equal(githubRepo('https://github.com/owner/my.repo.git/'), 'owner/my.repo');
  assert.equal(githubRepo('https://github.com/owner/repo/releases'), null);
  assert.equal(githubRepo('http://github.com/owner/repo'), null);
  assert.equal(githubRepo(OFFICIAL_STORE), null);
});

test('a repository store lists published releases that have a .zip with a SHA-256 digest', () => {
  const info = { name: 'Plugin', author: 'me', flags: ['root'], publish: { tags: ['tools'], description: 'd', image: 'i' } };
  const releases = [
    ghRelease('v2.0.0-pre', '2026-03-01T00:00:00Z', [ghZip('c')], { prerelease: true }),
    ghRelease('v1.2.0', '2026-02-01T00:00:00Z', [ghZip('b', 5)]),
    ghRelease('v1.1.0', '2026-01-15T00:00:00Z', [{ ...ghZip('x'), digest: null }]),
    ghRelease('v1.0.5', '2026-01-10T00:00:00Z', [ghZip('d')], { draft: true }),
    ghRelease('1.0.0', '2026-01-01T00:00:00Z', [{ name: 'notes.txt' }, ghZip('a', 2)]),
  ];
  const [plugin] = githubRepoPlugins(info, releases);
  assert.deepEqual(
    plugin.versions.map(({ name, hash, prerelease }) => [name, hash[0], prerelease]),
    [
      ['2.0.0-pre', 'c', true],
      ['1.2.0', 'b', false],
      ['1.0.0', 'a', false],
    ],
  );
  assert.deepEqual(plugin.tags, ['tools', 'root']);
  assert.equal(plugin.downloads, 8);
  assert.equal(plugin.created, '2026-01-01T00:00:00Z');
  assert.equal(plugin.updated, '2026-03-01T00:00:00Z');
  assert.equal(githubRepoUrl(plugin.versions[0].artifact), 'https://github.com/o/r');

  // Without "Include pre-releases": the pre-release goes, and the update date follows the newest kept version.
  const [stable] = withoutPrereleases([plugin]);
  assert.deepEqual(
    stable.versions.map(({ name }) => name),
    ['1.2.0', '1.0.0'],
  );
  assert.equal(stable.updated, '2026-02-01T00:00:00Z');
  const onlyPre = githubRepoPlugins(info, [releases[0]]);
  assert.equal(onlyPre.length, 1);
  assert.deepEqual(withoutPrereleases(onlyPre), []);

  // With it: the merged list keeps the mark, so the version list labels it as a pre-release.
  const repo = { url: 'https://github.com/o/r', prerelease: false };
  const merged = mergePluginLists([{ source: repo, value: [plugin] }]).plugins[0];
  assert.deepEqual(
    merged.versions.map(({ prerelease }) => prerelease),
    [true, false, false],
  );
});

test('a release with several .zip files is left out, in any asset order', () => {
  const debug = { ...ghZip('e'), name: 'Plugin-debug.zip' };
  for (const assets of [
    [ghZip('a'), debug],
    [debug, ghZip('a')],
  ]) {
    assert.deepEqual(githubRepoPlugins({ name: 'Plugin' }, [ghRelease('v1.0.0', '2026-01-01T00:00:00Z', assets)]), []);
  }
});

test('the pr-builds release is not a version, also when it has one .zip', () => {
  const release = ghRelease('pr-builds', '2026-05-01T00:00:00Z', [ghZip('a')], { prerelease: true });
  assert.deepEqual(githubRepoPlugins({ name: 'Plugin' }, [release]), []);
});

test('a repository store without an installable release lists nothing, and a bad plugin.json fails', () => {
  assert.deepEqual(githubRepoPlugins({ name: 'Plugin' }, [ghRelease('v1', '2026-01-01T00:00:00Z', [])]), []);
  assert.throws(() => githubRepoPlugins({ author: 'me' }, []));
  assert.throws(() => githubRepoPlugins({ name: 'Plugin' }, { message: 'API rate limit exceeded' }));
});

test('a store that did not answer holds back updates from the stores below it', () => {
  const results = [
    { source: official, value: null },
    { source: testing, value: { 'CSS Loader': ['2.2.0-pr.12', 'h'] as [string, string] } },
  ];
  assert.equal(providerVersion(results, 'CSS Loader'), null);
});

test('a stalled store times out without holding back the other stores or its lower-store updates', async () => {
  const started = Date.now();
  const results = await loadFromEachStore(
    [official, testing, { url: EXTENDED_TESTING_STORE, prerelease: true }],
    // Official never answers and ignores the abort signal; the others answer at once.
    (url) =>
      url === OFFICIAL_STORE
        ? new Promise<never>(() => {})
        : Promise.resolve({ 'CSS Loader': ['2.2.0-pr.12', 'h'] as [string, string] }),
    50,
  );
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(
    results.map((r) => r.value !== null),
    [false, true, true],
  );
  assert.equal(providerVersion(results, 'CSS Loader'), null);
});

test('the highest store wins even when a lower store has a newer version', () => {
  const results = [
    { source: official, value: { 'CSS Loader': ['2.1.2', 'old'] as [string, string] } },
    { source: testing, value: { 'CSS Loader': ['2.2.0-pr.12', 'new'] as [string, string] } },
  ];
  assert.deepEqual(providerVersion(results, 'CSS Loader'), {
    name: '2.1.2',
    hash: 'old',
    artifact: undefined,
    store: OFFICIAL_STORE,
    prerelease: false,
  });
});

test('a plugin missing from an answering higher store updates from the lower store', () => {
  const results = [
    { source: official, value: {} },
    { source: testing, value: { Only: ['1.0.0', 'h'] as [string, string] } },
  ];
  assert.equal(providerVersion(results, 'Only')?.store, OFFICIAL_TESTING_STORE);
  assert.equal(providerVersion(results, 'constructor'), null);
});

test('invalid store rows and versions are dropped, keeping valid data', () => {
  const good = plugin('Good', '2.0.0', '1.0.0');
  const mixed = {
    ...plugin('Mixed'),
    versions: [
      { name: '1.0.0', hash: 'h', artifact: null },
      { name: '', hash: 'h' },
      { name: '2.0.0' },
      { name: '3.0.0', hash: 'h', artifact: 5 },
      { name: '3.1.0', hash: 'h', artifact: '' },
      { name: '4.0.0', hash: 'h', artifact: 'https://example.com/p.zip' },
      { name: '5.0.0', artifact: 'https://example.com/no-checksum.zip' },
    ],
  };
  const { plugins, dropped } = validateStorePlugins([
    good,
    null,
    { ...plugin('No tags', '1.0.0'), tags: undefined },
    { ...plugin('Bad tags', '1.0.0'), tags: ['root', 5] },
    { ...plugin('No versions'), versions: [] },
    { ...plugin('Bad version'), versions: [{ name: '1.0.0' }] },
    mixed,
  ]);
  assert.deepEqual(
    plugins.map((p) => [p.name, p.tags]),
    [
      ['Good', good.tags],
      ['No tags', []],
      ['Bad tags', ['root']],
      ['Mixed', mixed.tags],
    ],
  );
  assert.deepEqual(
    plugins[3].versions.map((v) => [v.name, v.artifact]),
    [
      ['1.0.0', null],
      ['4.0.0', 'https://example.com/p.zip'],
      ['5.0.0', 'https://example.com/no-checksum.zip'],
    ],
  );
  assert.equal(plugins[3].versions[2].hash, '');
  assert.equal(dropped, 7);
  assert.deepEqual(validateStorePlugins({ not: 'a list' }), { plugins: [], dropped: 1 });
});

test('one warning reports the unusable entries dropped for a store', () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' '));
  try {
    const plugins = validatedStorePlugins(OFFICIAL_STORE, [
      plugin('Good', '1.0.0'),
      null,
      { ...plugin('No versions'), versions: [] },
    ]);
    assert.deepEqual(
      plugins.map((p) => p.name),
      ['Good'],
    );
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(OFFICIAL_STORE) && warnings[0].includes('2'));
});

test('old saved rows and versions are validated before use', async () => {
  const now = 10 * STORE_CACHE_MS;
  const saved = {
    ...plugin('Saved', '2.0.0'),
    versions: [...plugin('Saved', '2.0.0').versions, { name: '', hash: 'h' }, { name: '1.0.0' }],
  };
  const cache = memoryCache([
    [OFFICIAL_STORE, { fetchedAt: now, plugins: [saved, { ...plugin('No tags'), tags: undefined }] }],
  ]);
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' '));
  try {
    const { results, fetchedAt } = await loadWithCache([official], async () => [], 1000, cache, now, false);
    assert.deepEqual(
      results[0].value!.map((p) => p.name),
      ['Saved'],
    );
    assert.deepEqual(
      results[0].value![0].versions.map((v) => v.name),
      ['2.0.0'],
    );
    assert.equal(fetchedAt, now);
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(OFFICIAL_STORE));
});

test('an answer without one usable entry keeps the saved list and counts as a failure', async () => {
  const now = 10 * STORE_CACHE_MS;
  const errorPage = async () => [{ error: 'maintenance' }] as any;
  const cache = memoryCache([[OFFICIAL_STORE, { fetchedAt: 1, plugins: [plugin('Saved', '1.0.0')] }]]);
  const kept = await loadWithCache([official], errorPage, 1000, cache, now, false);
  assert.deepEqual(
    kept.results[0].value!.map((p) => p.name),
    ['Saved'],
  );
  assert.deepEqual(kept.stale, [{ url: OFFICIAL_STORE, fetchedAt: 1 }]);
  assert.equal(cache.saved.get(OFFICIAL_STORE)!.fetchedAt, 1);

  const none = await loadWithCache([official], errorPage, 1000, memoryCache([]), now, false);
  assert.equal(none.results[0].value, null);
  assert.equal(none.fetchedAt, null);

  const empty = await loadWithCache([official], async () => [], 1000, memoryCache([]), now, false);
  assert.deepEqual(empty.results[0].value, []);
});

test('a fresh store list is validated before it is cached', async () => {
  const now = 10 * STORE_CACHE_MS;
  const cache = memoryCache([]);
  const raw = [
    plugin('Good', '1.0.0'),
    { ...plugin('No versions'), versions: [] },
    { ...plugin('No tags'), tags: undefined },
  ] as any;
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' '));
  try {
    const { results } = await loadWithCache([official], async () => raw, 1000, cache, now, false);
    assert.deepEqual(
      results[0].value!.map((p) => p.name),
      ['Good'],
    );
    assert.deepEqual(
      cache.saved.get(OFFICIAL_STORE)!.plugins.map((p) => p.name),
      ['Good'],
    );
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.length, 1);
});

test('versions keep their own store author and root flag after merging', () => {
  const first = { ...plugin('P', '2.0.0'), author: 'Alice', tags: [] };
  const second = { ...plugin('P', '1.0.0'), author: 'Bob', tags: ['root'] };
  const { plugins } = mergePluginLists([
    { source: official, value: [first] },
    { source: testing, value: [second] },
  ]);
  assert.deepEqual(
    plugins[0].versions.map(({ name, author, root, store }) => [name, author, root, store]),
    [
      ['2.0.0', 'Alice', false, OFFICIAL_STORE],
      ['1.0.0', 'Bob', true, OFFICIAL_TESTING_STORE],
    ],
  );
  const reversed = mergePluginLists([
    { source: official, value: [{ ...plugin('Q', '1.0.0'), author: 'Ann', tags: ['root'] }] },
    { source: testing, value: [{ ...plugin('Q', '2.0.0'), author: 'Ben', tags: [] }] },
  ]).plugins[0];
  assert.deepEqual(
    reversed.versions.map(({ name, author, root }) => [name, author, root]),
    [
      ['1.0.0', 'Ann', true],
      ['2.0.0', 'Ben', false],
    ],
  );
});

test('store result state separates unavailable, partial failure and no matches', () => {
  const empty = { pluginCount: 0, shownCount: 0, failed: [] as string[], stale: [] as unknown[], fetchedAt: null };
  assert.equal(storeResultState({ ...empty, failed: [OFFICIAL_STORE] }), 'unavailable');
  assert.equal(
    storeResultState({ ...empty, failed: [OFFICIAL_STORE], stale: [{ url: OFFICIAL_STORE }] }),
    'unavailable',
  );
  assert.equal(storeResultState({ ...empty, failed: [OFFICIAL_STORE], fetchedAt: 100 }), 'no_match');
  assert.equal(
    storeResultState({
      pluginCount: 2,
      shownCount: 2,
      failed: [OFFICIAL_STORE],
      stale: [],
      fetchedAt: 100,
    }),
    'partial',
  );
  assert.equal(
    storeResultState({
      pluginCount: 2,
      shownCount: 2,
      failed: [],
      stale: [{ url: OFFICIAL_STORE }],
      fetchedAt: null,
    }),
    'partial',
  );
  assert.equal(
    storeResultState({ pluginCount: 2, shownCount: 0, failed: [], stale: [], fetchedAt: 100 }),
    'no_match',
  );
  assert.equal(
    storeResultState({ pluginCount: 2, shownCount: 2, failed: [], stale: [], fetchedAt: 100 }),
    'ready',
  );
});

test('card scroll moves only as far as needed to show title and focused control', () => {
  const visible = { visibleTop: 98, visibleBottom: 494 };
  assert.equal(cardScrollDelta({ ...visible, titleTop: 33, controlTop: 155, controlBottom: 195 }), -65);
  assert.equal(cardScrollDelta({ ...visible, titleTop: 120, controlTop: 414, controlBottom: 454 }), 0);
  assert.equal(cardScrollDelta({ ...visible, titleTop: 300, controlTop: 470, controlBottom: 510 }), 16);
  assert.equal(cardScrollDelta({ ...visible, titleTop: 300, controlTop: 480, controlBottom: 800 }), 202);
});

test('the merged list keeps the provider and adds lower-store versions after its own', () => {
  const { plugins, failed } = mergePluginLists([
    { source: official, value: [plugin('CSS Loader', '2.1.2', '2.1.1')] },
    { source: testing, value: [plugin('CSS Loader', '2.2.0-pr.12', '2.1.2'), plugin('Only', '0.1.0')] },
  ]);
  assert.deepEqual(failed, []);
  const css = plugins.find((p) => p.name === 'CSS Loader')!;
  assert.equal(css.store, OFFICIAL_STORE);
  assert.deepEqual(
    css.versions.map((v) => [v.name, v.store, v.prerelease]),
    [
      ['2.1.2', OFFICIAL_STORE, false],
      ['2.1.1', OFFICIAL_STORE, false],
      ['2.2.0-pr.12', OFFICIAL_TESTING_STORE, true],
    ],
  );
  assert.equal(plugins.find((p) => p.name === 'Only')!.store, OFFICIAL_TESTING_STORE);
});

const release = (name: string, created: string, artifact: string | null) => ({ name, hash: name, created, artifact });
const pluginWith = (name: string, ...versions: ReturnType<typeof release>[]) => ({ ...plugin(name), versions });
const zip = (repo: string) => `https://github.com/${repo}/releases/download/v1/p.zip`;

test('the GitHub link comes from the newest GitHub download in any store', () => {
  const { plugins } = mergePluginLists([
    { source: official, value: [pluginWith('P', release('1.0.0', '2026-01-01T00:00:00Z', zip('old/p')))] },
    { source: testing, value: [pluginWith('P', release('1.1.0', '2026-03-01T00:00:00Z', zip('new/p')))] },
  ]);
  assert.equal(plugins[0].store, OFFICIAL_STORE);
  assert.equal(plugins[0].repoUrl, 'https://github.com/new/p');
});

test('a GitHub download on a lower-store copy of a provider version still gives a link', () => {
  const { plugins } = mergePluginLists([
    { source: official, value: [pluginWith('P', release('1.0.0', '2026-01-01T00:00:00Z', null))] },
    { source: testing, value: [pluginWith('P', release('1.0.0', '2026-01-01T00:00:00Z', zip('o/p')))] },
  ]);
  assert.deepEqual(
    plugins[0].versions.map((v) => [v.name, v.store, v.artifact]),
    [['1.0.0', OFFICIAL_STORE, null]],
  );
  assert.equal(plugins[0].repoUrl, 'https://github.com/o/p');
});

test('only https github.com downloads with an owner and repository give a link', () => {
  for (const bad of [null, '', 'not a url', 'http://github.com/o/p/x.zip', 'https://evil.example/github.com/o/p', 'https://github.com/o']) {
    assert.equal(githubRepoUrl(bad), null, String(bad));
  }
  assert.equal(githubRepoUrl(zip('o/p')), 'https://github.com/o/p');
});

test('plugins below a failed store are marked, plugins above it are not', () => {
  const { plugins, failed } = mergePluginLists([
    { source: { url: EXTENDED_STORE, prerelease: false }, value: [plugin('Top', '1.0.0')] },
    { source: official, value: null },
    { source: testing, value: [plugin('Below', '1.0.0')] },
  ]);
  assert.deepEqual(failed, [OFFICIAL_STORE]);
  assert.equal(plugins.find((p) => p.name === 'Top')!.shadowedByFailedStore, false);
  assert.equal(plugins.find((p) => p.name === 'Below')!.shadowedByFailedStore, true);
});

test('a pull request build returns to its own store, and only a complete answer says it is in no store', () => {
  const extended = { url: EXTENDED_STORE, prerelease: false };
  const order = [EXTENDED_STORE, OFFICIAL_STORE];
  const returnFrom = (first: ReturnType<typeof plugin>[] | null, ...stale: string[]) => {
    const lists = [{ source: extended, value: first }, { source: official, value: [plugin('P', '1.0.0')] }];
    return returnVersion({ ...mergePluginLists(lists), stale: stale.map((url) => ({ url })) }, order, 'P');
  };
  const unknown = { version: undefined, complete: false };
  assert.equal(returnFrom([plugin('P', '2.0.0')]).version?.name, '2.0.0');
  assert.equal(returnFrom([]).version?.name, '1.0.0');
  assert.deepEqual(returnFrom(null), unknown);
  // An old saved list is no answer: not from the provider, and not from a store before it.
  assert.deepEqual(returnFrom([plugin('P', '2.0.0')], EXTENDED_STORE), unknown);
  assert.deepEqual(returnFrom([], EXTENDED_STORE), unknown);
  assert.equal(returnFrom([plugin('P', '2.0.0')], OFFICIAL_STORE).version?.name, '2.0.0');
  // The first store lists the plugin without versions, so the version is from the second store.
  const empty = { ...plugin('P', '2.0.0'), versions: [] };
  assert.equal(returnFrom([empty]).version?.name, '1.0.0');
  assert.deepEqual(returnFrom([empty], OFFICIAL_STORE), unknown);
  // The user added a store after `order` was read.
  const added = mergePluginLists([{ source: official, value: [plugin('P', '1.0.0')] }]);
  assert.deepEqual(returnVersion({ ...added, stale: [] }, [EXTENDED_STORE], 'P'), unknown);
  const nowhere = { plugins: [], failed: [] };
  assert.deepEqual(returnVersion({ ...nowhere, stale: [] }, order, 'P'), { version: undefined, complete: true });
  assert.deepEqual(returnVersion({ ...nowhere, stale: [{ url: OFFICIAL_STORE }] }, order, 'P'), unknown);
});

test('old single-store settings keep their store', () => {
  const defaults = [EXTENDED_STORE, OFFICIAL_STORE];
  assert.deepEqual(migrateStoreSettings(0, null), {
    stores: defaults,
    prereleaseStores: [OFFICIAL_TESTING_STORE, EXTENDED_TESTING_STORE],
    includePrereleases: false,
    storeNames: {},
  });
  assert.equal(migrateStoreSettings('1', null).includePrereleases, true);
  assert.deepEqual(migrateStoreSettings(2, ' https://example.com/plugins ').stores, [
    'https://example.com/plugins',
    ...defaults,
  ]);
  assert.deepEqual(migrateStoreSettings(2, EXTENDED_STORE).stores, defaults);
  const testingCustom = migrateStoreSettings(2, EXTENDED_TESTING_STORE);
  assert.deepEqual([testingCustom.stores, testingCustom.includePrereleases], [defaults, true]);
  assert.deepEqual(migrateStoreSettings(1, 'https://example.com/plugins').stores, defaults);
});

const memoryCache = (entries: [string, { fetchedAt: number; plugins: ReturnType<typeof plugin>[] }][]) => {
  const saved = new Map(entries);
  return { saved, get: (url: string) => saved.get(url) ?? null, set: (url: string, list: any) => void saved.set(url, list) };
};

test('saved lists are used for 6 hours, then the store is asked again and the answer is saved', async () => {
  const now = 10 * STORE_CACHE_MS;
  const cache = memoryCache([
    [OFFICIAL_STORE, { fetchedAt: now - STORE_CACHE_MS + 1, plugins: [plugin('Saved', '1.0.0')] }],
    [OFFICIAL_TESTING_STORE, { fetchedAt: now - STORE_CACHE_MS, plugins: [plugin('Old', '1.0.0')] }],
  ]);
  const asked: string[] = [];
  const load = async (url: string) => (asked.push(url), [plugin('New', '2.0.0')]);
  const { results, stale, fetchedAt } = await loadWithCache([official, testing], load, 1000, cache, now, false);
  assert.deepEqual(asked, [OFFICIAL_TESTING_STORE]);
  assert.deepEqual(
    results.map((r) => r.value![0].name),
    ['Saved', 'New'],
  );
  assert.equal(cache.saved.get(OFFICIAL_TESTING_STORE)!.fetchedAt, now);
  assert.deepEqual([stale, fetchedAt], [[], now - STORE_CACHE_MS + 1]);
});

test('browsing shows saved lists in priority order before a pending refresh finishes', async () => {
  const now = STORE_CACHE_MS + 1;
  const cache = memoryCache([
    [OFFICIAL_STORE, { fetchedAt: 1, plugins: [plugin('Old', '1.0.0')] }],
    [OFFICIAL_TESTING_STORE, { fetchedAt: now, plugins: [plugin('Current', '1.0.0')] }],
  ]);
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof plugin>[]>();
  const previews: string[][] = [];
  const pending = loadWithCache([official, testing], () => promise, 1000, cache, now, false, (lists) => {
    previews.push(mergePluginLists(lists).plugins.map((p) => p.name));
  });
  assert.deepEqual(previews, [['Old', 'Current']]);
  resolve([plugin('New', '2.0.0')]);
  assert.deepEqual(mergePluginLists((await pending).results).plugins.map((p) => p.name), ['New', 'Current']);
});

test('Refresh asks every store even when its saved list is current', async () => {
  const cache = memoryCache([[OFFICIAL_STORE, { fetchedAt: 100, plugins: [plugin('Saved', '1.0.0')] }]]);
  const { results } = await loadWithCache([official], async () => [plugin('New', '2.0.0')], 1000, cache, 200, true);
  assert.equal(results[0].value![0].name, 'New');
});

test('a store that does not answer uses its saved list of any age and is named as stale', async () => {
  const cache = memoryCache([[OFFICIAL_STORE, { fetchedAt: 1, plugins: [plugin('Saved', '1.0.0')] }]]);
  const fail = async () => {
    throw new Error('offline');
  };
  const { results, stale, fetchedAt } = await loadWithCache(
    [official, testing],
    fail,
    1000,
    cache,
    10 * STORE_CACHE_MS,
    false,
  );
  assert.deepEqual(
    results.map((r) => r.value?.[0].name ?? null),
    ['Saved', null],
  );
  assert.deepEqual(stale, [{ url: OFFICIAL_STORE, fetchedAt: 1 }]);
  assert.equal(fetchedAt, null);
  // The saved list is not a failure, so plugins below it are not marked.
  assert.deepEqual(mergePluginLists(results).failed, [OFFICIAL_TESTING_STORE]);
});

test('a saved list from the future (clock went back) is not trusted', async () => {
  const cache = memoryCache([[OFFICIAL_STORE, { fetchedAt: 5000, plugins: [plugin('Saved', '1.0.0')] }]]);
  const { results } = await loadWithCache([official], async () => [plugin('New', '2.0.0')], 1000, cache, 1000, false);
  assert.equal(results[0].value![0].name, 'New');
});

const tagged = (name: string, ...tags: string[]) => ({ ...plugin(name, '1.0.0'), tags });

test('tag spellings that differ in case, spaces, hyphens or plural form are one group', () => {
  const groups = tagGroups([
    tagged('A', 'utility', 'Steam Deck', 'root'),
    tagged('B', 'utility', 'steam-deck', 'root'),
    tagged('C', 'Utilities', 'Screenshots'),
    tagged('D', 'screenshot', 'glass'),
    tagged('E', 'chaos', 'Steam Deck'),
  ]);
  // Equal counts list by name; 'glass' and 'chaos' have one plugin each, 'root' has its own filter.
  assert.deepEqual(groups, [
    { key: 'steamdeck', label: 'steam deck', count: 3 },
    { key: 'utility', label: 'utility', count: 3 },
    { key: 'screenshot', label: 'screenshot', count: 2 },
  ]);
});

test('filters combine, and a store matches every plugin in its list, even one with only the same versions', () => {
  const { plugins } = mergePluginLists([
    { source: official, value: [tagged('Root', 'root', 'Tools'), tagged('Plain', 'tool'), tagged('Both', 'misc')] },
    { source: testing, value: [plugin('Plain', '1.0.0'), plugin('Both', '2.0.0'), plugin('Lower', '1.0.0')] },
  ]);
  const names = (filters: Partial<typeof NO_STORE_FILTERS>, search = '', installed = new Set<string>()) =>
    filterStorePlugins(plugins, search, { ...NO_STORE_FILTERS, ...filters }, installed).map((p) => p.name);
  assert.deepEqual(names({ store: OFFICIAL_TESTING_STORE }), ['Plain', 'Both', 'Lower']);
  assert.deepEqual(names({ store: OFFICIAL_STORE }), ['Root', 'Plain', 'Both']);
  assert.deepEqual(names({ tag: 'tool' }), ['Root', 'Plain']);
  assert.deepEqual(names({ tag: 'tool', root: 'hide' }), ['Plain']);
  assert.deepEqual(names({ root: 'only' }), ['Root']);
  assert.deepEqual(names({ installed: 'yes' }, '', new Set(['Plain'])), ['Plain']);
  assert.deepEqual(names({ installed: 'no' }, 'p', new Set(['Plain'])), []);
  assert.deepEqual(names({ github: 'yes' }), []);
});

test('a saved store view keeps only known values', () => {
  const sorts = ['name:asc', 'updated:desc'];
  const saved = { sort: 'updated:desc', store: 'x', tag: 'y', installed: 'no', root: 'only', github: 'yes' };
  assert.deepEqual(restoreStoreView(saved, sorts), {
    sort: 'updated:desc',
    filters: { store: 'x', tag: 'y', installed: 'no', root: 'only', github: 'yes' },
  });
  assert.deepEqual(restoreStoreView({ sort: 'bad', store: 3, installed: 'maybe', root: null }, sorts), {
    sort: 'name:asc',
    filters: NO_STORE_FILTERS,
  });
  assert.deepEqual(restoreStoreView('garbage', sorts).filters, NO_STORE_FILTERS);
});

test('sortStorePlugins orders by name, dates, and downloads without mutating input', () => {
  const items = [
    { ...plugin('beta', '1.0.0'), created: '2025-01-01T00:00:00Z', updated: '2026-01-01T00:00:00Z', downloads: 50 },
    { ...plugin('Alpha', '1.0.0'), created: 'not-a-date', updated: undefined, downloads: 200 },
    { ...plugin('gamma', '1.0.0'), created: '2026-02-01T00:00:00Z', updated: '2026-03-01T00:00:00Z', downloads: 10 },
  ];
  const originalOrder = items.map((p) => p.name);
  assert.deepEqual(
    sortStorePlugins(items, 'name', 'asc').map((p) => p.name),
    ['Alpha', 'beta', 'gamma'],
  );
  assert.deepEqual(
    sortStorePlugins(items, 'name', 'desc').map((p) => p.name),
    ['gamma', 'beta', 'Alpha'],
  );
  assert.deepEqual(
    sortStorePlugins(items, 'updated', 'desc').map((p) => p.name),
    ['gamma', 'beta', 'Alpha'],
  );
  assert.deepEqual(
    sortStorePlugins(items, 'date', 'asc').map((p) => p.name),
    ['Alpha', 'beta', 'gamma'],
  );
  assert.deepEqual(
    sortStorePlugins(items, 'downloads', 'desc').map((p) => p.name),
    ['Alpha', 'beta', 'gamma'],
  );
  assert.deepEqual(
    items.map((p) => p.name),
    originalOrder,
  );
});

test('createUpdateCheckDeduplicator coalesces in-flight checks and caches only complete results', async () => {
  let clock = 1000;
  let calls = 0;
  let nextComplete = false;
  let resolveRun: (() => void) | null = null;
  const dedup = createUpdateCheckDeduplicator(
    () =>
      new Promise<{ value: number; complete: boolean }>((resolve) => {
        calls += 1;
        const call = calls;
        resolveRun = () => resolve({ value: call, complete: nextComplete });
      }),
    () => clock,
  );

  // Two concurrent calls coalesce into one execution; incomplete result is not cached.
  const first = dedup.check();
  const second = dedup.check(15_000);
  assert.equal(calls, 1);
  resolveRun!();
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
  assert.equal(dedup.hasCompleteResult(), false);

  // Next call runs because the previous check was incomplete; now it completes.
  nextComplete = true;
  const third = dedup.check(15_000);
  assert.equal(calls, 2);
  resolveRun!();
  assert.equal(await third, 2);
  assert.equal(dedup.hasCompleteResult(), true);

  // Within maxAgeMs, the complete result is reused without another call.
  clock += 7_000;
  assert.equal(await dedup.check(15_000), 2);
  assert.equal(calls, 2);

  // Explicit fresh check (no maxAgeMs) or expired maxAgeMs runs again.
  const fourth = dedup.check();
  assert.equal(calls, 3);
  resolveRun!();
  assert.equal(await fourth, 3);

  clock += 20_000;
  const fifth = dedup.check(15_000);
  assert.equal(calls, 4);
  resolveRun!();
  assert.equal(await fifth, 4);
});
test('plugin-list versions include names that collide with object prototype keys', () => {
  const versions = versionsFromPluginList([
    plugin('__proto__', '2.0.0', '1.0.0'),
    plugin('constructor', '2.0.0', '1.0.0'),
    plugin('toString', '2.0.0', '1.0.0'),
    plugin('normal', '2.0.0', '1.0.0'),
  ]);
  for (const name of ['__proto__', 'constructor', 'toString', 'normal']) {
    assert.deepEqual(versions[name], ['2.0.0', `${name}-2.0.0`]);
  }
});

test('storeLabel uses custom names with fallback and ignores prototype keys', () => {
  const custom = 'https://www.example.com/plugins.json';
  const repo = 'https://github.com/owner/repo';
  assert.equal(storeLabel(custom), 'www.example.com');
  assert.equal(storeLabel(custom, { [custom]: '  Example  ' }), 'Example');
  assert.equal(storeLabel(custom, { [custom]: '   ' }), 'www.example.com');
  assert.equal(storeLabel(OFFICIAL_STORE, { [OFFICIAL_STORE]: 'My Official' }), 'My Official');
  assert.equal(storeLabel(repo, { [repo]: 'My Repo' }), 'My Repo');
  assert.equal(storeLabel('constructor', {}), 'constructor');
  assert.equal(storeLabel('toString', {}), 'toString');
  assert.equal(storeLabel('__proto__', {}), '__proto__');
});

test('storeURLError rejects invalid URLs and duplicates in either store list', () => {
  const taken = [OFFICIAL_STORE, OFFICIAL_TESTING_STORE];
  assert.equal(storeURLError('', '', taken), 'invalid');
  assert.equal(storeURLError('ftp://example.com', '', taken), 'invalid');
  assert.equal(storeURLError('https://example.com/a b', '', taken), 'invalid');
  assert.equal(storeURLError(`  ${OFFICIAL_STORE}  `, '', taken), 'duplicate');
  assert.equal(storeURLError(OFFICIAL_TESTING_STORE, '', taken), 'duplicate');
  assert.equal(storeURLError(OFFICIAL_STORE, OFFICIAL_STORE, taken), null);
  assert.equal(storeURLError('https://new.example/plugins.json', '', taken), null);
  assert.equal(storeURLError('https://new.example/plugins.json', OFFICIAL_STORE, taken), null);
});

test('sanitizeStoreNames trims values, enforces length limit, and drops invalid or prototype entries', () => {
  const longName = 'A'.repeat(MAX_STORE_NAME_LENGTH + 20);
  const input = JSON.parse(
    `{"https://a.example":"  Alpha  ","https://b.example":"   ","https://c.example":123,"https://d.example":"${longName}","__proto__":"bad","constructor":"bad","prototype":"bad"}`,
  );
  assert.deepEqual(sanitizeStoreNames(input), {
    'https://a.example': 'Alpha',
    'https://d.example': 'A'.repeat(MAX_STORE_NAME_LENGTH),
  });
  for (const invalid of [null, undefined, 'str', 42, ['a']]) {
    assert.deepEqual(sanitizeStoreNames(invalid), {});
  }
});

test('updateStoreNames handles add, rename, clear, URL change, and remove without mutating input', () => {
  const initial = { 'https://a.example': 'Alpha' };
  const added = updateStoreNames(initial, null, 'https://b.example', '  Beta  ');
  assert.deepEqual(added, { 'https://a.example': 'Alpha', 'https://b.example': 'Beta' });
  assert.deepEqual(initial, { 'https://a.example': 'Alpha' });

  const addedBlank = updateStoreNames(added, null, 'https://c.example', '   ');
  assert.deepEqual(addedBlank, added);

  const renamed = updateStoreNames(added, 'https://a.example', 'https://a.example', 'Alpha 2');
  assert.deepEqual(renamed, { 'https://a.example': 'Alpha 2', 'https://b.example': 'Beta' });

  const cleared = updateStoreNames(renamed, 'https://a.example', 'https://a.example', '');
  assert.deepEqual(cleared, { 'https://b.example': 'Beta' });

  const moved = updateStoreNames(cleared, 'https://b.example', 'https://b2.example', 'Beta 2');
  assert.deepEqual(moved, { 'https://b2.example': 'Beta 2' });

  const removed = updateStoreNames(moved, 'https://b2.example', null);
  assert.deepEqual(removed, {});
});
