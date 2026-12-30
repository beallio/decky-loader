import i18n from 'i18next';
import {
  CSSProperties,
  FunctionComponent,
  KeyboardEvent,
  ReactNode,
  useEffect,
  useReducer,
  useRef,
  useState,
} from 'react';

import { disablePlugin, uninstallPlugin } from '../plugin';
import { RecoveryDirection, TranslateFn, directionForKey, localizeText, nextFocusIndex } from '../recoveryLogic';
import { VerInfo, doRestart, doShutdown } from '../updater';
import { ValveReactErrorInfo, getLikelyErrorSourceFromValveReactError } from '../utils/errors';
import { useSetting } from '../utils/hooks/useSetting';

interface DeckyErrorBoundaryProps {
  error: ValveReactErrorInfo;
  errorKey: string;
  identifier: string;
  reset: () => void;
}

declare global {
  interface Window {
    SystemNetworkStore?: any;
  }
}

type SteamComponent = FunctionComponent<Record<string, unknown>>;

// Fork: keep the recovery page independent of @decky/ui and i18n so it works when either is broken.
function steamComponents(): { Focusable?: SteamComponent; Dropdown?: SteamComponent } {
  try {
    const host: unknown = globalThis;
    if (!host || typeof host !== 'object' || !('DFL' in host) || !host.DFL || typeof host.DFL !== 'object') {
      return {};
    }
    // Steam exports some components as forwardRef objects.
    const component = (value: unknown) =>
      typeof value === 'function' || (typeof value === 'object' && value !== null && 'render' in value)
        ? (value as SteamComponent)
        : undefined;
    const Focusable = component('Focusable' in host.DFL ? host.DFL.Focusable : undefined);
    const Dropdown = component('Dropdown' in host.DFL ? host.DFL.Dropdown : undefined);
    return { Focusable, Dropdown: Focusable && Dropdown };
  } catch {
    return {};
  }
}

const classes = {
  root: 'deckyErrorBoundary',
  likelyOccurred: 'likely-occured-msg',
  panel: 'panel-section',
  panelHeader: 'panel-header',
  tracePanel: 'deckyRecoveryTrace',
  rowList: 'row-list',
  rowItem: 'row-item',
  buttonDescRow: 'button-description-row',
  flexRowWGap: 'flex-row',
  marginBottom: 'margin-bottom',
  control: 'deckyRecoveryControl',
};

const vars = {
  scrollBarwidth: '18px',
  rootMarginLeft: '15px',
  panelXPadding: '20px',
};

const startCEFForwarding = DeckyBackend.callable('utilities/allow_remote_debugging');

function ipToString(ip: number) {
  return [(ip >>> 24) & 255, (ip >>> 16) & 255, (ip >>> 8) & 255, (ip >>> 0) & 255].join('.');
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const cx = (...names: Array<string | false | null | undefined>) => names.filter(Boolean).join(' ');

// Fork: same values as UpdateBranch in BranchSelect, without importing its @decky/ui dependency.
const updateBranches = [
  { value: 0, key: 'BranchSelect.update_channel.stable', fallback: 'Stable' },
  { value: 1, key: 'BranchSelect.update_channel.prerelease', fallback: 'Prerelease' },
  { value: 2, key: 'BranchSelect.update_channel.testing', fallback: 'Testing' },
] as const;

const RecoveryButton: FunctionComponent<{
  Focusable?: SteamComponent;
  autoFocus?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}> = ({ Focusable, autoFocus, disabled, onClick, children }) => {
  if (!Focusable) {
    return (
      <button
        type="button"
        data-recovery-control="button"
        autoFocus={autoFocus}
        disabled={disabled}
        className={classes.control}
        onClick={onClick}
      >
        {children}
      </button>
    );
  }
  return (
    <Focusable
      autoFocus={autoFocus}
      focusable={!disabled}
      className={classes.control}
      role="button"
      aria-disabled={disabled || undefined}
      onActivate={disabled ? undefined : onClick}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (!disabled && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          event.stopPropagation();
          onClick();
        }
      }}
    >
      {children}
    </Focusable>
  );
};

const DeckyErrorBoundary: FunctionComponent<DeckyErrorBoundaryProps> = ({ error, identifier, reset }) => {
  const [actionLog, addLogLine] = useReducer((log: string, line: string) => (log += '\n' + line), '');
  const [actionsEnabled, setActionsEnabled] = useState<boolean>(true);
  const [debugAllowed, setDebugAllowed] = useState<boolean>(true);
  // Intentionally doesn't use DeckyState.
  const [versionInfo, setVersionInfo] = useState<VerInfo>();
  const [errorSource, wasCausedByPlugin, shouldReportToValve] = getLikelyErrorSourceFromValveReactError(error);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const traceRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!shouldReportToValve) DeckyPluginLoader.errorBoundaryHook.temporarilyDisableReporting();
    DeckyPluginLoader.updateVersion().then(setVersionInfo);
  }, []);

  const [selectedBranch, setSelectedBranch] = useSetting<number>('branch', 0);
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [updateProgress, setUpdateProgress] = useState<number>(-1);
  const [versionToUpdateTo, setSetVersionToUpdateTo] = useState<string>('');

  useEffect(() => {
    const a = DeckyBackend.addEventListener('updater/update_download_percentage', (percentage) => {
      setUpdateProgress(percentage);
    });

    const b = DeckyBackend.addEventListener('updater/finish_download', () => {
      setUpdateProgress(-2);
    });

    return () => {
      DeckyBackend.removeEventListener('updater/update_download_percentage', a);
      DeckyBackend.removeEventListener('updater/finish_download', b);
    };
  }, []);

  let translate: TranslateFn | undefined;
  try {
    const instance: unknown = i18n;
    if (instance && typeof instance === 'object' && 't' in instance && typeof instance.t === 'function') {
      const translator = instance.t;
      translate = (key, options) => translator.call(instance, key, options);
    }
  } catch {
    translate = undefined;
  }
  const text = (key: string, fallback: string, params?: Record<string, string | number>) =>
    localizeText(translate, key, fallback, params);

  const { Focusable, Dropdown } = steamComponents();
  const branchLabels = updateBranches.map((branch) => ({
    ...branch,
    label: text(branch.key, branch.fallback),
  }));
  const selectBranch = (branch: number) => {
    setSelectedBranch(branch);
    setSetVersionToUpdateTo('');
  };

  const scrollTrace = (horizontal: number, vertical: number): boolean => {
    const node = traceRef.current;
    if (!node) return false;
    const left = node.scrollLeft;
    const top = node.scrollTop;
    if (horizontal) node.scrollLeft += horizontal * 120;
    if (vertical) node.scrollTop += vertical * 120;
    return node.scrollLeft !== left || node.scrollTop !== top;
  };

  const moveByDirection = (direction: RecoveryDirection): boolean => {
    if (direction === 'left') return scrollTrace(-1, 0);
    if (direction === 'right') return scrollTrace(1, 0);
    if (direction === 'up') return scrollTrace(0, -1);
    return scrollTrace(0, 1);
  };

  const handleFallbackKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as Element).tagName === 'SELECT') return;
    const direction = directionForKey(event.key);
    if (!direction) return;
    if (event.target === traceRef.current) {
      if (moveByDirection(direction)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (direction === 'left' || direction === 'right') {
        event.preventDefault();
        return;
      }
    }
    const root = rootRef.current;
    if (!root) return;
    const controls = Array.from(root.querySelectorAll<HTMLElement>('[data-recovery-control]:not([disabled])'));
    if (!controls.length) return;
    // Steam renders this page in another window than the loader's own document.
    const current = controls.indexOf(root.ownerDocument.activeElement as HTMLElement);
    const next = controls[nextFocusIndex(current, controls.length, direction)];
    if (!next) return;
    event.preventDefault();
    next.focus();
    next.scrollIntoView({ block: 'nearest' });
  };

  const tracePreStyle: CSSProperties = {
    margin: `8px calc(-1 * ${vars.panelXPadding})`,
    userSelect: 'auto',
    overflow: 'auto',
    maxHeight: '50vh',
    padding: `0px ${vars.panelXPadding}`,
    maskImage: `linear-gradient(to right, transparent, black ${vars.panelXPadding}, black calc(100% - ${vars.panelXPadding}), transparent)`,
  };

  const traceCode = (
    <code>
      {error.error.stack}
      {'\n\n'}
      {text('DeckyErrorBoundary.component_stack', 'Component Stack:')}
      {error.info.componentStack}
    </code>
  );

  const tracePanel = Focusable ? (
    <Focusable
      className={cx(classes.panel, classes.tracePanel)}
      focusable
      role="region"
      aria-label={text('DeckyErrorBoundary.trace', 'Trace')}
      onMoveUp={() => scrollTrace(0, -1)}
      onMoveDown={() => scrollTrace(0, 1)}
      onMoveLeft={() => scrollTrace(-1, 0)}
      onMoveRight={() => scrollTrace(1, 0)}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const direction = directionForKey(event.key);
        if (!direction) return;
        if (moveByDirection(direction)) event.preventDefault();
      }}
    >
      <div className={classes.panelHeader}>{text('DeckyErrorBoundary.trace', 'Trace')}</div>
      <pre ref={traceRef} style={tracePreStyle}>
        {traceCode}
      </pre>
    </Focusable>
  ) : (
    <div className={cx(classes.panel, classes.tracePanel)}>
      <div className={classes.panelHeader}>{text('DeckyErrorBoundary.trace', 'Trace')}</div>
      <pre ref={traceRef} tabIndex={0} data-recovery-control="trace" style={tracePreStyle}>
        {traceCode}
      </pre>
    </div>
  );

  const content = (
    <>
      <div className={classes.marginBottom}>
        {text('DeckyErrorBoundary.render_error', 'An error occurred while rendering this content.')}
      </div>
      <pre className={cx(classes.marginBottom)} style={{ marginTop: '0px' }}>
        <code>
          {identifier && text('DeckyErrorBoundary.error_reference', 'Error Reference: {{identifier}}', { identifier })}
          {versionInfo?.current &&
            `\n` +
              text('DeckyErrorBoundary.decky_version', 'Decky Version: {{version}}', {
                version: `${versionInfo.current}${versionInfo.supported ? '' : '[U]'}`,
              })}
        </code>
      </pre>
      <div className={cx(classes.likelyOccurred, classes.marginBottom)}>
        {text('DeckyErrorBoundary.likely_source', 'This error likely occurred in {{source}}.', {
          source: errorSource,
        })}
      </div>
      {actionLog?.length > 0 && (
        <pre>
          <code>
            {text('DeckyErrorBoundary.running_actions', 'Running actions...')}
            {actionLog}
          </code>
        </pre>
      )}
      {actionsEnabled && (
        <div className={classes.panel}>
          <div className={classes.flexRowWGap} style={{ alignItems: 'center', marginBottom: '8px' }}>
            <div className={classes.panelHeader}>{text('DeckyErrorBoundary.actions_title', 'Actions')}</div>
            <div style={{ fontSize: 'small', fontStyle: 'italic' }}>
              {text(
                'DeckyErrorBoundary.actions_hint',
                'Try these actions in order. Report unresolved problems at github.com/beallio/decky-loader/issues.',
              )}
            </div>
          </div>
          <div className={classes.rowList}>
            <div className={cx(classes.rowItem, classes.buttonDescRow)}>
              {text('DeckyErrorBoundary.retry_or_restart', 'Retry the action or restart')}
              <div className={classes.flexRowWGap}>
                <RecoveryButton Focusable={Focusable} autoFocus onClick={reset}>
                  {text('DeckyErrorBoundary.retry', 'Retry')}
                </RecoveryButton>
                <RecoveryButton
                  Focusable={Focusable}
                  onClick={() => {
                    addLogLine(text('DeckyErrorBoundary.restarting_steam', 'Restarting Steam...'));
                    SteamClient.User.StartRestart(false);
                  }}
                >
                  {text('DeckyErrorBoundary.restart_steam', 'Restart Steam')}
                </RecoveryButton>
                <RecoveryButton
                  Focusable={Focusable}
                  onClick={async () => {
                    setActionsEnabled(false);
                    addLogLine(text('DeckyErrorBoundary.restarting_decky', 'Restarting Decky...'));
                    doRestart();
                    await sleep(2000);
                    addLogLine(text('DeckyErrorBoundary.reloading_ui', 'Reloading UI...'));
                  }}
                >
                  {text('DeckyErrorBoundary.restart_decky', 'Restart Decky')}
                </RecoveryButton>
              </div>
            </div>
            {wasCausedByPlugin && (
              <div className={cx(classes.rowItem, classes.buttonDescRow)}>
                {text('DeckyErrorBoundary.disable_or_uninstall', 'Disable or uninstall the suspected plugin')}
                <div className={classes.flexRowWGap}>
                  <RecoveryButton
                    Focusable={Focusable}
                    onClick={async () => {
                      setActionsEnabled(false);
                      addLogLine(
                        text('DeckyErrorBoundary.disabling_plugin', 'Disabling {{name}}...', { name: errorSource }),
                      );
                      await disablePlugin(errorSource);
                      await sleep(1000);
                      addLogLine(text('DeckyErrorBoundary.restarting_decky', 'Restarting Decky...'));
                      doRestart();
                      await sleep(2000);
                      addLogLine(text('DeckyErrorBoundary.restarting_steam', 'Restarting Steam...'));
                      await sleep(500);
                      SteamClient.User.StartRestart(false);
                    }}
                  >
                    {text('DeckyErrorBoundary.disable_plugin', 'Disable {{name}}', { name: errorSource })}
                  </RecoveryButton>
                  <RecoveryButton
                    Focusable={Focusable}
                    onClick={async () => {
                      setActionsEnabled(false);
                      addLogLine(
                        text('DeckyErrorBoundary.uninstalling_plugin', 'Uninstalling {{name}}...', {
                          name: errorSource,
                        }),
                      );
                      await uninstallPlugin(errorSource);
                      await DeckyPluginLoader.frozenPluginsService.invalidate();
                      await DeckyPluginLoader.hiddenPluginsService.invalidate();
                      await sleep(1000);
                      addLogLine(text('DeckyErrorBoundary.restarting_decky', 'Restarting Decky...'));
                      doRestart();
                      await sleep(2000);
                      addLogLine(text('DeckyErrorBoundary.restarting_steam', 'Restarting Steam...'));
                      await sleep(500);
                      SteamClient.User.StartRestart(false);
                    }}
                  >
                    {text('DeckyErrorBoundary.uninstall_plugin', 'Uninstall {{name}}', { name: errorSource })}
                  </RecoveryButton>
                </div>
              </div>
            )}
            <div className={cx(classes.rowItem, classes.buttonDescRow)}>
              {text('DeckyErrorBoundary.disable_all_plugins_desc', 'Disable all plugins')}
              <RecoveryButton
                Focusable={Focusable}
                onClick={async () => {
                  setActionsEnabled(false);
                  addLogLine(text('DeckyErrorBoundary.disabling_plugins', 'Disabling plugins...'));
                  await DeckyBackend.call('utilities/set_all_plugins_disabled');
                  await sleep(1000);
                  addLogLine(text('DeckyErrorBoundary.restarting_decky', 'Restarting Decky...'));
                  doRestart();
                  await sleep(2000);
                  addLogLine(text('DeckyErrorBoundary.restarting_steam', 'Restarting Steam...'));
                  await sleep(500);
                  SteamClient.User.StartRestart(false);
                }}
              >
                {text('DeckyErrorBoundary.disable_all_plugins', 'Disable All Plugins')}
              </RecoveryButton>
            </div>
            {
              <div className={cx(classes.rowItem, classes.buttonDescRow)}>
                {updateProgress > -1
                  ? text('DeckyErrorBoundary.update_in_progress', 'Update in progress... {{percentage}}%', {
                      percentage: updateProgress,
                    })
                  : updateProgress == -2
                    ? text('DeckyErrorBoundary.update_complete', 'Update complete. Restarting...')
                    : text('DeckyErrorBoundary.check_updates', 'Check for Decky updates')}
                {
                  <div className={classes.flexRowWGap}>
                    {updateProgress == -1 && (
                      <>
                        {Dropdown ? (
                          <Dropdown
                            rgOptions={branchLabels.map((branch) => ({ data: branch.value, label: branch.label }))}
                            selectedOption={selectedBranch}
                            aria-label={text('BranchSelect.update_channel.label', 'Update Channel')}
                            onChange={(option: { data?: unknown }) => {
                              if (typeof option?.data === 'number') selectBranch(option.data);
                            }}
                          />
                        ) : (
                          <select
                            data-recovery-control="select"
                            value={String(selectedBranch)}
                            aria-label={text('BranchSelect.update_channel.label', 'Update Channel')}
                            onChange={(e) => selectBranch(parseInt(e.target.value))}
                          >
                            {branchLabels.map((branch) => (
                              <option key={branch.value} value={String(branch.value)}>
                                {branch.label}
                              </option>
                            ))}
                          </select>
                        )}
                        <RecoveryButton
                          Focusable={Focusable}
                          disabled={updateProgress != -1 || isChecking}
                          onClick={async () => {
                            if (versionToUpdateTo == '') {
                              setIsChecking(true);
                              const versionInfo = (await DeckyBackend.callable(
                                'updater/check_for_updates',
                              )()) as unknown as VerInfo;
                              setIsChecking(false);
                              if (versionInfo?.remote && versionInfo?.remote?.tag_name != versionInfo?.current) {
                                setSetVersionToUpdateTo(versionInfo.remote.tag_name);
                              } else {
                                setSetVersionToUpdateTo('');
                              }
                            } else {
                              DeckyBackend.callable('updater/do_update')();
                              setUpdateProgress(0);
                            }
                          }}
                        >
                          {isChecking
                            ? text('DeckyErrorBoundary.checking_for_updates', 'Checking for updates...')
                            : versionToUpdateTo != ''
                              ? text('DeckyErrorBoundary.update_to', 'Update to {{version}}', {
                                  version: versionToUpdateTo,
                                })
                              : text('DeckyErrorBoundary.check_for_updates', 'Check for updates')}
                        </RecoveryButton>
                      </>
                    )}
                  </div>
                }
              </div>
            }
            <div className={cx(classes.rowItem, classes.buttonDescRow)}>
              {text('DeckyErrorBoundary.disable_decky_until_boot', 'Disable Decky until next boot')}
              <RecoveryButton
                Focusable={Focusable}
                onClick={async () => {
                  setActionsEnabled(false);
                  addLogLine(text('DeckyErrorBoundary.stopping_decky', 'Stopping Decky...'));
                  doShutdown();
                  await sleep(5000);
                  addLogLine(text('DeckyErrorBoundary.restarting_steam', 'Restarting Steam...'));
                  SteamClient.User.StartRestart(false);
                }}
              >
                {text('DeckyErrorBoundary.disable_decky', 'Disable Decky')}
              </RecoveryButton>
            </div>
            {debugAllowed && (
              <div className={cx(classes.rowItem, classes.buttonDescRow)}>
                {text('DeckyErrorBoundary.debug_desc', 'Allow anyone on your network to debug Steam (no SSH)')}
                <RecoveryButton
                  Focusable={Focusable}
                  onClick={async () => {
                    setDebugAllowed(false);
                    addLogLine(text('DeckyErrorBoundary.starting_debug', 'Starting remote debugging...'));
                    try {
                      await startCEFForwarding();
                      addLogLine(
                        text('DeckyErrorBoundary.debug_ready', 'Remote debugging is ready until Decky stops.'),
                      );
                      if (window?.SystemNetworkStore?.wirelessNetworkDevice?.ip4?.addresses?.[0]?.ip) {
                        const ip = ipToString(window.SystemNetworkStore.wirelessNetworkDevice.ip4.addresses[0].ip);
                        addLogLine(text('DeckyErrorBoundary.debugger_url', 'Debugger: http://{{ip}}:8081', { ip }));
                      }
                      addLogLine(
                        text(
                          'DeckyErrorBoundary.debug_ssh_note',
                          'SSH is unchanged. Set it up separately in Desktop Mode if needed.',
                        ),
                      );
                    } catch (error) {
                      addLogLine(
                        text('DeckyErrorBoundary.debug_failed', 'Could not start remote debugging: {{error}}', {
                          error: String(error),
                        }),
                      );
                      setDebugAllowed(true);
                    }
                  }}
                >
                  {text('DeckyErrorBoundary.enable_debug', 'Enable')}
                </RecoveryButton>
              </div>
            )}
          </div>
        </div>
      )}
      {tracePanel}
    </>
  );

  return (
    <>
      <style>
        {`
          *:has(> .${classes.root}) {
            margin-top: var(--basicui-header-height);
            overflow: scroll !important;
            background: #000;
          }
          *:has(> .${classes.root})::-webkit-scrollbar {
            display: initial !important;
            width: ${vars.scrollBarwidth};
            height: 0px;
          }
          *:has(> .${classes.root})::-webkit-scrollbar-thumb {
            background: #4349535e;
          }
          .${classes.root} {
            color: #93929e;
            font-size: 15px;
            margin: 10px 0px 40px ${vars.rootMarginLeft};
            overflow: visible;
          }
          .${classes.root} button,
          .${classes.root} select,
          .${classes.root} .${classes.control} {
            border: none;
            padding: 4px 16px !important;
            background: #333;
            color: #ddd;
            font-size: 12px;
            border-radius: 3px;
            height: 28px;
          }
          .${classes.root} .${classes.control} {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            box-sizing: border-box;
            white-space: nowrap;
            cursor: pointer;
          }
          .${classes.root} .${classes.control}[aria-disabled="true"],
          .${classes.root} .${classes.control}:disabled {
            opacity: 0.5;
            cursor: default;
          }
          .${classes.root} button:focus,
          .${classes.root} select:focus,
          .${classes.root} .${classes.control}:focus,
          .${classes.root} .${classes.control}.gpfocus,
          .${classes.root} .${classes.tracePanel}:focus,
          .${classes.root} .${classes.tracePanel}.gpfocus {
            outline: 2px solid #1a9fff;
            outline-offset: 2px;
          }
          .${classes.panel} {
            background: #080808;
            padding: 8px ${vars.panelXPadding};
            border-radius: 3px;
          }
          .${classes.panelHeader} {
            font-size: 18px;
            font-weight: bolder;
            text-transform: uppercase;
          }
          .${classes.likelyOccurred} {
            font-size: 22px;
            font-weight: bold;
            color: #588fb4;
          }
          .${classes.rowItem} {
            position: relative;
          }
          .${classes.rowItem}:not(:last-child)::after {
            content: '';
            position: absolute;
            bottom: -4.5px;
            left: 5px;
            right: 15px;
            height: 0.5px;
            background: #3c3c3c47;
          }
          .${classes.flexRowWGap},
          .${classes.buttonDescRow},
          .${classes.rowList},
          .${classes.panel} {
            display: flex;
          }

          .${classes.rowList},
          .${classes.panel} {
            flex-direction: column;
          }
          .${classes.flexRowWGap},
          .${classes.rowList} {
            gap: 8px;
          }
          .${classes.marginBottom} {
            margin-bottom: 10px;
          }
          .${classes.buttonDescRow} {
            justify-content: space-between;
            align-items: center;
          }
        `}
      </style>
      {Focusable ? (
        <Focusable
          className={classes.root}
          flow-children="column"
          onMoveUp={() => true}
          onMoveDown={() => true}
          onMoveLeft={() => true}
          onMoveRight={() => true}
        >
          {content}
        </Focusable>
      ) : (
        <div className={classes.root} ref={rootRef} onKeyDown={handleFallbackKeyDown}>
          {content}
        </div>
      )}
    </>
  );
};

export default DeckyErrorBoundary;
