import {
  DialogButton,
  DialogLabel,
  DialogSubHeader,
  Dropdown,
  DropdownOption,
  Focusable,
  Navigation,
  SingleDropdownOption,
  SteamSpinner,
  Tabs,
  TextField,
  tabsClasses,
} from '@decky/ui';
import { Dispatch, FC, SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FaSyncAlt, FaTimes } from 'react-icons/fa';

import logo from '../../../assets/plugin_store.png';
import Logger from '../../logger';
import { SortDirections, SortOptions, getPluginList, getStoreSettings } from '../../store';
import {
  MergedStorePlugin,
  NO_STORE_FILTERS,
  STORE_CACHE_MS,
  StoreFilters,
  filterStorePlugins,
  restoreStoreView,
  sortStorePlugins,
  storeLabel,
  storeResultState,
  tagGroups,
} from '../../storeSources';
import { getSetting, setSetting } from '../../utils/settings';
import { UI_COLORS } from '../../utils/uiStyles';
import { useDeckyState } from '../DeckyState';
import ExternalLink from '../ExternalLink';
import PluginCard from './PluginCard';

const REPO_URL = 'https://github.com/beallio/decky-loader';
const REPO_LABEL = 'github.com/beallio/decky-loader';

const logger = new Logger('Store');

const StorePage: FC<{}> = () => {
  const [currentTabRoute, setCurrentTabRoute] = useState<string>('browse');
  const [pluginCount, setPluginCount] = useState<number | null>(null);

  const { t } = useTranslation();

  return (
    <>
      <div
        style={{
          marginTop: '40px',
          height: 'calc( 100% - 40px )',
          background: '#0005',
        }}
      >
        <Tabs
          activeTab={currentTabRoute}
          onShowTab={(tabId: string) => {
            setCurrentTabRoute(tabId);
          }}
          tabs={[
            {
              title: t('Store.store_tabs.title'),
              content: <BrowseTab setPluginCount={setPluginCount} />,
              id: 'browse',
              renderTabAddon: () =>
                pluginCount !== null ? <span className={tabsClasses.TabCount}>{pluginCount}</span> : null,
            },
            {
              title: t('Store.store_tabs.about'),
              content: <AboutTab />,
              id: 'about',
            },
          ]}
        />
      </div>
    </>
  );
};

// Fork: the sort and filters of the last visit (not the search text). Kept in Decky's settings file:
// Steam can restart before CEF writes localStorage to disk, which brought back an older view.
const VIEW_SETTING = 'store_view';

const ERROR_BANNER = {
  marginLeft: '20px',
  marginRight: '20px',
  marginBottom: '20px',
  padding: '8px 12px',
  color: UI_COLORS.danger,
  background: UI_COLORS.dangerBg,
  border: `2px solid ${UI_COLORS.dangerBorder}`,
  borderRadius: '4px',
};

const relativeTime = (ms: number) => {
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const minutes = Math.round(ms / 60000);
  return Math.abs(minutes) < 60 ? format.format(minutes, 'minute') : format.format(Math.round(ms / 3600000), 'hour');
};

const RefreshButton: FC<{ refreshing: boolean; onRefresh: () => void }> = ({ refreshing, onRefresh }) => {
  const { t } = useTranslation();
  return (
    <DialogButton
      style={{ width: 'auto', minWidth: 0, height: '32px', padding: '0 16px', whiteSpace: 'nowrap' }}
      onClick={onRefresh}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <FaSyncAlt /> {refreshing ? t('Store.store_refreshing') : t('Store.store_refresh')}
      </span>
    </DialogButton>
  );
};

const CacheAge: FC<{ fetchedAt: number; staleUrl?: string; storeNames?: Record<string, string> }> = ({
  fetchedAt,
  staleUrl,
  storeNames,
}) => {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  const when = relativeTime(fetchedAt - now);
  if (staleUrl) {
    return (
      <>
        {t('Store.store_stale', {
          url: storeLabel(staleUrl, storeNames),
          when,
          interpolation: { escapeValue: false },
        })}
      </>
    );
  }
  return (
    <span style={{ marginTop: '-6px', textAlign: 'right', fontSize: '12px', color: UI_COLORS.textSub }}>
      {t('Store.store_cache.age', { when })}
      {' · '}
      {t('Store.store_cache.next', { when: relativeTime(Math.max(fetchedAt + STORE_CACHE_MS - now, 0)) })}
    </span>
  );
};

const BrowseTab: FC<{ setPluginCount: Dispatch<SetStateAction<number | null>> }> = ({ setPluginCount }) => {
  const { t } = useTranslation();

  const dropdownSortOptions = useMemo(
    (): SingleDropdownOption[] => [
      // ascending and descending order are the wrong way around for the alphabetical sort
      // this is because it was initially done incorrectly for i18n and 'fixing' it would
      // make all the translations incorrect
      { data: `${SortOptions.name}:${SortDirections.ascending}`, label: t('Store.store_tabs.alph_desc') },
      { data: `${SortOptions.name}:${SortDirections.descending}`, label: t('Store.store_tabs.alph_asce') },
      { data: `${SortOptions.updated}:${SortDirections.descending}`, label: t('Store.store_tabs.updated_desc') },
      { data: `${SortOptions.updated}:${SortDirections.ascending}`, label: t('Store.store_tabs.updated_asce') },
      { data: `${SortOptions.date}:${SortDirections.descending}`, label: t('Store.store_tabs.date_desc') },
      { data: `${SortOptions.date}:${SortDirections.ascending}`, label: t('Store.store_tabs.date_asce') },
      { data: `${SortOptions.downloads}:${SortDirections.descending}`, label: t('Store.store_tabs.downloads_desc') },
      { data: `${SortOptions.downloads}:${SortDirections.ascending}`, label: t('Store.store_tabs.downloads_asce') },
    ],
    [],
  );

  const sorts = useMemo(() => dropdownSortOptions.map((option) => String(option.data)), [dropdownSortOptions]);
  const [viewLoaded, setViewLoaded] = useState<boolean>(false);
  const [selectedSort, setSort] = useState<string>(() => restoreStoreView(null, sorts).sort);
  const [filters, setFilters] = useState<StoreFilters>(NO_STORE_FILTERS);
  const [searchFieldValue, setSearchValue] = useState<string>('');
  const [pluginList, setPluginList] = useState<MergedStorePlugin[] | null>(null);
  const [failedStores, setFailedStores] = useState<string[]>([]);
  const [staleStores, setStaleStores] = useState<{ url: string; fetchedAt: number }[]>([]);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [storeError, setStoreError] = useState<'load_failed' | 'update_required' | null>(null);
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [storeNames, setStoreNames] = useState<Record<string, string>>({});
  const searchField = useRef<HTMLDivElement>(null);

  const load = useCallback(async (force: boolean, preview?: (plugins: MergedStorePlugin[]) => void) => {
    setRefreshing(true);
    try {
      const [settings, { plugins, failed, stale, fetchedAt, updateRequired }] = await Promise.all([
        getStoreSettings(),
        getPluginList(force, preview),
      ]);
      logger.debug('got data!', plugins, failed, stale);
      setIsTesting(settings.includePrereleases);
      setStoreNames(settings.storeNames);
      setPluginList(plugins);
      setFailedStores(failed);
      setStaleStores(stale);
      setFetchedAt(fetchedAt);
      setPluginCount(plugins.length);
      setStoreError(updateRequired ? 'update_required' : null);
    } catch (e) {
      logger.error('Failed to load the plugin store', e);
      setStoreError('load_failed');
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load(false, setPluginList);
  }, [load]);

  useEffect(() => {
    if (refreshing || storeError === 'load_failed' || fetchedAt === null) return;
    const timer = setTimeout(() => load(false), Math.max(0, fetchedAt + STORE_CACHE_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [load, refreshing, storeError, fetchedAt]);

  useEffect(() => {
    getSetting<unknown>(VIEW_SETTING, null)
      .catch((e) => {
        logger.warn('Could not read the saved store sort and filters', e);
        return null;
      })
      .then((saved) => {
        const view = restoreStoreView(saved, sorts);
        setSort(view.sort);
        setFilters(view.filters);
        setViewLoaded(true);
      });
  }, []);

  useEffect(() => {
    if (!viewLoaded) return;
    setSetting(VIEW_SETTING, { sort: selectedSort, ...filters }).catch((e) =>
      logger.warn('Could not save the store sort and filters', e),
    );
  }, [viewLoaded, selectedSort, filters]);

  useEffect(() => {
    (async () => {
      try {
        const { includePrereleases, storeNames } = await getStoreSettings();
        logger.debug(`includePrereleases is ${includePrereleases}`);
        setIsTesting(includePrereleases);
        setStoreNames(storeNames);
      } catch (e) {
        logger.error('Failed to read the store settings', e);
      }
    })();
  }, []);

  const { installedPlugins } = useDeckyState();
  const installedByName = useMemo(
    () => new Map(installedPlugins.map((plugin) => [plugin.name, plugin])),
    [installedPlugins],
  );
  const installedNames = useMemo(() => new Set(installedByName.keys()), [installedByName]);

  const storeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const plugin of pluginList ?? []) {
      for (const store of plugin.stores) counts.set(store, (counts.get(store) ?? 0) + 1);
    }
    return [...counts].map(([store, count]) => ({
      data: store,
      label: `${storeLabel(store, storeNames)} (${count})`,
    }));
  }, [pluginList, storeNames]);
  const tagOptions = useMemo(
    () => tagGroups(pluginList ?? []).map(({ key, label, count }) => ({ data: key, label: `${label} (${count})` })),
    [pluginList],
  );

  // A remembered store or tag that is gone now counts as "all".
  const activeFilters: StoreFilters = {
    ...filters,
    store: !pluginList || storeOptions.some((option) => option.data === filters.store) ? filters.store : '',
    tag: !pluginList || tagOptions.some((option) => option.data === filters.tag) ? filters.tag : '',
  };
  const filtering = !!searchFieldValue.trim() || Object.values(activeFilters).some(Boolean);

  const shownPlugins = useMemo(() => {
    if (!pluginList || !viewLoaded) return null;
    const [by, direction] = selectedSort.split(':');
    return sortStorePlugins(
      filterStorePlugins(pluginList, searchFieldValue, activeFilters, installedNames),
      by,
      direction,
    );
  }, [pluginList, viewLoaded, selectedSort, searchFieldValue, JSON.stringify(activeFilters), installedNames]);
  const resultState =
    pluginList && shownPlugins
      ? storeResultState({
          pluginCount: pluginList.length,
          shownCount: shownPlugins.length,
          failed: failedStores,
          stale: staleStores,
          fetchedAt,
        })
      : null;

  const filterDropdown = (
    key: keyof StoreFilters,
    label: string,
    options: DropdownOption[],
    allLabel: string = t('Store.store_filter.all_plugins'),
  ) => (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <DialogLabel>{label}</DialogLabel>
      <Dropdown
        menuLabel={label}
        rgOptions={[{ data: '', label: allLabel }, ...options]}
        selectedOption={activeFilters[key]}
        onChange={({ data }) => setFilters({ ...filters, [key]: data })}
        renderButtonValue={(value) =>
          activeFilters[key] ? <span style={{ color: UI_COLORS.accentBlue }}>{value}</span> : value
        }
      />
    </div>
  );

  return (
    <>
      <style>{`
              .deckyStoreCardInstallContainer > .Panel {
                padding: 0;
              }
              .deckyStoreCardRootInfo:not(.gpfocus):not(:focus):not(:hover) {
                color: ${UI_COLORS.warning};
              }
            `}</style>
      <Focusable style={{ display: 'flex', flexDirection: 'column', gap: '10px', margin: '0 20px 20px' }}>
        <div ref={searchField}>
          <TextField
            label={t('Store.store_search.label')}
            value={searchFieldValue}
            onChange={(e) => setSearchValue(e.target.value)}
            inlineControls={
              searchFieldValue ? (
                <DialogButton
                  aria-label={t('Store.store_search.clear')}
                  style={{ width: 'auto', minWidth: 0, height: '40px', padding: '0 14px' }}
                  onClick={() => {
                    setSearchValue('');
                    // The button disappears with the text; keep the focus in the search field.
                    searchField.current?.querySelector('input')?.focus();
                  }}
                >
                  <FaTimes style={{ display: 'block' }} />
                </DialogButton>
              ) : undefined
            }
          />
        </div>
        {/* Two rows of three: six columns cut the dropdown labels at the Deck's width. */}
        <Focusable style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <DialogLabel>{t('Store.store_sort.label')}</DialogLabel>
            <Dropdown
              menuLabel={t('Store.store_sort.label') as string}
              rgOptions={dropdownSortOptions}
              strDefaultLabel={t('Store.store_sort.label_def') as string}
              selectedOption={selectedSort}
              onChange={(e) => setSort(e.data)}
            />
          </div>
          {filterDropdown('store', t('Store.store_filter.store'), storeOptions, t('Store.store_filter.all_stores'))}
          {filterDropdown('tag', t('Store.store_filter.tag'), tagOptions, t('Store.store_filter.all_tags'))}
          {filterDropdown('installed', t('Store.store_filter.installed'), [
            { data: 'yes', label: t('Store.store_filter.installed_yes') },
            { data: 'no', label: t('Store.store_filter.installed_no') },
          ])}
          {filterDropdown('root', t('Store.store_filter.root'), [
            { data: 'hide', label: t('Store.store_filter.root_hide') },
            { data: 'only', label: t('Store.store_filter.root_only') },
          ])}
          {filterDropdown('github', t('Store.store_filter.github'), [
            { data: 'yes', label: t('Store.store_filter.github_yes') },
          ])}
        </Focusable>
        <Focusable style={{ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '32px' }}>
          <span style={{ flexGrow: 1, fontSize: '14px', color: UI_COLORS.textSub }}>
            {pluginList &&
              shownPlugins &&
              (filtering
                ? t('Store.store_count_filtered', { shown: shownPlugins.length, count: pluginList.length })
                : t('Store.store_count', { count: pluginList.length }))}
          </span>
          {/* Always shown and never disabled: a button that disappears or is disabled loses the controller focus. */}
          <DialogButton
            style={{ width: 'auto', minWidth: 0, height: '32px', padding: '0 16px', whiteSpace: 'nowrap' }}
            onClick={() => {
              setSearchValue('');
              setFilters(NO_STORE_FILTERS);
            }}
          >
            {t('Store.store_filter.clear_all')}
          </DialogButton>
          <RefreshButton refreshing={refreshing} onRefresh={() => !refreshing && load(true)} />
        </Focusable>
        {fetchedAt !== null && <CacheAge key={fetchedAt} fetchedAt={fetchedAt} />}
      </Focusable>
      {isTesting && (
        <div
          style={{
            alignItems: 'center',
            display: 'flex',
            flexDirection: 'column',
            marginLeft: '20px',
            marginRight: '20px',
            marginBottom: '20px',
            padding: '8px 36px',
            color: UI_COLORS.warning,
            background: UI_COLORS.warningBg,
            textAlign: 'center',
            border: `2px solid ${UI_COLORS.warningBorder}`,
            borderRadius: '4px',
          }}
        >
          <h2 style={{ margin: 0 }}>{t('Store.store_testing_warning.label')}</h2>
          <span style={{ color: UI_COLORS.textPrimary }}>
            {`${t('Store.store_testing_warning.desc')} `}
            <ExternalLink
              href={REPO_URL}
              target="_blank"
              style={{
                color: UI_COLORS.accentBlueHi,
                textDecoration: 'underline',
              }}
            >
              {REPO_LABEL}
            </ExternalLink>
          </span>
        </div>
      )}
      {resultState !== 'unavailable' &&
        staleStores.map(({ url, fetchedAt: savedAt }) => (
          <div
            key={url}
            style={{
              marginLeft: '20px',
              marginRight: '20px',
              marginBottom: '20px',
              padding: '8px 12px',
              color: UI_COLORS.warning,
              background: UI_COLORS.warningBg,
              border: `2px solid ${UI_COLORS.warningBorder}`,
              borderRadius: '4px',
            }}
          >
            <CacheAge fetchedAt={savedAt} staleUrl={url} storeNames={storeNames} />
          </div>
        ))}
      {/* No retry button: a button that disappears loses the controller focus; Refresh retries. */}
      {storeError && (
        <div role="alert" style={ERROR_BANNER}>
          {storeError === 'update_required' ? t('Store.errors.update_required') : t('Store.errors.load_failed')}
        </div>
      )}
      {resultState !== 'unavailable' &&
        failedStores.map((url) => (
          <div key={url} style={ERROR_BANNER}>
            {/* React escapes the text; i18next escaping would show "/" as "&#x2F;". */}
            {t('Store.store_unavailable', {
              url: storeLabel(url, storeNames),
              interpolation: { escapeValue: false },
            })}
          </div>
        ))}
      <div>
        {resultState === 'unavailable' ? (
          storeError ? null : (
            <div
              role="alert"
              style={{ ...ERROR_BANNER, marginTop: '20px', display: 'flex', alignItems: 'center', gap: '12px' }}
            >
              <span style={{ flexGrow: 1 }}>{t('Store.errors.load_failed')}</span>
              <RefreshButton refreshing={refreshing} onRefresh={() => !refreshing && load(true)} />
            </div>
          )
        ) : !shownPlugins ? (
          !pluginList && storeError ? null : (
            <div style={{ height: '100%' }}>
              <SteamSpinner background="transparent" />
            </div>
          )
        ) : resultState === 'no_match' ? (
          <div style={{ margin: '40px 20px', textAlign: 'center', color: UI_COLORS.textSub }}>
            {t('Store.store_no_match')}
          </div>
        ) : (
          shownPlugins.map((plugin, index) => (
            <PluginCard
              key={`${plugin.id}_${plugin.name}`}
              initial={index < 8}
              storePlugin={plugin}
              installedPlugin={installedByName.get(plugin.name)}
              storeNames={storeNames}
            />
          ))
        )}
      </div>
    </>
  );
};

const AboutTab: FC<{}> = () => {
  const { t } = useTranslation();

  return (
    <Focusable
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        margin: '0 20px 20px',
      }}
    >
      <img
        src={logo}
        style={{
          width: '256px',
          height: 'auto',
          alignSelf: 'center',
        }}
      />
      <DialogSubHeader style={{ marginTop: '12px' }}>{t('SettingsIndex.testing_title')}</DialogSubHeader>
      <span style={{ color: UI_COLORS.textBody }}>
        {t('Store.store_testing_cta')}{' '}
        <Focusable
          style={{ display: 'inline' }}
          onActivate={() => Navigation.NavigateToExternalWeb(REPO_URL)}
          onOKButton={() => Navigation.NavigateToExternalWeb(REPO_URL)}
        >
          <ExternalLink
            href={REPO_URL}
            target="_blank"
            style={{
              color: UI_COLORS.accentBlueHi,
              textDecoration: 'underline',
            }}
          >
            {REPO_LABEL}
          </ExternalLink>
        </Focusable>
      </span>
      <DialogSubHeader style={{ marginTop: '12px' }}>{t('Store.store_contrib.label')}</DialogSubHeader>
      <span style={{ color: UI_COLORS.textBody }}>{t('Store.store_contrib.desc')}</span>
      <DialogSubHeader style={{ marginTop: '12px' }}>{t('Store.store_source.label')}</DialogSubHeader>
      <span style={{ color: UI_COLORS.textBody }}>{t('Store.store_source.desc')}</span>
    </Focusable>
  );
};

export default StorePage;
