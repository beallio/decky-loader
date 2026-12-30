import { ConfirmModal, Navigation, QuickAccessTab } from '@decky/ui';
import { FC, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { missingChecksum } from '../../installChecksum';
import { InstallType, InstallTypeTranslationMapping } from '../../plugin';
import { TestingRecord } from '../../pluginTesting';
import { UI_COLORS } from '../../utils/uiStyles';
import PluginInstallProgress from './PluginInstallProgress';

interface PluginInstallModalProps {
  artifact: string;
  version: string;
  hash: string | false | null;
  source: string | null;
  installType: InstallType;
  disabled?: boolean;
  /** Fork: the pull request, when this is a plugin's test build. */
  testing: TestingRecord | null;
  /** Fork: this install replaces a pull request build with a normal version. */
  leavesTesting: boolean;
  onOK(): void;
  onCancel(): void;
  closeModal?(): void;
}

const PluginInstallModal: FC<PluginInstallModalProps> = ({
  artifact,
  version,
  hash,
  source,
  installType,
  disabled,
  testing,
  leavesTesting,
  onOK,
  onCancel,
  closeModal,
}) => {
  const [loading, setLoading] = useState<boolean>(false);
  const [percentage, setPercentage] = useState<number>(0);
  const [downloadInfo, setDownloadInfo] = useState<string | null>(null);
  const { t } = useTranslation();

  function updateDownloadState(percent: number, trans_text: string | undefined, trans_info: Record<string, string>) {
    setPercentage(percent);
    if (trans_text === undefined) {
      setDownloadInfo(null);
    } else {
      setDownloadInfo(t(trans_text, trans_info));
    }
  }

  useEffect(() => {
    DeckyBackend.addEventListener('loader/plugin_download_info', updateDownloadState);
    return () => {
      DeckyBackend.removeEventListener('loader/plugin_download_info', updateDownloadState);
    };
  }, []);

  const installTypeTranslationKey = InstallTypeTranslationMapping[installType];
  const description = t(`PluginInstallModal.${installTypeTranslationKey}.desc`, {
    artifact: artifact,
    version: version,
  });

  return (
    <ConfirmModal
      bOKDisabled={loading}
      strCancelButtonText={loading ? t('PluginInstallModal.close') : undefined}
      closeModal={closeModal}
      onOK={async () => {
        setLoading(true);
        try {
          await onOK();
        } catch (e) {
          // Fork: the request is consumed; show the error and close instead of offering a broken retry.
          DeckyPluginLoader.toaster.toast({
            title: t('PluginInstallModal.failed', { artifact }),
            body: e instanceof Error ? e.message : String(e),
          });
          return;
        }
        setTimeout(() => Navigation.OpenQuickAccessMenu(QuickAccessTab.Decky), 250);
        setTimeout(() => DeckyPluginLoader.checkPluginUpdates(), 1000);
      }}
      onCancel={async () => {
        // Fork: after confirmation, B only closes the window; it cannot cancel the install.
        if (!loading) await onCancel();
      }}
      strTitle={
        <div>
          {
            // IMPORTANT! These comments are not cosmetic and are needed for `extracttext` task to work
            // t('PluginInstallModal.install.title')
            // t('PluginInstallModal.reinstall.title')
            // t('PluginInstallModal.update.title')
            // t('PluginInstallModal.downgrade.title')
            // t('PluginInstallModal.overwrite.title')
            t(`PluginInstallModal.${installTypeTranslationKey}.title`, { artifact: artifact })
          }
        </div>
      }
      strOKButtonText={
        loading ? (
          <div>
            {
              // IMPORTANT! These comments are not cosmetic and are needed for `extracttext` task to work
              // t('PluginInstallModal.install.button_processing')
              // t('PluginInstallModal.reinstall.button_processing')
              // t('PluginInstallModal.update.button_processing')
              // t('PluginInstallModal.downgrade.button_processing')
              // t('PluginInstallModal.overwrite.button_processing')
              t(`PluginInstallModal.${installTypeTranslationKey}.button_processing`)
            }
          </div>
        ) : (
          <div>
            {
              // IMPORTANT! These comments are not cosmetic and are needed for `extracttext` task to work
              // t('PluginInstallModal.install.button_idle')
              // t('PluginInstallModal.reinstall.button_idle')
              // t('PluginInstallModal.update.button_idle')
              // t('PluginInstallModal.downgrade.button_idle')
              // t('PluginInstallModal.overwrite.button_idle')
              t(`PluginInstallModal.${installTypeTranslationKey}.button_idle`)
            }
          </div>
        )
      }
    >
      <div>
        {
          // IMPORTANT! These comments are not cosmetic and are needed for `extracttext` task to work
          // t('PluginInstallModal.install.desc')
          // t('PluginInstallModal.reinstall.desc')
          // t('PluginInstallModal.update.desc')
          // t('PluginInstallModal.downgrade.desc')
          // t('PluginInstallModal.overwrite.desc')
          disabled ? `${description} ${t('PluginInstallModal.stays_disabled')}` : description
        }
      </div>
      {source && (
        <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={source}>
          {t('PluginInstallModal.source', { source, interpolation: { escapeValue: false } })}
        </div>
      )}
      {testing && (
        <div style={{ marginTop: '8px' }}>
          {t('PluginInstallModal.testing_build', {
            id: testing.pr,
            title: testing.title,
            author: testing.author,
            commit: testing.headSha.slice(0, 7),
            repository: testing.repository,
            interpolation: { escapeValue: false },
          })}
          <div style={{ marginTop: '8px', color: UI_COLORS.warning }}>{t('PluginInstallModal.testing_warning')}</div>
        </div>
      )}
      {leavesTesting && (
        <div style={{ marginTop: '8px', color: UI_COLORS.warning }}>{t('PluginInstallModal.leaves_testing')}</div>
      )}
      {missingChecksum(hash) && <span style={{ color: UI_COLORS.danger }}>{t('PluginInstallModal.no_hash')}</span>}
      {loading && <PluginInstallProgress percentage={percentage} operationText={downloadInfo} />}
    </ConfirmModal>
  );
};

export default PluginInstallModal;
