import { DialogBody, DialogControlsSection, DialogControlsSectionHeader, Field, ToggleField } from '@decky/ui';
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { useSetting } from '../../../../utils/hooks/useSetting';
import { UI_COLORS } from '../../../../utils/uiStyles';
import { useDeckyState } from '../../../DeckyState';
import BranchSelect from './BranchSelect';
import NotificationSettings from './NotificationSettings';
import StoreSelect from './StoreSelect';
import UpdaterSettings from './Updater';

export default function GeneralSettings({
  isDeveloper,
  setIsDeveloper,
}: {
  isDeveloper: boolean;
  setIsDeveloper: (val: boolean) => void;
}) {
  const { versionInfo, sortPlugins, setSortPlugins } = useDeckyState();
  const rightStick = DeckyPluginLoader.rightStickNavigationService.setting;
  const navigation = useSyncExternalStore(rightStick.subscribe, rightStick.getSnapshot);
  const [_, setSortPluginsSetting] = useSetting<boolean>('sortPlugins', false);
  const { t } = useTranslation();

  return (
    <DialogBody>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t('SettingsGeneralIndex.updates.header')}</DialogControlsSectionHeader>
        <UpdaterSettings />
      </DialogControlsSection>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t('SettingsGeneralIndex.beta.header')}</DialogControlsSectionHeader>
        <BranchSelect />
      </DialogControlsSection>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t('SettingsGeneralIndex.plugin_stores.header')}</DialogControlsSectionHeader>
        <StoreSelect />
      </DialogControlsSection>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t('SettingsGeneralIndex.notifications.header')}</DialogControlsSectionHeader>
        <NotificationSettings />
      </DialogControlsSection>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t('SettingsGeneralIndex.other.header')}</DialogControlsSectionHeader>
        <ToggleField
          label={t('SettingsGeneralIndex.developer_mode.label')}
          checked={isDeveloper}
          onChange={(toggleValue) => {
            setIsDeveloper(toggleValue);
          }}
        />
        <ToggleField
          label={t('SettingsGeneralIndex.sort_plugins.label')}
          checked={sortPlugins}
          onChange={(toggleValue) => {
            setSortPlugins(toggleValue);
            setSortPluginsSetting(toggleValue);
          }}
        />
        <ToggleField
          label={t('SettingsGeneralIndex.right_stick_navigation.label')}
          description={
            <span>
              {t('SettingsGeneralIndex.right_stick_navigation.desc')}
              {navigation.error && (
                <span role="alert" style={{ display: 'block', color: UI_COLORS.danger }}>
                  {navigation.error === 'read'
                    ? t('SettingsGeneralIndex.right_stick_navigation.read_failed')
                    : t('SettingsGeneralIndex.right_stick_navigation.save_failed')}
                </span>
              )}
            </span>
          }
          checked={navigation.value}
          disabled={navigation.pending}
          onChange={rightStick.save}
        />
      </DialogControlsSection>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t('SettingsGeneralIndex.about.header')}</DialogControlsSectionHeader>
        <Field label={t('SettingsGeneralIndex.about.decky_version')} focusable={true}>
          <div style={{ color: UI_COLORS.textBody }}>
            {versionInfo?.current} ({versionInfo?.repo}#{versionInfo?.gitBranch}
            {versionInfo?.gitPR ? ` (#${versionInfo.gitPR})` : ''})
          </div>
        </Field>
      </DialogControlsSection>
    </DialogBody>
  );
}
