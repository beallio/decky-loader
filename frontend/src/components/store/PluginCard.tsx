import {
  DialogButton,
  Dropdown,
  Focusable,
  NavEntryPositionPreferences,
  Navigation,
  PanelSectionRow,
  SingleDropdownOption,
  Spinner,
  footerClasses,
  showModal,
} from '@decky/ui';
import { CSSProperties, FC, memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FaArrowDown,
  FaArrowUp,
  FaCheck,
  FaDownload,
  FaExclamationTriangle,
  FaGithub,
  FaInfoCircle,
  FaRecycle,
} from 'react-icons/fa';

import { DisabledPlugin, InstallType, Plugin } from '../../plugin';
import { comparePluginVersions } from '../../pluginVersions';
import { requestPluginInstall } from '../../store';
import { MergedStorePlugin, storeLabel } from '../../storeSources';
import { UI_COLORS } from '../../utils/uiStyles';
import RootInfoModal from '../modals/RootInfoModal';
import { scrollFocusedCard, scrollParent } from './cardScroll';

// Steam's class maps can be missing on some client builds.
const FOOTER_CLASSES = [footerClasses?.QuickAccessFooter, footerClasses?.FooterLegend, footerClasses?.BasicFooter];

interface PluginCardProps {
  storePlugin: MergedStorePlugin;
  installedPlugin: Plugin | DisabledPlugin | undefined;
  storeNames?: Record<string, string>;
}

const PluginCard: FC<PluginCardProps & { initial: boolean }> = ({ initial, ...props }) => {
  const row = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(initial);
  const [choice, setChoice] = useState<string>();
  const nearby = useRef(initial);
  const height = useRef(220);
  const frame = useRef(0);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useLayoutEffect(() => {
    const element = row.current!;
    const view = element.ownerDocument.defaultView!;
    // Steam renders the store in another window and scrolls the tab, not the document.
    const root = scrollParent(element);
    const observer = new view.IntersectionObserver(
      ([entry]) => {
        nearby.current = entry.isIntersecting;
        if (entry.isIntersecting) setVisible(true);
        else if (!element.contains(element.ownerDocument.activeElement)) {
          height.current = element.offsetHeight;
          setVisible(false);
        }
      },
      // Keep several controller targets mounted in both directions during smooth scrolling.
      { root, rootMargin: '1200px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={row}
      style={{ display: 'flow-root', height: visible ? undefined : height.current }}
      onFocus={(event) => {
        const card = event.currentTarget;
        const control = event.target as Element;
        const view = card.ownerDocument.defaultView;
        if (!view) return;
        const align = () => {
          if (card.isConnected) scrollFocusedCard(card, control, FOOTER_CLASSES);
        };
        align();
        view.cancelAnimationFrame(frame.current);
        frame.current = view.requestAnimationFrame(() => {
          align();
          frame.current = view.requestAnimationFrame(align);
        });
      }}
      onBlur={(event) => {
        if (!nearby.current && !event.currentTarget.contains(event.relatedTarget)) {
          height.current = event.currentTarget.offsetHeight;
          setVisible(false);
        }
      }}
    >
      {visible && <CardContents {...props} choice={choice} setChoice={setChoice} />}
    </div>
  );
};

const CardContents: FC<PluginCardProps & { choice?: string; setChoice: (name: string) => void }> = ({
  storePlugin,
  installedPlugin,
  storeNames,
  choice,
  setChoice,
}) => {
  // A background refresh can insert or remove versions while the user is browsing.
  const selectedOption =
    choice === undefined
      ? 0
      : Math.max(
          0,
          storePlugin.versions.findIndex((v) => v.name === choice),
        );
  const [imageState, setImageState] = useState<'loading' | 'loaded' | 'error'>(() =>
    storePlugin.image_url ? 'loading' : 'error',
  );
  useEffect(() => {
    setImageState(storePlugin.image_url ? 'loading' : 'error');
  }, [storePlugin.image_url]);
  const installedVersionIndex = storePlugin.versions.findIndex((version) => version.name === installedPlugin?.version);
  // Fork: versions from several stores are not in one newest-first order, so compare them when possible.
  const installedVersion = installedPlugin?.version;
  const selected = storePlugin.versions[selectedOption];
  const selectedVersion = selected?.name;
  const versionOrder =
    installedVersion && selectedVersion ? comparePluginVersions(selectedVersion, installedVersion) : null;
  const installType = !installedPlugin
    ? InstallType.INSTALL
    : selectedVersion === installedVersion
      ? InstallType.REINSTALL
      : versionOrder !== null
        ? versionOrder > 0
          ? InstallType.UPDATE
          : InstallType.DOWNGRADE
        : installedVersionIndex < 0 // can happen if installed version is not in store
          ? InstallType.OVERWRITE
          : selectedOption < installedVersionIndex // index order is newest first
            ? InstallType.UPDATE
            : InstallType.DOWNGRADE;

  const { t } = useTranslation();
  if (!selected) return null;
  const root = selected.root ?? storePlugin.tags.some((tag) => tag === 'root');
  const author = selected.author ?? storePlugin.author;
  const store = selected.store ?? storePlugin.store;
  // Stores may omit 'updated' or send a bad value; show no date then.
  const updated = new Date(storePlugin.updated ?? '');

  return (
    <div
      className="deckyStoreCard"
      style={{
        marginLeft: '20px',
        marginRight: '20px',
        marginBottom: '20px',
        display: 'flex',
      }}
    >
      <div
        className="deckyStoreCardImageContainer"
        style={{
          width: '320px',
          height: '200px',
          position: 'relative',
        }}
      >
        {imageState !== 'loaded' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              width: '320px',
              height: '200px',
              background: 'rgba(255, 255, 255, 0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
            }}
          >
            {imageState === 'error' ? 'Missing image' : <Spinner style={{ height: '48px' }} />}
          </div>
        )}
        {storePlugin.image_url && imageState !== 'error' && (
          <img
            className="deckyStoreCardImage"
            loading="lazy"
            decoding="async"
            style={{
              width: '320px',
              height: '200px',
              objectFit: 'cover',
              opacity: imageState === 'loaded' ? 1 : 0,
            }}
            src={storePlugin.image_url}
            onLoad={() => setImageState('loaded')}
            onError={() => setImageState('error')}
          />
        )}
      </div>
      <div
        className="deckyStoreCardInfo"
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          marginLeft: '16px',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          <span
            className="deckyStoreCardTitle"
            style={{
              fontSize: '1.25em',
              fontWeight: 'bold',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              width: '90%',
            }}
          >
            {storePlugin.name}
          </span>
          <span
            className="deckyStoreCardAuthor"
            style={{
              marginRight: 'auto',
              fontSize: '1em',
              maxWidth: '100%',
              overflowWrap: 'anywhere',
            }}
          >
            {author}
            <span
              style={{
                marginLeft: '8px',
                fontSize: '12px',
                color: UI_COLORS.textSub,
                whiteSpace: 'nowrap',
                maxWidth: '240px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                display: 'inline-block',
                verticalAlign: 'bottom',
              }}
            >
              {storeLabel(store, storeNames)}
            </span>
            {!isNaN(updated.getTime()) && (
              <span style={{ marginLeft: '8px', fontSize: '12px', color: UI_COLORS.accentBlue, whiteSpace: 'nowrap' }}>
                {/* React escapes the text; i18next escaping would show "/" in some date formats as "&#x2F;". */}
                {t('PluginCard.plugin_updated', {
                  date: updated.toLocaleDateString(undefined, { dateStyle: 'medium' }),
                  interpolation: { escapeValue: false },
                })}
              </span>
            )}
          </span>
          <span
            className="deckyStoreCardDescription"
            style={{
              fontSize: '13px',
              color: UI_COLORS.textSub,
              WebkitLineClamp: root ? '2' : '3',
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              display: '-webkit-box',
            }}
          >
            {storePlugin.description ? (
              storePlugin.description
            ) : (
              <span>
                <i style={{ color: UI_COLORS.textMuted }}>{t('PluginCard.plugin_no_desc')}</i>
              </span>
            )}
          </span>
          {root && (
            <Focusable
              className="deckyStoreCardDescription deckyStoreCardDescriptionRoot"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                marginTop: 'auto',
                padding: '4px 4px 4px 10px',
                fontSize: '13px',
                fontWeight: 'bold',
                color: UI_COLORS.warning,
                background: UI_COLORS.warningBg,
                border: `1px solid ${UI_COLORS.warningBorder}`,
                borderRadius: '4px',
              }}
            >
              <FaExclamationTriangle style={{ flexShrink: 0 }} />
              <span style={{ flexGrow: 1 }}>{t('PluginCard.plugin_full_access')}</span>
              <DialogButton
                className="deckyStoreCardRootInfo"
                aria-label={t('PluginCard.plugin_full_access_info')}
                style={{ width: 'auto', minWidth: 0, height: '26px', padding: '0 10px' }}
                onClick={() => showModal(<RootInfoModal />)}
                onOKActionDescription={t('PluginCard.plugin_full_access_info')}
              >
                <FaInfoCircle style={{ display: 'block' }} />
              </DialogButton>
            </Focusable>
          )}
          {storePlugin.shadowedByFailedStore && (
            <div
              className="deckyStoreCardDescription"
              style={{ fontSize: '13px', color: UI_COLORS.warning, marginTop: 'auto' }}
            >
              <i>{t('PluginCard.plugin_store_shadowed')}</i>
            </div>
          )}
        </div>
        <div className="deckyStoreCardButtonRow">
          <PanelSectionRow>
            <Focusable
              style={{ display: 'flex', gap: '8px', padding: 0 }}
              navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
            >
              <div
                className="deckyStoreCardInstallContainer"
                style={
                  {
                    paddingTop: '0px',
                    paddingBottom: '0px',
                    flexGrow: 1,
                    '--field-negative-horizontal-margin': 0,
                  } as CSSProperties
                }
              >
                <DialogButton onClick={() => requestPluginInstall(storePlugin.name, selected, installType)}>
                  <span
                    className="deckyStoreCardInstallText"
                    style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '5px' }}
                  >
                    {installType === InstallType.UPDATE ? (
                      <>
                        <FaArrowUp /> {t('PluginCard.plugin_update')}
                      </>
                    ) : installType === InstallType.REINSTALL ? (
                      <>
                        <FaRecycle /> {t('PluginCard.plugin_reinstall')}
                      </>
                    ) : installType === InstallType.DOWNGRADE ? (
                      <>
                        <FaArrowDown /> {t('PluginCard.plugin_downgrade')}
                      </>
                    ) : installType === InstallType.OVERWRITE ? (
                      <>
                        <FaDownload /> {t('PluginCard.plugin_overwrite')}
                      </>
                    ) : (
                      // installType === InstallType.INSTALL (also fallback)
                      <>
                        <FaDownload /> {t('PluginCard.plugin_install')}
                      </>
                    )}
                  </span>
                </DialogButton>
              </div>
              {storePlugin.repoUrl && (
                <DialogButton
                  aria-label={t('PluginCard.plugin_source')}
                  style={{ width: 'auto', minWidth: 0, flexShrink: 0, padding: '0 14px' }}
                  onClick={() => Navigation.NavigateToExternalWeb(storePlugin.repoUrl!)}
                  onOKActionDescription={t('PluginCard.plugin_source')}
                >
                  <FaGithub style={{ display: 'block' }} />
                </DialogButton>
              )}
              <div className="deckyStoreCardVersionContainer" style={{ minWidth: '130px' }}>
                <Dropdown
                  rgOptions={
                    storePlugin.versions.map((version, index) => ({
                      data: index,
                      label: (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                          {version.name}
                          {version.store && (version.store !== storePlugin.store || version.prerelease) && (
                            <span style={{ fontSize: '11px', color: UI_COLORS.textSub }}>
                              {version.prerelease
                                ? t('PluginCard.plugin_prerelease')
                                : storeLabel(version.store, storeNames)}
                            </span>
                          )}
                          {installedPlugin && installedVersionIndex === index ? <FaCheck /> : null}
                        </div>
                      ),
                    })) as SingleDropdownOption[]
                  }
                  menuLabel={t('PluginCard.plugin_version_label') as string}
                  selectedOption={selectedOption}
                  onChange={({ data }) => setChoice(storePlugin.versions[data].name)}
                />
              </div>
            </Focusable>
          </PanelSectionRow>
        </div>
      </div>
    </div>
  );
};

export default memo(PluginCard);
