import { DialogButton, Focusable, PanelSectionRow } from '@decky/ui';
import { FC, useState } from 'react';
import { useTranslation } from 'react-i18next';

// Fork: recovery for one plugin whose backend failed. Disable is saved, and Settings can undo it.
const PluginErrorActions: FC<{ name: string }> = ({ name }) => {
  const { t } = useTranslation();
  const [retrying, setRetrying] = useState(false);
  const names = { name, interpolation: { escapeValue: false } };

  const retry = async () => {
    setRetrying(true);
    try {
      await DeckyBackend.call<[string], void>('loader/reload_plugin', name);
    } catch (e) {
      DeckyPluginLoader.toaster.toast({
        title: t('PluginLoader.plugin_load_error.toast', names),
        body: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setRetrying(false);
    }
  };

  return (
    <PanelSectionRow>
      <Focusable style={{ display: 'flex', gap: '8px' }}>
        <DialogButton style={{ minWidth: 0 }} disabled={retrying} onClick={retry}>
          {t('PluginLoader.plugin_backend_retry')}
        </DialogButton>
        <DialogButton
          style={{ minWidth: 0 }}
          onClick={() =>
            DeckyPluginLoader.disablePlugin(
              name,
              t('PluginLoader.plugin_disable.title', names),
              t('PluginLoader.plugin_disable.button'),
              t('PluginLoader.plugin_disable.desc', names),
            )
          }
        >
          {t('PluginLoader.plugin_disable.button')}
        </DialogButton>
      </Focusable>
    </PanelSectionRow>
  );
};

export default PluginErrorActions;
