import {
  ConfirmModal,
  DialogButton,
  Field,
  Focusable,
  NavEntryPositionPreferences,
  ReorderableEntry,
  ReorderableList,
  TextField,
  ToggleField,
  showModal,
} from '@decky/ui';
import { FC, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FaEdit, FaPlus, FaTrash } from 'react-icons/fa';

import { getStoreSettings, saveStoreSettings } from '../../../../store';
import {
  MAX_STORE_NAME_LENGTH,
  StoreSettings,
  storeLabel,
  storeURLError,
  updateStoreNames,
} from '../../../../storeSources';
import { ICON_BUTTON_STYLE, UI_COLORS } from '../../../../utils/uiStyles';

// Fork: an ordered list of stores (higher stores win) and a separate pre-release list,
// instead of the single Default/Testing/Custom choice. Adding a store shows no warning.

const StoreURLModal: FC<{
  title: string;
  initialURL: string;
  initialName: string;
  takenURLs: string[];
  onSave(url: string, name: string): void;
  closeModal?(): void;
}> = ({ title, initialURL, initialName, takenURLs, onSave, closeModal }) => {
  const { t } = useTranslation();
  const [url, setURL] = useState(initialURL);
  const [name, setName] = useState(initialName);
  const trimmed = url.trim();
  const urlError = storeURLError(url, initialURL, takenURLs);
  const urlErrorText =
    urlError === 'duplicate'
      ? t('StoreSelect.url_duplicate')
      : urlError === 'invalid' && url
        ? t('StoreSelect.url_invalid')
        : undefined;
  return (
    <ConfirmModal
      strTitle={title}
      bOKDisabled={urlError !== null}
      closeModal={closeModal}
      onOK={() => {
        onSave(trimmed, name.trim());
        closeModal?.();
      }}
    >
      <TextField
        label={t('StoreSelect.url_label')}
        description={urlErrorText}
        value={url}
        onChange={(e) => setURL(e.target.value)}
      />
      <TextField
        label={t('StoreSelect.name_label')}
        placeholder={trimmed ? storeLabel(trimmed) : ''}
        value={name}
        onChange={(e) => setName(e.target.value.slice(0, MAX_STORE_NAME_LENGTH))}
      />
    </ConfirmModal>
  );
};

const RemoveStoreModal: FC<{
  name: string;
  url: string;
  onRemove(): void;
  closeModal?(): void;
}> = ({ name, url, onRemove, closeModal }) => {
  const { t } = useTranslation();
  return (
    <ConfirmModal
      strTitle={t('StoreSelect.remove_store_title', { name, interpolation: { escapeValue: false } })}
      strOKButtonText={t('StoreSelect.remove_store_button')}
      bDestructiveWarning
      closeModal={closeModal}
      onOK={() => {
        onRemove();
        closeModal?.();
      }}
    >
      <div style={{ overflowWrap: 'anywhere' }}>
        {t('StoreSelect.remove_store_desc', { url, interpolation: { escapeValue: false } })}
      </div>
    </ConfirmModal>
  );
};

type StoreEntryData = { url: string; onEdit(): void; onRemove?(): void };

function StoreInteractables({ entry }: { entry: ReorderableEntry<StoreEntryData> }) {
  const { t } = useTranslation();
  if (!entry.data) return null;
  const { onEdit, onRemove } = entry.data;
  return (
    <Focusable navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X} style={{ display: 'flex', gap: '8px' }}>
      <DialogButton
        style={ICON_BUTTON_STYLE}
        aria-label={t('StoreSelect.edit_store')}
        onClick={onEdit}
        onOKButton={onEdit}
        onOKActionDescription={t('StoreSelect.edit_store')}
      >
        <FaEdit style={{ display: 'block' }} />
      </DialogButton>
      {onRemove && (
        <DialogButton
          style={ICON_BUTTON_STYLE}
          aria-label={t('StoreSelect.remove_store_button')}
          onClick={onRemove}
          onOKButton={onRemove}
          onOKActionDescription={t('StoreSelect.remove_store_button')}
        >
          <FaTrash style={{ display: 'block' }} />
        </DialogButton>
      )}
    </Focusable>
  );
}

const StoreList: FC<{
  label: string;
  description: string;
  urls: string[];
  storeNames: Record<string, string>;
  takenURLs: string[];
  minimum: number;
  onChange(urls: string[], storeNames?: Record<string, string>): void;
}> = ({ label, description, urls, storeNames, takenURLs, minimum, onChange }) => {
  const { t } = useTranslation();
  const addButton = useRef<HTMLDivElement>(null);
  const editURL = (
    title: string,
    initialURL: string,
    initialName: string,
    onSave: (url: string, name: string) => void,
  ) =>
    showModal(
      <StoreURLModal
        title={title}
        initialURL={initialURL}
        initialName={initialName}
        takenURLs={takenURLs}
        onSave={onSave}
      />,
    );

  const entries: ReorderableEntry<StoreEntryData>[] = urls.map((url, position) => ({
    label: (
      <div>
        {storeLabel(url, storeNames)}
        <div style={{ fontSize: '12px', color: UI_COLORS.textSub, overflowWrap: 'anywhere' }}>{url}</div>
      </div>
    ),
    position,
    data: {
      url,
      onEdit: () =>
        editURL(
          t('StoreSelect.edit_store'),
          url,
          Object.prototype.hasOwnProperty.call(storeNames, url) ? storeNames[url] : '',
          (editedURL, editedName) =>
            onChange(
              urls.map((other) => (other === url ? editedURL : other)),
              updateStoreNames(storeNames, url, editedURL, editedName),
            ),
        ),
      onRemove:
        urls.length > minimum
          ? () => {
              let confirmed = false;
              const modal = showModal(
                <RemoveStoreModal
                  name={storeLabel(url, storeNames)}
                  url={url}
                  onRemove={() => {
                    confirmed = true;
                    addButton.current?.focus();
                    onChange(
                      urls.filter((other) => other !== url),
                      updateStoreNames(storeNames, url, null),
                    );
                  }}
                />,
              );
              modal.ClosedPromise.then(
                () => confirmed && addButton.current?.focus(),
                () => confirmed && addButton.current?.focus(),
              );
            }
          : undefined,
    },
  }));

  return (
    <>
      <Field label={label} description={description}>
        <DialogButton
          ref={addButton}
          style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
          onClick={() =>
            editURL(t('StoreSelect.add_store'), '', '', (addedURL, addedName) =>
              onChange([...urls, addedURL], updateStoreNames(storeNames, null, addedURL, addedName)),
            )
          }
        >
          <FaPlus /> {t('StoreSelect.add_store')}
        </DialogButton>
      </Field>
      {/* Fork: the first store row touched the field above; match the 6px gap between rows and add a divider. */}
      <div style={{ marginTop: '6px', paddingTop: '6px', borderTop: `1px solid ${UI_COLORS.border}` }}>
        <ReorderableList<StoreEntryData>
          entries={entries}
          onSave={(saved) => onChange(saved.map((entry) => entry.data!.url))}
          interactables={StoreInteractables}
          fieldProps={{ indentLevel: 1 }}
        />
      </div>
    </>
  );
};

const StoreSelect: FC<{}> = () => {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<StoreSettings | null>(null);

  useEffect(() => {
    getStoreSettings().then(setSettings);
  }, []);

  if (!settings) return null;

  const update = (changes: Partial<StoreSettings>) => {
    const next = { ...settings, ...changes };
    setSettings(next);
    saveStoreSettings(next);
  };
  const takenURLs = [...settings.stores, ...settings.prereleaseStores];

  return (
    <>
      <StoreList
        label={t('StoreSelect.stores.label')}
        description={t('StoreSelect.stores.desc')}
        urls={settings.stores}
        storeNames={settings.storeNames}
        takenURLs={takenURLs}
        minimum={1}
        onChange={(stores, storeNames) => update(storeNames !== undefined ? { stores, storeNames } : { stores })}
      />
      <ToggleField
        label={t('StoreSelect.prereleases.label')}
        description={t('StoreSelect.prereleases.desc')}
        checked={settings.includePrereleases}
        onChange={(includePrereleases) => update({ includePrereleases })}
      />
      {settings.includePrereleases && (
        <StoreList
          label={t('StoreSelect.prerelease_stores.label')}
          description={t('StoreSelect.prerelease_stores.desc')}
          urls={settings.prereleaseStores}
          storeNames={settings.storeNames}
          takenURLs={takenURLs}
          minimum={0}
          onChange={(prereleaseStores, storeNames) =>
            update(storeNames !== undefined ? { prereleaseStores, storeNames } : { prereleaseStores })
          }
        />
      )}
    </>
  );
};

export default StoreSelect;
