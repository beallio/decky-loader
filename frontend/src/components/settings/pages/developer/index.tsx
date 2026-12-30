import {
  ConfirmModal,
  DialogBody,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  Field,
  Navigation,
  ProgressBar,
  TextField,
  ToggleField,
  showModal,
} from '@decky/ui';
import { FC, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { FaArchive, FaFileArchive, FaLink, FaReact, FaSteamSymbol, FaTerminal } from 'react-icons/fa';

import { setShouldConnectToReactDevTools, setShowValveInternal } from '../../../../developer';
import { installFromURL } from '../../../../store';
import { createToggleSetting } from '../../../../toggleSetting';
import { useSetting } from '../../../../utils/hooks/useSetting';
import { getSetting, setSetting } from '../../../../utils/settings';
import { UI_COLORS } from '../../../../utils/uiStyles';
import { FileSelectionType } from '../../../modals/filepicker';
import RemoteDebuggingSettings from '../general/RemoteDebugging';

const getTabID = DeckyBackend.callable<[name: string], string>('utilities/get_tab_id');
const backups = createToggleSetting(
  () => getSetting('developer.disable_backups', false),
  (disabled) => setSetting('developer.disable_backups', disabled),
);

const PluginURLModal: FC<{ closeModal?(): void }> = ({ closeModal }) => {
  const { t } = useTranslation();
  const [url, setURL] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const closed = useRef(false);
  const trimmed = url.trim();
  const valid = trimmed.length > 0 && !/\s/.test(trimmed);

  useLayoutEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  const close = () => {
    if (closed.current) return;
    closed.current = true;
    closeModal?.();
  };

  return (
    <ConfirmModal
      strTitle={t('SettingsDeveloperIndex.third_party_plugins.button_url')}
      strOKButtonText={
        loading
          ? t('SettingsDeveloperIndex.third_party_plugins.checking')
          : t('SettingsDeveloperIndex.third_party_plugins.button_review')
      }
      bOKDisabled={!valid || loading}
      onCancel={close}
      onEscKeypress={close}
      onOK={() => {
        const targetURL = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
        setLoading(true);
        setError(undefined);
        // Fork: keep Cancel available; the later install prompt asks for its own approval.
        void installFromURL(targetURL).then(close, (e) => {
          if (closed.current) return;
          setLoading(false);
          setError(e instanceof Error ? e.message : String(e));
        });
      }}
    >
      <TextField
        label={t('SettingsDeveloperIndex.third_party_plugins.label_desc')}
        value={url}
        disabled={loading}
        onChange={(e) => setURL(e?.target.value ?? '')}
      />
      {loading && <ProgressBar focusable={false} indeterminate />}
      {error !== undefined && (
        <div role="alert" style={{ color: UI_COLORS.danger, overflowWrap: 'anywhere' }}>
          {t('SettingsDeveloperIndex.third_party_plugins.url_failed')}: {error}
        </div>
      )}
    </ConfirmModal>
  );
};

// Same input behavior as Steam's Settings > Internet manual IPv4 fields.
const isValidIPv4Input = (value: string) => {
  const octets = value.split('.');
  if (octets.length > 4) return false;
  return octets.every((octet, i) => {
    if (octet === '') return i === octets.length - 1;
    return /^\d+$/.test(octet) && Number(octet) <= 255;
  });
};

export default function DeveloperSettings() {
  const [enableValveInternal, setEnableValveInternal] = useSetting<boolean>('developer.valve_internal', false);
  const [reactDevtoolsEnabled, setReactDevtoolsEnabled] = useSetting<boolean>('developer.rdt.enabled', false);
  const [reactDevtoolsIP, setReactDevtoolsIP] = useSetting<string>('developer.rdt.ip', '');
  const disableBackups = useSyncExternalStore(backups.subscribe, backups.getSnapshot);
  const { t } = useTranslation();

  useLayoutEffect(() => {
    void backups.load();
  }, []);

  const installFromZip = async () => {
    try {
      const path = await getSetting<string>('user_info.user_home', '');
      const file = await DeckyPluginLoader.openFilePicker(
        FileSelectionType.FILE,
        path,
        true,
        true,
        undefined,
        ['zip'],
        false,
        false,
      );
      await installFromURL(`file://${file.path}`);
    } catch (e) {
      if (e === 'User canceled') return;
      DeckyPluginLoader.toaster.toast({
        title: t('SettingsDeveloperIndex.third_party_plugins.zip_failed'),
        body: e instanceof Error ? e.message : String(e),
      });
    }
  };

  return (
    <DialogBody>
      <DialogControlsSection>
        <DialogControlsSectionHeader>
          {t('SettingsDeveloperIndex.third_party_plugins.header')}
        </DialogControlsSectionHeader>
        <Field
          label={t('SettingsDeveloperIndex.third_party_plugins.label_zip')}
          icon={<FaFileArchive style={{ display: 'block' }} />}
        >
          <DialogButton onClick={installFromZip}>
            {t('SettingsDeveloperIndex.third_party_plugins.button_zip')}
          </DialogButton>
        </Field>
        <Field
          label={t('SettingsDeveloperIndex.third_party_plugins.label_url')}
          icon={<FaLink style={{ display: 'block' }} />}
        >
          <DialogButton onClick={() => showModal(<PluginURLModal />)}>
            {t('SettingsDeveloperIndex.third_party_plugins.button_url')}
          </DialogButton>
        </Field>
      </DialogControlsSection>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t('SettingsDeveloperIndex.header')}</DialogControlsSectionHeader>
        <Field
          label={t('SettingsDeveloperIndex.cef_console.label')}
          description={<span style={{ whiteSpace: 'pre-line' }}>{t('SettingsDeveloperIndex.cef_console.desc')}</span>}
          icon={<FaTerminal style={{ display: 'block' }} />}
        >
          <DialogButton
            onClick={async () => {
              try {
                let tabId = await getTabID('SharedJSContext');
                Navigation.NavigateToExternalWeb(
                  'localhost:8080/devtools/inspector.html?ws=localhost:8080/devtools/page/' + tabId,
                );
              } catch (e) {
                console.error('Unable to find ID for SharedJSContext tab ', e);
                Navigation.NavigateToExternalWeb('localhost:8080');
              }
            }}
          >
            {t('SettingsDeveloperIndex.cef_console.button')}
          </DialogButton>
        </Field>
        <RemoteDebuggingSettings />
        <ToggleField
          label={t('SettingsDeveloperIndex.valve_internal.label')}
          description={
            <span style={{ whiteSpace: 'pre-line' }}>
              {t('SettingsDeveloperIndex.valve_internal.desc1')}{' '}
              <span style={{ color: UI_COLORS.danger }}>{t('SettingsDeveloperIndex.valve_internal.desc2')}</span>
            </span>
          }
          icon={<FaSteamSymbol style={{ display: 'block' }} />}
          checked={enableValveInternal}
          onChange={(toggleValue) => {
            setEnableValveInternal(toggleValue);
            setShowValveInternal(toggleValue);
          }}
        />
        <ToggleField
          label={t('SettingsDeveloperIndex.react_devtools.label')}
          description={
            <span style={{ whiteSpace: 'pre-line' }}>{t('SettingsDeveloperIndex.react_devtools.desc')}</span>
          }
          icon={<FaReact style={{ display: 'block' }} />}
          checked={reactDevtoolsEnabled}
          onChange={(toggleValue) => {
            setReactDevtoolsEnabled(toggleValue);
            setShouldConnectToReactDevTools(toggleValue);
          }}
        />
        <Field label={t('SettingsDeveloperIndex.react_devtools.ip_label')} childrenContainerWidth="fixed">
          <TextField
            aria-label={t('SettingsDeveloperIndex.react_devtools.ip_label')}
            placeholder="   .   .   .   "
            value={reactDevtoolsIP}
            onChange={(e) => {
              if (isValidIPv4Input(e.target.value)) setReactDevtoolsIP(e.target.value);
              else e.target.value = reactDevtoolsIP;
            }}
          />
        </Field>
        <ToggleField
          label={t('SettingsDeveloperIndex.disable_backups.label')}
          description={
            <span style={{ whiteSpace: 'pre-line' }}>
              {t('SettingsDeveloperIndex.disable_backups.desc1')}{' '}
              <span style={{ color: UI_COLORS.danger }}>{t('SettingsDeveloperIndex.disable_backups.desc2')}</span>
              {disableBackups.error && (
                <span role="alert" style={{ display: 'block', color: UI_COLORS.danger }}>
                  {disableBackups.error === 'read'
                    ? t('SettingsDeveloperIndex.disable_backups.read_failed')
                    : t('SettingsDeveloperIndex.disable_backups.save_failed')}
                </span>
              )}
            </span>
          }
          icon={<FaArchive style={{ display: 'block' }} />}
          checked={disableBackups.value}
          disabled={disableBackups.pending}
          onChange={backups.save}
        />
      </DialogControlsSection>
    </DialogBody>
  );
}
