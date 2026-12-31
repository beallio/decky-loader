import {
  DialogBody,
  DialogBodyText,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  Dropdown,
  Focusable,
  Spinner,
  showModal,
} from '@decky/ui';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FaSortAmountDownAlt, FaSortAmountUpAlt } from 'react-icons/fa';

import { ICON_BUTTON_STYLE, UI_COLORS } from '../../../../utils/uiStyles';
import { useDeckyState } from '../../../DeckyState';
import TestingInstallModal from '../../../modals/TestingInstallModal';
import PluginPullRequests from './PluginPullRequests';
import PullRequestRow, { formatDate } from './PullRequestRow';

interface TestingVersion {
  id: number;
  name: string;
  link: string;
  head_sha: string;
  created_at: string;
  updated_at: string;
  author?: string;
}

type SortField = 'updated' | 'opened' | 'number' | 'author' | 'title';

const getTestingVersions = DeckyBackend.callable<[], TestingVersion[]>('updater/get_testing_versions');
const downloadTestingVersion = DeckyBackend.callable<[pr_id: number, sha: string]>('updater/download_testing_version');

function LoaderPullRequests() {
  const { t } = useTranslation();
  const { isLoaderUpdating, setIsLoaderUpdating } = useDeckyState();

  const [testingVersions, setTestingVersions] = useState<TestingVersion[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>('updated');
  const [sortDescending, setSortDescending] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;

    const loadTestingVersions = async () => {
      try {
        const versions = await getTestingVersions();
        if (!cancelled) setTestingVersions(versions);
      } catch (e) {
        if (!cancelled) setLoadingError(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadTestingVersions();
    return () => {
      cancelled = true;
    };
  }, []);

  const sortedVersions = useMemo(() => {
    const primaryValue = (version: TestingVersion): number | string => {
      switch (sortField) {
        case 'opened':
          return new Date(version.created_at).getTime();
        case 'number':
          return version.id;
        case 'author':
          return (version.author ?? '').toLowerCase();
        case 'title':
          return version.name.toLowerCase();
        case 'updated':
        default:
          return new Date(version.updated_at).getTime();
      }
    };

    return [...testingVersions].sort((a, b) => {
      const aValue = primaryValue(a);
      const bValue = primaryValue(b);
      const comparison =
        typeof aValue === 'number' && typeof bValue === 'number'
          ? aValue - bValue
          : String(aValue).localeCompare(String(bValue));
      if (comparison !== 0) {
        return sortDescending ? -comparison : comparison;
      }
      // Fork: equal sort values stay newest-PR-first.
      return b.id - a.id;
    });
  }, [testingVersions, sortField, sortDescending]);

  const sortValue = (version: TestingVersion): string => {
    switch (sortField) {
      case 'opened':
        return formatDate(version.created_at);
      case 'updated':
        return formatDate(version.updated_at);
      case 'author':
        return version.author ?? '';
      case 'number':
      case 'title':
      default:
        return '#' + version.id;
    }
  };

  const sortOptions: { label: string; data: SortField }[] = [
    { label: t('Testing.sort.updated'), data: 'updated' },
    { label: t('Testing.sort.opened'), data: 'opened' },
    { label: t('Testing.sort.number'), data: 'number' },
    { label: t('Testing.sort.author'), data: 'author' },
    { label: t('Testing.sort.title'), data: 'title' },
  ];

  const openInstallModal = (version: TestingVersion) => {
    if (isLoaderUpdating) return;

    showModal(
      <TestingInstallModal
        version={version}
        onInstallFailed={() => setIsLoaderUpdating(false)}
        onConfirm={async () => {
          await downloadTestingVersion(version.id, version.head_sha);
        }}
      />,
    );
  };

  if (loading || loadingError || testingVersions.length === 0) {
    return (
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t('Testing.loader_header')}</DialogControlsSectionHeader>
        <DialogBodyText>{t('Testing.header')}</DialogBodyText>
        {loading ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '8px',
              padding: '16px 8px',
            }}
          >
            <Spinner width="48px" height="48px" />
            <div style={{ color: UI_COLORS.textSub }}>{t('Testing.loading')}</div>
          </div>
        ) : (
          <DialogBodyText style={{ color: UI_COLORS.textSub }}>
            {loadingError
              ? `${t('Testing.load_error')}: ${loadingError}`
              : t('Testing.no_prs', { defaultValue: 'No open PRs found' })}
          </DialogBodyText>
        )}
      </DialogControlsSection>
    );
  }

  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>{t('Testing.loader_header')}</DialogControlsSectionHeader>
      <DialogBodyText>{t('Testing.header')}</DialogBodyText>
      <Focusable style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 8px 0' }}>
        <span
          style={{
            color: UI_COLORS.textPrimary,
            fontSize: '16px',
            fontWeight: 500,
            lineHeight: '20px',
            whiteSpace: 'nowrap',
          }}
        >
          {t('Testing.items')}
        </span>
        <span
          style={{
            color: UI_COLORS.textSub,
            fontSize: '16px',
            fontWeight: 500,
            lineHeight: '20px',
          }}
        >
          {testingVersions.length}
        </span>
        <div style={{ flexGrow: 1 }} />
        <span style={{ color: UI_COLORS.textSub, fontSize: '14px', whiteSpace: 'nowrap' }}>
          {t('Testing.sort.label')}
        </span>
        <Dropdown
          menuLabel={t('Testing.sort.label')}
          rgOptions={sortOptions}
          selectedOption={sortField}
          onChange={({ data }) => setSortField(data)}
        />
        <DialogButton
          style={ICON_BUTTON_STYLE}
          aria-label={sortDescending ? t('Testing.sort_ascending') : t('Testing.sort_descending')}
          onClick={() => setSortDescending((descending) => !descending)}
          onOKActionDescription={sortDescending ? t('Testing.sort_ascending') : t('Testing.sort_descending')}
        >
          {sortDescending ? <FaSortAmountDownAlt aria-hidden="true" /> : <FaSortAmountUpAlt aria-hidden="true" />}
        </DialogButton>
      </Focusable>
      <ul style={{ listStyleType: 'none', padding: '0', margin: '0' }}>
        {sortedVersions.map((version) => (
          <PullRequestRow
            key={`${version.id}_${version.name}`}
            title={version.name}
            link={version.link}
            author={version.author ?? ''}
            createdAt={version.created_at}
            updatedAt={version.updated_at}
            value={sortValue(version)}
            installDisabled={isLoaderUpdating}
            onInstall={() => openInstallModal(version)}
          />
        ))}
      </ul>
    </DialogControlsSection>
  );
}

export default function TestingPage() {
  return (
    <DialogBody>
      <LoaderPullRequests />
      <PluginPullRequests />
      <style>{`
.decky-testing-icon {
  display: inline-flex;
  align-items: center;
  vertical-align: -3px;
  margin-right: 4px;
  color: ${UI_COLORS.textBody};
}
.decky-testing-icon svg {
  width: 16px !important;
  height: 16px !important;
  flex-shrink: 0;
  fill: ${UI_COLORS.textBody};
}
.decky-testing-icon svg [stroke] {
  stroke: ${UI_COLORS.textBody};
}
`}</style>
    </DialogBody>
  );
}
