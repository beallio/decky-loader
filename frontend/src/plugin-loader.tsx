import { ToastNotification } from '@decky/api';
import {
  EUIMode,
  ModalRoot,
  Navigation,
  PanelSection,
  PanelSectionRow,
  QuickAccessTab,
  findSP,
  joinClassNames,
  quickAccessMenuClasses,
  showModal,
  sleep,
  vrDashboardClasses,
} from '@decky/ui';
import { FC, lazy } from 'react';
import { FaDownload, FaExclamationCircle, FaExclamationTriangle, FaPlug } from 'react-icons/fa';

import { openCancellableFilePicker } from './cancellablePicker';
import type { FilePickerResult } from './cancellablePicker';
import DeckyIcon from './components/DeckyIcon';
import { DeckyState, DeckyStateContextProvider, UserInfo, useDeckyState } from './components/DeckyState';
import { File, FileSelectionType } from './components/modals/filepicker';
import { deinitFilepickerPatches, initFilepickerPatches } from './components/modals/filepicker/patches';
import MultiplePluginsInstallModal from './components/modals/MultiplePluginsInstallModal';
import PluginDisableModal from './components/modals/PluginDisableModal';
import PluginInstallModal from './components/modals/PluginInstallModal';
import PluginUninstallModal from './components/modals/PluginUninstallModal';
import RootPluginConfirmModal from './components/modals/RootPluginConfirmModal';
import NotificationBadge from './components/NotificationBadge';
import PluginErrorActions from './components/PluginErrorActions';
import PluginView from './components/PluginView';
import { QuickAccessVisibleStateProvider, useQuickAccessVisible } from './components/QuickAccessVisibleState';
import WithSuspense from './components/WithSuspense';
import ErrorBoundaryHook from './errorboundary-hook';
import { FrozenPluginService } from './frozen-plugins-service';
import { HiddenPluginsService } from './hidden-plugins-service';
import RouterHook from './hooks/router';
import TabsHook from './hooks/tabs';
import Toaster from './hooks/toaster';
import VRDashboardBarHook from './hooks/vr-dashboard-bar';
import Logger from './logger';
import { NotificationService } from './notification-service';
import { DisabledPlugin, InstallType, Plugin, PluginLoadType } from './plugin';
import { reconcilePluginOrder } from './pluginOrder';
import { TestingRecord, TestingRecords, activeTestingRecord } from './pluginTesting';
import { RightStickNavigationService } from './right-stick-navigation';
import { PluginUpdateMapping, checkForPluginUpdatesWithStatus } from './store';
import { createUpdateCheckDeduplicator } from './storeSources';
import { getVersionInfo } from './updater';
import { getPluginDisplayName } from './utils/pluginHelpers';
import { getSetting, setSetting } from './utils/settings';
import TranslationHelper, { TranslationClass } from './utils/TranslationHelper';

const StorePage = lazy(() => import('./components/store/Store'));
const SettingsPage = lazy(() => import('./components/settings'));

const FilePicker = lazy(() => import('./components/modals/filepicker'));

declare global {
  interface Window {
    __DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit?: {
      connect: (version: number, key: string) => any; // Returns the backend API used above, no real point adding types to this.
    };
  }
}

/** Map of event names to event listeners */
type listenerMap = Map<string, Set<(...args: any) => any>>;

interface DeckyRequestInit extends RequestInit {
  excludedHeaders: string[];
}

const callPluginMethod = DeckyBackend.callable<[pluginName: string, method: string, ...args: any], any>(
  'loader/call_plugin_method',
);

class PluginLoader extends Logger {
  private plugins: Plugin[] = [];
  public errorBoundaryHook: ErrorBoundaryHook = new ErrorBoundaryHook();
  private tabsHook: TabsHook = new TabsHook();
  private vrDashboardBarHook: VRDashboardBarHook = new VRDashboardBarHook(); // TODO public? unsure
  public routerHook: RouterHook = new RouterHook();
  public toaster: Toaster = new Toaster();
  private deckyState: DeckyState = new DeckyState();
  // stores a map of plugin names to all their event listeners
  private pluginEventListeners: Map<string, listenerMap> = new Map();

  public frozenPluginsService = new FrozenPluginService(this.deckyState);
  public hiddenPluginsService = new HiddenPluginsService(this.deckyState);
  public notificationService = new NotificationService(this.deckyState);
  public rightStickNavigationService = new RightStickNavigationService();

  private reloadLock: boolean = false;
  // stores a list of plugin names which requested to be reloaded
  private pluginReloadQueue: {
    name: string;
    version?: string;
    loadType: PluginLoadType;
    backendError?: string | null;
  }[] = [];

  private loaderUpdateToast?: ToastNotification;
  private pluginUpdateToast?: ToastNotification;
  private pluginUpdateChecker = createUpdateCheckDeduplicator<PluginUpdateMapping | null>(async () => {
    try {
      const frozenPlugins = this.deckyState.publicState().frozenPlugins;
      const { updates, complete } = await checkForPluginUpdatesWithStatus(
        this.deckyState.publicState().installedPlugins.filter((p) => !frozenPlugins.includes(p.name)),
      );
      this.deckyState.setUpdates(updates);
      return { value: updates, complete };
    } catch (error) {
      this.error('Failed to check for plugin updates', error);
      return { value: null, complete: false };
    }
  });

  constructor() {
    super(PluginLoader.name);

    DeckyBackend.addEventListener('loader/notify_updates', this.notifyUpdates.bind(this));
    DeckyBackend.addEventListener('loader/import_plugin', (...args: Parameters<PluginLoader['importPlugin']>) => {
      this.refreshPluginMainErrors();
      return this.importPlugin(...args);
    });
    DeckyBackend.addEventListener('loader/plugin_main_error', this.refreshPluginMainErrors.bind(this));
    DeckyBackend.addEventListener('loader/unload_plugin', this.unloadPlugin.bind(this));
    DeckyBackend.addEventListener('loader/disable_plugin', this.doDisablePlugin.bind(this));
    // Fork: a disabled plugin gets no import event, but Settings still needs its new version.
    DeckyBackend.addEventListener('loader/plugin_download_finish', (name: string, version: string | null) => {
      const { disabledPlugins } = this.deckyState.publicState();
      if (disabledPlugins.some((p) => p.name === name)) {
        this.deckyState.setDisabledPlugins(
          disabledPlugins.map((p) => (p.name === name ? { name, version: version ?? undefined } : p)),
        );
      }
    });
    DeckyBackend.addEventListener('loader/add_plugin_install_prompt', this.addPluginInstallPrompt.bind(this));
    DeckyBackend.addEventListener(
      'loader/add_multiple_plugins_install_prompt',
      this.addMultiplePluginsInstallPrompt.bind(this),
    );
    DeckyBackend.addEventListener('loader/root_plugin_install_prompt', this.addRootPluginInstallPrompt.bind(this));
    DeckyBackend.addEventListener('loader/plugin_testing_changed', (records: TestingRecords) => {
      this.deckyState.setTestingBuilds(records);
      this.checkPluginUpdates();
    });
    DeckyBackend.addEventListener('updater/update_download_percentage', () => {
      this.deckyState.setIsLoaderUpdating(true);
    });
    DeckyBackend.addEventListener(`loader/plugin_event`, this.pluginEventListener);

    this.tabsHook.init();
    this.vrDashboardBarHook.init();

    const TabBadge = ({ vr }: { vr?: boolean }) => {
      const { updates, hasLoaderUpdate } = useDeckyState();
      return <NotificationBadge vr={vr} show={(updates && updates.size > 0) || hasLoaderUpdate} />;
    };

    this.tabsHook.add({
      id: QuickAccessTab.Decky,
      title: null,
      content: (
        <DeckyStateContextProvider deckyState={this.deckyState}>
          <PluginView />
        </DeckyStateContextProvider>
      ),
      icon: (
        <DeckyStateContextProvider deckyState={this.deckyState}>
          <FaPlug />
          <TabBadge />
        </DeckyStateContextProvider>
      ),
    });

    this.vrDashboardBarHook.addRightSideButton({
      id: 999,
      tooltip: 'Decky',
      popupContents: (
        <QuickAccessVisibleStateProvider initialVal={true}>
          {' '}
          {/*for compat only, these don't render when inactive*/}
          <DeckyStateContextProvider deckyState={this.deckyState}>
            <div className={joinClassNames(vrDashboardClasses.DashboardBarPopupContents)}>
              <PluginView vr={true} />
            </div>
          </DeckyStateContextProvider>
        </QuickAccessVisibleStateProvider>
      ),
      children: (
        <DeckyStateContextProvider deckyState={this.deckyState}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            className={'deckyVRIcon'}
          >
            <FaPlug style={{ marginRight: '0px' }} />
            <TabBadge vr={true} />
            <style>
              {`
                div:has(>.deckyVRIcon) {
                  overflow: visible !important;
                }
              `}
            </style>
          </div>
        </DeckyStateContextProvider>
      ),
    });

    this.routerHook.addRoute('/decky/store', () => (
      <DeckyStateContextProvider deckyState={this.deckyState}>
        <WithSuspense route={true}>
          <StorePage />
        </WithSuspense>
      </DeckyStateContextProvider>
    ));
    this.routerHook.addRoute('/decky/settings', () => {
      return (
        <DeckyStateContextProvider deckyState={this.deckyState}>
          <WithSuspense route={true}>
            <SettingsPage />
          </WithSuspense>
        </DeckyStateContextProvider>
      );
    });

    initFilepickerPatches();

    this.initPluginBackendAPI();

    Promise.all([
      this.getUserInfo(),
      this.updateVersion(),
      // Before the first update check, which must know the pull request builds.
      getSetting<TestingRecords>('pluginTestingBuilds', {}).then((records) =>
        this.deckyState.setTestingBuilds(records),
      ),
    ])
      .then(() => this.loadPlugins())
      .then(() => this.log('Initialized'))
      .then(() => {
        this.notifySupportStatus();
      }) // TODO safeguard this
      .then(() => sleep(30000)) // Internet might not immediately be up
      .then(() => {
        if (!this.pluginUpdateChecker.hasCompleteResult()) return this.checkPluginUpdates();
        return null;
      });
  }

  private checkForSP(): boolean {
    try {
      return !!findSP();
    } catch (e) {
      this.warn('Error checking for SP tab', e);
      return false;
    }
  }

  private async runCrashChecker() {
    const spExists = this.checkForSP();
    await sleep(5000);
    if (spExists && !this.checkForSP()) {
      // SP died after plugin loaded. Give up and let the loader's crash loop detection handle it.
      this.error('SP died during startup. Restarting webhelper.');
      await this.restartWebhelper();
    }
  }

  private getPluginsFromBackend = DeckyBackend.callable<
    [],
    {
      name: string;
      version: string;
      load_type: PluginLoadType;
      disabled: boolean;
      error?: string | null;
      main_error?: string;
    }[]
  >('loader/get_plugins');

  // Fork: the backend's list is the truth; a failure can arrive before or after the import event.
  private async refreshPluginMainErrors() {
    try {
      const plugins = await this.getPluginsFromBackend();
      const known = this.deckyState.publicState().pluginMainErrors;
      const errors = Object.fromEntries(plugins.flatMap((p) => (p.main_error ? [[p.name, p.main_error]] : [])));
      this.deckyState.setPluginMainErrors(errors);
      // Also covers failures from before this page connected.
      for (const [name, error] of Object.entries(errors)) {
        if (known[name] === error) continue;
        this.toaster.toast({
          title: (
            <TranslationHelper
              transClass={TranslationClass.PLUGIN_LOADER}
              transText="plugin_load_error.toast"
              i18nArgs={{ name }}
            />
          ),
          body: error,
          icon: <FaExclamationCircle />,
        });
      }
    } catch (e) {
      this.error('Failed to read plugin startup errors', e);
    }
  }

  private restartWebhelper = DeckyBackend.callable<[], void>('utilities/restart_webhelper');

  private async loadPlugins() {
    let registration: any;
    const uiMode = await new Promise(
      (r) =>
        (registration = SteamClient.UI.RegisterForUIModeChanged((mode: EUIMode) => {
          r(mode);
          registration.unregister();
        })),
    );
    if (uiMode == EUIMode.GamePad) {
      // wait for SP window to exist before loading plugins
      while (!findSP()) {
        await sleep(100);
      }
    }
    this.runCrashChecker();
    const plugins = await this.getPluginsFromBackend();
    const pluginLoadPromises = [];
    const disabledPlugins: DisabledPlugin[] = [];
    const loadStart = performance.now();
    for (const plugin of plugins) {
      if (plugin.disabled) {
        disabledPlugins.push({ name: plugin.name, version: plugin.version });
      } else {
        if (!this.hasPlugin(plugin.name))
          pluginLoadPromises.push(
            this.importPlugin(plugin.name, plugin.version, plugin.load_type, false, undefined, plugin.error),
          );
      }
    }
    this.deckyState.setDisabledPlugins(disabledPlugins);
    await Promise.all(pluginLoadPromises);
    const loadEnd = performance.now();
    this.log(`Loaded ${plugins.length} plugins in ${loadEnd - loadStart}ms`);

    this.refreshPluginMainErrors();
    this.completePluginOrder(plugins.map((plugin) => plugin.name));
    this.checkPluginUpdates();
  }

  // Fork: a name missing from the saved order would move behind each later install after a restart.
  private async completePluginOrder(names: string[]) {
    try {
      const saved = await getSetting<string[]>('pluginOrder', []);
      const complete = reconcilePluginOrder(saved, names);
      if (complete === saved) return;
      await setSetting('pluginOrder', complete);
      this.deckyState.setPluginOrder(complete);
    } catch (e) {
      this.error('Failed to complete the plugin order', e);
    }
  }

  private async notifySupportStatus() {
    await this.routerHook.waitForUnlock();
    if (!this.deckyState.publicState().versionInfo?.supported) {
      this.toaster.toast({
        title: <TranslationHelper transClass={TranslationClass.PLUGIN_LOADER} transText="decky_unsupported" />,
        body: <TranslationHelper transClass={TranslationClass.PLUGIN_LOADER} transText="decky_unsupported_body" />,
        logo: <DeckyIcon />,
        icon: <FaExclamationTriangle />,
        onClick: () => Navigation.Navigate('/decky/settings'),
      });
    }
  }

  public async getUserInfo() {
    const userInfo = await DeckyBackend.call<[], UserInfo>('utilities/get_user_info');
    setSetting('user_info.user_home', userInfo.path);
  }

  public async getCurrentVersion(): Promise<string> {
    const cached = this.deckyState.publicState().versionInfo?.current;
    if (cached) return cached;
    return (await this.updateVersion()).current;
  }

  public async updateVersion() {
    const versionInfo = await getVersionInfo();
    this.deckyState.setVersionInfo(versionInfo);

    return versionInfo;
  }

  public async notifyUpdates() {
    const versionInfo = await this.updateVersion();
    if (versionInfo?.remote && versionInfo?.remote?.tag_name != versionInfo?.current) {
      this.deckyState.setHasLoaderUpdate(true);
      if (this.notificationService.shouldNotify('deckyUpdates')) {
        this.loaderUpdateToast && this.loaderUpdateToast.dismiss();
        await this.routerHook.waitForUnlock();
        this.loaderUpdateToast = this.toaster.toast({
          title: <TranslationHelper transClass={TranslationClass.PLUGIN_LOADER} transText="decky_title" />,
          body: (
            <TranslationHelper
              transClass={TranslationClass.PLUGIN_LOADER}
              transText="decky_update_available"
              i18nArgs={{ tag_name: versionInfo?.remote?.tag_name }}
            />
          ),
          logo: <DeckyIcon />,
          icon: <FaDownload />,
          onClick: () => Navigation.Navigate('/decky/settings'),
        });
      }
    }
    await sleep(7000);
    await this.notifyPluginUpdates();
  }

  public async checkPluginUpdates(options?: { maxAgeMs?: number }): Promise<PluginUpdateMapping | null> {
    return this.pluginUpdateChecker.check(options?.maxAgeMs);
  }

  public async notifyPluginUpdates() {
    const updates = await this.checkPluginUpdates({ maxAgeMs: 15_000 });
    if (updates && updates.size > 0 && this.notificationService.shouldNotify('pluginUpdates')) {
      this.pluginUpdateToast && this.pluginUpdateToast.dismiss();
      this.pluginUpdateToast = this.toaster.toast({
        title: <TranslationHelper transClass={TranslationClass.PLUGIN_LOADER} transText="decky_title" />,
        body: (
          <TranslationHelper
            transClass={TranslationClass.PLUGIN_LOADER}
            transText="plugin_update"
            i18nArgs={{ count: updates.size }}
          />
        ),
        logo: <DeckyIcon />,
        icon: <FaDownload />,
        onClick: () => Navigation.Navigate('/decky/settings/plugins'),
      });
    }
  }

  public addPluginInstallPrompt(
    artifact: string,
    version: string,
    request_id: string,
    hash: string | false | null,
    install_type: number,
    testing: TestingRecord | null = null,
    source: string | null = null,
  ) {
    const { installedPlugins, testingBuilds } = this.deckyState.publicState();
    showModal(
      <PluginInstallModal
        testing={testing}
        leavesTesting={
          !testing && installedPlugins.some((p) => p.name === artifact && activeTestingRecord(testingBuilds, p))
        }
        artifact={artifact}
        version={version}
        source={source}
        hash={hash}
        installType={install_type}
        disabled={this.deckyState.publicState().disabledPlugins.some((p) => p.name === artifact)}
        onOK={() => DeckyBackend.call<[string]>('utilities/confirm_plugin_install', request_id)}
        onCancel={() => DeckyBackend.call<[string]>('utilities/cancel_plugin_install', request_id)}
      />,
    );
  }

  public addRootPluginInstallPrompt(
    name: string,
    version: string,
    request_id: string,
    install_type: InstallType,
    artifact_host: string,
    valid_seconds: number,
  ) {
    showModal(
      <RootPluginConfirmModal
        name={name}
        version={version}
        installType={install_type}
        artifactHost={artifact_host}
        validSeconds={valid_seconds}
        onAnswer={(password) =>
          password === null
            ? DeckyBackend.call<[string]>('utilities/cancel_root_plugin_install', request_id)
            : DeckyBackend.call<[string, string]>('utilities/confirm_root_plugin_install', request_id, password)
        }
      />,
    );
  }

  public addMultiplePluginsInstallPrompt(
    request_id: string,
    requests: { name: string; version: string; hash: string | false | null; install_type: InstallType }[],
  ) {
    showModal(
      <MultiplePluginsInstallModal
        requests={requests}
        disabledPlugins={this.deckyState.publicState().disabledPlugins}
        onOK={() => DeckyBackend.call<[string]>('utilities/confirm_plugin_install', request_id)}
        onCancel={() => DeckyBackend.call<[string]>('utilities/cancel_plugin_install', request_id)}
      />,
    );
  }

  public uninstallPlugin(name: string, title: string, buttonText: string, description: string) {
    showModal(
      <PluginUninstallModal
        name={name}
        title={title}
        buttonText={buttonText}
        description={description}
        deckyState={this.deckyState}
      />,
    );
  }

  public disablePlugin(name: string, title: string, buttonText: string, description: string) {
    showModal(<PluginDisableModal name={name} title={title} buttonText={buttonText} description={description} />);
  }

  public hasPlugin(name: string) {
    return Boolean(this.plugins.find((plugin) => plugin.name == name));
  }

  public dismountAll() {
    for (const plugin of this.plugins) {
      this.log(`Dismounting ${getPluginDisplayName(plugin.name, plugin.version)}`);
      plugin.onDismount?.();
    }
  }

  public init() {
    getSetting('developer.enabled', false).then((val) => {
      if (val) import('./developer').then((developer) => developer.startup());
    });

    // Grab and set plugin order
    getSetting<string[]>('pluginOrder', []).then((pluginOrder) => {
      this.debug('pluginOrder: ', pluginOrder);
      this.deckyState.setPluginOrder(pluginOrder);
    });

    // Grab and set sort plugins setting
    getSetting<boolean>('sortPlugins', false).then((sortPlugins) => {
      this.debug('sortPlugins: ', sortPlugins);
      this.deckyState.setSortPlugins(sortPlugins);
    });

    this.frozenPluginsService.init();
    this.hiddenPluginsService.init();
    this.notificationService.init();
    this.rightStickNavigationService.init();
  }

  public deinit() {
    this.rightStickNavigationService.deinit();
    this.routerHook.removeRoute('/decky/store');
    this.routerHook.removeRoute('/decky/settings');
    deinitFilepickerPatches();
    this.routerHook.deinit();
    this.tabsHook.deinit();
    this.vrDashboardBarHook.deinit();
    this.toaster.deinit();
    this.errorBoundaryHook.deinit();
  }

  public doDisablePlugin(name: string) {
    const plugin = this.plugins.find((plugin) => plugin.name === name);
    if (plugin == undefined) return;

    plugin?.onDismount?.();
    this.plugins = this.plugins.filter((p) => p !== plugin);
    this.deckyState.setDisabledPlugins([
      ...this.deckyState.publicState().disabledPlugins,
      { name: plugin.name, version: plugin.version },
    ]);
    this.deckyState.setPlugins(this.plugins);
  }

  public unloadPlugin(name: string, skipStateUpdate: boolean = false) {
    const plugin = this.plugins.find((plugin) => plugin.name === name);
    plugin?.onDismount?.();
    this.plugins = this.plugins.filter((p) => p !== plugin);
    if (!skipStateUpdate) this.deckyState.setPlugins(this.plugins);
  }

  public async importPlugin(
    name: string,
    version?: string | undefined,
    loadType: PluginLoadType = PluginLoadType.ESMODULE_V1,
    useQueue: boolean = true,
    timeoutMS?: number,
    backendError?: string | null,
  ) {
    if (useQueue && this.reloadLock) {
      this.log(`Reload currently in progress, adding ${getPluginDisplayName(name, version)} to queue`);
      this.pluginReloadQueue.push({ name, version: version, loadType, backendError });
      return;
    }

    try {
      if (useQueue) this.reloadLock = true;
      this.log(`Trying to load ${getPluginDisplayName(name, version)}`);

      this.unloadPlugin(name, true);
      const startTime = performance.now();

      await this.importReactPlugin(name, version, loadType, timeoutMS, backendError);
      const endTime = performance.now();

      this.deckyState.setDisabledPlugins(this.deckyState.publicState().disabledPlugins.filter((d) => d.name !== name));
      this.deckyState.setPlugins(this.plugins);
      this.log(`Loaded ${getPluginDisplayName(name, version)} in ${endTime - startTime}ms`);
    } catch (e) {
      throw e;
    } finally {
      if (useQueue) {
        this.reloadLock = false;
        const nextPlugin = this.pluginReloadQueue.shift();
        if (nextPlugin) {
          this.importPlugin(
            nextPlugin.name,
            nextPlugin.version,
            nextPlugin.loadType,
            true,
            timeoutMS,
            nextPlugin.backendError,
          );
        }
      }
    }
  }

  private async importReactPlugin(
    name: string,
    version?: string,
    loadType: PluginLoadType = PluginLoadType.ESMODULE_V1,
    timeoutMS?: number,
    backendError?: string | null,
  ) {
    let spExists = this.checkForSP();
    const timeoutException = new Error(
      `${name} failed to load within ${timeoutMS ? `${timeoutMS / 1000} second` : ''} time limit`,
    );
    let timeout: number | undefined;

    try {
      if (backendError) throw new Error(backendError);
      switch (loadType) {
        case PluginLoadType.ESMODULE_V1:
          const importJS = () => import(`http://127.0.0.1:1337/plugins/${name}/dist/index.js?t=${Date.now()}`);

          const promise =
            timeoutMS === undefined
              ? importJS()
              : Promise.race([
                  importJS(),
                  new Promise((_, reject) => (timeout = setTimeout(() => reject(timeoutException), timeoutMS))),
                ]);

          const plugin_exports = await promise;
          let plugin = plugin_exports.default();

          this.plugins.push({
            ...plugin,
            name: name,
            version: version,
            loadType,
          });
          break;

        case PluginLoadType.LEGACY_EVAL_IIFE:
          const fetchJS = async () => {
            const controller = new AbortController();
            const { signal } = controller;

            if (timeoutMS !== undefined) timeout = setTimeout(() => controller.abort(), timeoutMS);

            try {
              return await fetch(`http://127.0.0.1:1337/plugins/${name}/frontend_bundle`, {
                credentials: 'include',
                headers: {
                  'X-Decky-Auth': deckyAuthToken,
                },
                signal,
              });
            } catch (e: any) {
              throw 'name' in e && e.name === 'AbortError' ? timeoutException : e;
            }
          };

          let res = await fetchJS();
          if (res.ok) {
            let plugin_export: (serverAPI: any) => Plugin = await eval(
              (await res.text()) + `\n//# sourceURL=decky://decky/legacy_plugin/${encodeURIComponent(name)}/index.js`,
            );
            let plugin = plugin_export(this.createLegacyPluginAPI(name));
            this.plugins.push({
              ...plugin,
              name: name,
              version: version,
              loadType,
            });
          } else throw new Error(`${getPluginDisplayName(name, version)} frontend_bundle not OK`);
          break;

        default:
          throw new Error(`${getPluginDisplayName(name, version)} has no defined loadType.`);
      }
    } catch (e) {
      if (e === timeoutException) throw timeoutException;

      this.error(`Error loading plugin ${getPluginDisplayName(name, version)}`, e);

      const TheError: FC<{}> = () => (
        <PanelSection>
          <PanelSectionRow>
            <div className={quickAccessMenuClasses.FriendsTitle} style={{ display: 'flex', justifyContent: 'center' }}>
              <TranslationHelper transClass={TranslationClass.PLUGIN_LOADER} transText="error" />
            </div>
          </PanelSectionRow>
          <PanelSectionRow>
            <pre style={{ overflowX: 'scroll', whiteSpace: backendError ? 'pre-wrap' : undefined }}>
              <code>{backendError ? backendError : e instanceof Error ? '' + e.stack : JSON.stringify(e)}</code>
            </pre>
          </PanelSectionRow>
          <PanelSectionRow>
            <div>
              <TranslationHelper
                transClass={TranslationClass.PLUGIN_LOADER}
                transText={backendError ? 'plugin_backend_error' : 'plugin_error_uninstall'}
                i18nArgs={{ name: name }}
              />
            </div>
          </PanelSectionRow>
          {backendError && <PluginErrorActions name={name} />}
        </PanelSection>
      );
      this.plugins.push({
        name: name,
        version: version,
        content: <TheError />,
        icon: <FaExclamationCircle />,
        loadType,
      });
      this.toaster.toast({
        title: (
          <TranslationHelper
            transClass={TranslationClass.PLUGIN_LOADER}
            transText="plugin_load_error.toast"
            i18nArgs={{ name: name }}
          />
        ),
        body: '' + e,
        icon: <FaExclamationCircle />,
      });
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }

    if (spExists && !this.checkForSP()) {
      // SP died after plugin loaded. Give up and let the loader's crash loop detection handle it.
      this.error('SP died after loading plugin. Restarting webhelper.');
      await this.restartWebhelper();
    }
  }

  async callServerMethod(methodName: string, args = {}) {
    this.warn(
      `Calling ${methodName} via callServerMethod, which is deprecated and will be removed in a future release. Please switch to the backend API.`,
    );
    return await DeckyBackend.call<[methodName: string, kwargs: any], any>(
      'utilities/_call_legacy_utility',
      methodName,
      args,
    );
  }

  openFilePickerLegacy(startPath: string, selectFiles?: boolean, regex?: RegExp): Promise<FilePickerResult> {
    this.warn('openFilePicker is deprecated and will be removed. Please migrate to openFilePickerV2');
    if (selectFiles) {
      return this.openFilePicker(FileSelectionType.FILE, startPath, true, true, regex);
    } else {
      return this.openFilePicker(FileSelectionType.FOLDER, startPath, false, true, regex);
    }
  }

  openFilePicker(
    select: FileSelectionType,
    startPath: string,
    includeFiles?: boolean,
    includeFolders?: boolean,
    filter?: RegExp | ((file: File) => boolean),
    extensions?: string[],
    showHiddenFiles?: boolean,
    allowAllFiles?: boolean,
    max?: number,
    signal?: AbortSignal,
  ): Promise<FilePickerResult> {
    return openCancellableFilePicker(signal, (submit, cancel) => {
      const Content = ({ closeModal }: { closeModal?: () => void }) => (
        // Purposely outside of the FilePicker component as lazy-loaded ModalRoots don't focus correctly
        <ModalRoot
          onCancel={() => {
            cancel();
            closeModal?.();
          }}
        >
          <WithSuspense>
            <FilePicker
              startPath={startPath}
              includeFiles={includeFiles}
              includeFolders={includeFolders}
              filter={filter}
              validFileExtensions={extensions}
              allowAllFiles={allowAllFiles}
              defaultHidden={showHiddenFiles}
              onSubmit={submit}
              closeModal={closeModal}
              fileSelType={select}
              max={max}
            />
          </WithSuspense>
        </ModalRoot>
      );
      return showModal(<Content />);
    });
  }

  // Useful for audio/video streams
  getExternalResourceURL(url: string) {
    return `http://127.0.0.1:1337/fetch?auth=${deckyAuthToken}&fetch_url=${encodeURIComponent(url)}`;
  }

  // Same syntax as fetch but only supports the url-based syntax and an object for headers since it's the most common usage pattern
  fetchNoCors(input: string, init?: DeckyRequestInit & { catalog?: boolean }): Promise<Response> {
    const { headers: initHeaders = {}, catalog = false, ...restOfInit } = init || {};
    const getPrefixedHeaders = () => {
      let prefixedInitHeaders: { [name: string]: any } = {};
      for (const [key, value] of Object.entries(initHeaders)) {
        prefixedInitHeaders[`X-Decky-Header-${key}`] = value;
      }
      return prefixedInitHeaders;
    };
    const headers: { [name: string]: string } = getPrefixedHeaders();

    if (init?.excludedHeaders) {
      headers['X-Decky-Fetch-Excluded-Headers'] = init.excludedHeaders.join(', ');
    }

    return fetch(this.getExternalResourceURL(input) + (catalog ? '&catalog=true' : ''), {
      ...restOfInit,
      credentials: 'include',
      headers,
    });
  }

  async legacyFetchNoCors(url: string, request: any = {}) {
    let method: string;
    const req = { headers: {}, ...request, data: request.body };
    req?.body && delete req.body;
    if (!request.method) {
      method = 'POST';
    } else {
      method = request.method;
      delete req.method;
    }
    try {
      const ret = await DeckyBackend.call<
        [method: string, url: string, extra_opts?: any],
        { status: number; headers: { [key: string]: string }; body: string }
      >('utilities/http_request', method, url, req);
      return { success: true, result: ret };
    } catch (e) {
      return { success: false, result: e?.toString() };
    }
  }

  initPluginBackendAPI() {
    // Things will break *very* badly if plugin code touches this outside of @decky/api, so lets make that clear.
    window.__DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit = {
      connect: (version: number, pluginName: string) => {
        if (version < 1 || version > 3) {
          console.warn(`Plugin ${pluginName} requested unsupported api version ${version}.`);
        }

        const eventListeners: listenerMap = new Map();
        this.pluginEventListeners.set(pluginName, eventListeners);

        const backendAPI = {
          call: (methodName: string, ...args: any) => {
            return callPluginMethod(pluginName, methodName, ...args);
          },
          callable: (methodName: string) => {
            return (...args: any) => callPluginMethod(pluginName, methodName, ...args);
          },
          addEventListener: (event: string, listener: (...args: any) => any) => {
            if (!eventListeners.has(event)) {
              eventListeners.set(event, new Set([listener]));
            } else {
              eventListeners.get(event)?.add(listener);
            }
            return listener;
          },
          removeEventListener: (event: string, listener: (...args: any) => any) => {
            if (eventListeners.has(event)) {
              const set = eventListeners.get(event);
              set?.delete(listener);
            }
          },
          openFilePicker: this.openFilePicker.bind(this),
          executeInTab: DeckyBackend.callable<
            [tab: String, runAsync: Boolean, code: string],
            { success: boolean; result: any }
          >('utilities/execute_in_tab'),
          fetchNoCors: this.fetchNoCors.bind(this),
          getExternalResourceURL: this.getExternalResourceURL.bind(this),
          injectCssIntoTab: DeckyBackend.callable<[tab: string, style: string], string>(
            'utilities/inject_css_into_tab',
          ),
          removeCssFromTab: DeckyBackend.callable<[tab: string, cssId: string]>('utilities/remove_css_from_tab'),
          routerHook: this.routerHook,
          toaster: this.toaster,
          _version: 1,
        } as any;

        if (version >= 2) {
          backendAPI._version = 2;
          backendAPI.useQuickAccessVisible = useQuickAccessVisible;
        }

        if (version >= 3) {
          backendAPI._version = 3;
          backendAPI.tabsHook = this.tabsHook;
        }

        // Note: version info not available at connection time
        this.debug(`Plugin ${pluginName} connected to loader API.`);
        return backendAPI;
      },
    };
  }

  pluginEventListener = (data: { plugin: string; event: string; args: any }) => {
    const { plugin, event, args } = data;
    this.debug(`Recieved plugin event ${event} for ${plugin} with args`, args);
    if (!this.pluginEventListeners.has(plugin)) {
      this.warn(`plugin ${plugin} does not have event listeners`);
      return;
    }
    const eventListeners = this.pluginEventListeners.get(plugin)!;
    if (eventListeners.has(event)) {
      for (const listener of eventListeners.get(event)!) {
        (async () => {
          try {
            await listener(...args);
          } catch (e) {
            this.error(`error in event ${event}`, e, listener);
          }
        })();
      }
    }
  };

  createLegacyPluginAPI(pluginName: string) {
    const pluginAPI = {
      routerHook: this.routerHook,
      toaster: this.toaster,
      // Legacy
      callServerMethod: this.callServerMethod.bind(this),
      openFilePicker: this.openFilePickerLegacy.bind(this),
      openFilePickerV2: this.openFilePicker.bind(this),
      // Legacy
      async callPluginMethod(methodName: string, args = {}) {
        return DeckyBackend.call<[pluginName: string, methodName: string, kwargs: any], any>(
          'loader/call_legacy_plugin_method',
          pluginName,
          methodName,
          args,
        );
      },
      fetchNoCors: this.legacyFetchNoCors.bind(this),
      executeInTab: DeckyBackend.callable<
        [tab: String, runAsync: Boolean, code: string],
        { success: boolean; result: any }
      >('utilities/execute_in_tab'),
      injectCssIntoTab: DeckyBackend.callable<[tab: string, style: string], string>('utilities/inject_css_into_tab'),
      removeCssFromTab: DeckyBackend.callable<[tab: string, cssId: string]>('utilities/remove_css_from_tab'),
    };

    return pluginAPI;
  }
}

export default PluginLoader;
