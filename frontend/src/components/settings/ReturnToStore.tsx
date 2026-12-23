import { DialogButton } from '@decky/ui';
import { FC, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FaUndo } from 'react-icons/fa';

import { InstallType } from '../../plugin';
import { latestStoreVersion, requestPluginInstall } from '../../store';
import { UI_COLORS } from '../../utils/uiStyles';

/** Fork: replaces a plugin's pull request build with the store's latest version, also if that is older. */
const ReturnToStore: FC<{ name: string }> = ({ name }) => {
  const { t } = useTranslation();
  const [notInStore, setNotInStore] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Only a complete answer hides the button; offline, the user must still see the way back.
    latestStoreVersion(name).then(
      ({ version, complete }) => !cancelled && setNotInStore(!version && complete),
      (e) => console.warn(`Could not look up ${name} in the stores`, e),
    );
    return () => {
      cancelled = true;
    };
  }, [name]);

  const onClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { version } = await latestStoreVersion(name);
      if (!version) throw new Error(t('Testing.store_unavailable'));
      await requestPluginInstall(name, version, InstallType.OVERWRITE);
    } catch (e) {
      DeckyPluginLoader.toaster.toast({
        title: t('PluginInstallModal.failed', { artifact: name }),
        body: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  if (notInStore) {
    return <span style={{ color: UI_COLORS.textSub, fontSize: '12px' }}>{t('Testing.not_in_store')}</span>;
  }
  return (
    <DialogButton style={{ height: '40px', minWidth: '60px', width: 'auto' }} disabled={busy} onClick={onClick}>
      <div style={{ display: 'flex', minWidth: '180px', justifyContent: 'space-between', alignItems: 'center' }}>
        {t('Testing.return_to_store')}
        <FaUndo style={{ paddingLeft: '1rem' }} />
      </div>
    </DialogButton>
  );
};

export default ReturnToStore;
