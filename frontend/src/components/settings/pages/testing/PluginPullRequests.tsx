import {
  DialogBodyText,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  Focusable,
  NavEntryPositionPreferences,
  SteamSpinner,
} from '@decky/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FaSyncAlt } from 'react-icons/fa';

import { TestingBuild, TestingGroup } from '../../../../pluginTesting';
import { savedStoreRepositories } from '../../../../store';
import { ICON_BUTTON_STYLE, UI_COLORS } from '../../../../utils/uiStyles';
import { useDeckyState } from '../../../DeckyState';
import ReturnToStore from '../../ReturnToStore';
import PullRequestRow from './PullRequestRow';

const listPluginBuilds = DeckyBackend.callable<
  [repositories: Record<string, string>, refresh: boolean],
  { groups: TestingGroup[]; failed: string[] }
>('utilities/plugin_testing/list');
const installPluginBuild = DeckyBackend.callable<[name: string, repository: string, pr: number, headSha: string], void>(
  'utilities/plugin_testing/install',
);

/** Fork: the pull request builds that installed plugins publish for testing. */
export default function PluginPullRequests() {
  const { t } = useTranslation();
  const { installedPlugins, testingBuilds } = useDeckyState();
  const [groups, setGroups] = useState<TestingGroup[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [installing, setInstalling] = useState(false);
  // Each press of Refresh asks GitHub again; other reloads can use the backend's saved answers.
  const [refreshes, setRefreshes] = useState(0);
  const lastRefresh = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const refresh = refreshes !== lastRefresh.current;
    lastRefresh.current = refreshes;
    savedStoreRepositories()
      .then((repositories) => listPluginBuilds(repositories, refresh))
      .then(
        (result) => {
          if (cancelled) return;
          setGroups(result.groups);
          setFailed(result.failed);
          setError(null);
        },
        (e) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [refreshes, installedPlugins, testingBuilds]);

  const install = async (group: TestingGroup, build: TestingBuild) => {
    setInstalling(true);
    try {
      // The backend checks the build again, then opens the install window.
      await installPluginBuild(group.name, group.repository!, build.pr, build.headSha);
    } catch (e) {
      DeckyPluginLoader.toaster.toast({
        title: t('PluginInstallModal.failed', { artifact: group.name }),
        body: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setInstalling(false);
    }
  };

  const messages = [
    error && `${t('Testing.load_error')}: ${error}`,
    failed.length > 0 &&
      t('Testing.plugins_failed', { names: failed.join(', '), interpolation: { escapeValue: false } }),
    !loading && !error && failed.length === 0 && groups.length === 0 && t('Testing.plugins_none'),
  ].filter(Boolean);

  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>{t('Testing.plugins_header')}</DialogControlsSectionHeader>
      <DialogBodyText>{t('Testing.plugins_desc')}</DialogBodyText>
      <Focusable style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '0 8px' }}>
        <div style={{ flexGrow: 1, minWidth: 0, color: UI_COLORS.textSub, fontSize: '14px' }}>
          {loading && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div style={{ width: '40px', height: '40px', flexShrink: 0 }}>
                <SteamSpinner background="transparent" />
              </div>
              {groups.length === 0 && <span>{t('Testing.plugins_loading')}</span>}
            </div>
          )}
          {messages.map((message) => (
            <div key={String(message)}>{message}</div>
          ))}
        </div>
        <DialogButton
          style={ICON_BUTTON_STYLE}
          aria-label={t('Testing.refresh')}
          disabled={loading}
          onClick={() => setRefreshes((count) => count + 1)}
        >
          <FaSyncAlt aria-hidden="true" style={{ display: 'block' }} />
        </DialogButton>
      </Focusable>
      {groups.map((group) => {
        const { installed } = group;
        const isInstalled = (build: TestingBuild) => build.headSha === installed?.headSha && build.pr === installed.pr;
        return (
          <div key={group.name} style={{ marginBottom: '16px' }}>
            <div style={{ padding: '8px 8px 0', fontSize: '16px', fontWeight: 500 }}>
              {group.name}{' '}
              {group.builds.length > 0 && <span style={{ color: UI_COLORS.textSub }}>{group.builds.length}</span>}
            </div>
            {installed && (
              <Focusable
                style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 8px' }}
                navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
              >
                <div style={{ flexGrow: 1, minWidth: 0, color: UI_COLORS.textBody, fontSize: '14px' }}>
                  <div>
                    {t('Testing.installed_build', {
                      id: installed.pr,
                      title: installed.title,
                      interpolation: { escapeValue: false },
                    })}
                  </div>
                  {!loading && !failed.includes(group.name) && !group.builds.some(isInstalled) && (
                    <div style={{ color: UI_COLORS.textSub }}>{t('Testing.no_longer_published')}</div>
                  )}
                </div>
                <ReturnToStore name={group.name} />
              </Focusable>
            )}
            <ul style={{ listStyleType: 'none', padding: '0', margin: '0' }}>
              {group.builds.map((build) => (
                <PullRequestRow
                  key={build.pr}
                  title={build.title}
                  link={`https://github.com/${group.repository}/pull/${build.pr}`}
                  author={build.author}
                  createdAt={build.createdAt}
                  updatedAt={build.updatedAt}
                  labels={[
                    build.fork && t('Testing.fork'),
                    build.draft && t('Testing.draft'),
                    build.root && t('Testing.root'),
                    isInstalled(build) && t('Testing.installed'),
                  ].filter((label): label is string => !!label)}
                  value={'#' + build.pr}
                  installDisabled={loading || installing || isInstalled(build)}
                  onInstall={() => install(group, build)}
                />
              ))}
            </ul>
          </div>
        );
      })}
    </DialogControlsSection>
  );
}
