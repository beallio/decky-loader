import { DialogButton, Focusable, IconsModule, NavEntryPositionPreferences, Navigation } from '@decky/ui';
import { ComponentType, ExoticComponent, FC } from 'react';
import { useTranslation } from 'react-i18next';
import { FaClock, FaDownload, FaInfo, FaSyncAlt, FaUser } from 'react-icons/fa';

import { ICON_BUTTON_STYLE, UI_COLORS } from '../../../../utils/uiStyles';

// Fork: Steam's own icons from @decky/ui's IconsModule, validated before rendering.
const steamIcons = IconsModule as Record<string, unknown> | undefined;
const getRenderableIcon = (icon: unknown): ComponentType | ExoticComponent | undefined =>
  typeof icon === 'function' || (typeof icon === 'object' && icon !== null && '$$typeof' in icon)
    ? (icon as ComponentType | ExoticComponent)
    : undefined;
const SteamAuthorIcon = getRenderableIcon(steamIcons?.User);
const SteamClockIcon = getRenderableIcon(steamIcons?.Clock);
const SteamUpdatedIcon = getRenderableIcon(steamIcons?.Reload);

export const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

interface PullRequestRowProps {
  title: string;
  link: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  /** Short labels after the dates, for example "Fork". */
  labels?: string[];
  /** The text before the buttons. */
  value: string;
  installDisabled: boolean;
  onInstall(): void;
}

/** One pull request of the loader or of a plugin. */
const PullRequestRow: FC<PullRequestRowProps> = ({
  title,
  link,
  author,
  createdAt,
  updatedAt,
  labels = [],
  value,
  installDisabled,
  onInstall,
}) => {
  const { t } = useTranslation();
  return (
    <li>
      <div style={{ display: 'flex', alignItems: 'center', minHeight: '58px', padding: '6px 8px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0 }}>
          <div
            style={{
              color: UI_COLORS.textPrimary,
              fontSize: '16px',
              fontWeight: 500,
              lineHeight: '20px',
              marginBottom: '4px',
            }}
          >
            {title}
          </div>
          <div
            style={{
              color: UI_COLORS.textSub,
              fontSize: '12px',
              fontWeight: 700,
              lineHeight: '22px',
              letterSpacing: '0.5px',
              textTransform: 'uppercase',
            }}
          >
            <span className="decky-testing-icon">{SteamAuthorIcon ? <SteamAuthorIcon /> : <FaUser />}</span>
            {t('Testing.author', { author })}
            {' · '}
            <span className="decky-testing-icon">{SteamClockIcon ? <SteamClockIcon /> : <FaClock />}</span>
            {t('Testing.opened', { date: formatDate(createdAt) })}
            {' · '}
            <span className="decky-testing-icon">{SteamUpdatedIcon ? <SteamUpdatedIcon /> : <FaSyncAlt />}</span>
            {t('Testing.updated', { date: formatDate(updatedAt) })}
            {labels.map((label) => ` · ${label}`)}
          </div>
        </div>
        <span
          style={{
            color: UI_COLORS.textPrimary,
            fontSize: '12px',
            fontWeight: 700,
            lineHeight: '22px',
            letterSpacing: '0.5px',
            textTransform: 'uppercase',
            whiteSpace: 'nowrap',
            maxWidth: '35%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            margin: '0 8px',
            flexShrink: 0,
          }}
        >
          {value}
        </span>
        <Focusable
          style={{ display: 'flex', gap: '8px', height: '40px', flexShrink: 0 }}
          navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
        >
          <DialogButton
            style={ICON_BUTTON_STYLE}
            aria-label={t('Testing.install')}
            disabled={installDisabled}
            onClick={onInstall}
            onOKActionDescription={t('Testing.install')}
          >
            <FaDownload aria-hidden="true" style={{ display: 'block' }} />
          </DialogButton>
          <DialogButton
            style={ICON_BUTTON_STYLE}
            aria-label={t('Testing.info')}
            onClick={() => Navigation.NavigateToExternalWeb(link)}
            onOKActionDescription={t('Testing.info')}
          >
            <FaInfo aria-hidden="true" style={{ display: 'block' }} />
          </DialogButton>
        </Focusable>
      </div>
    </li>
  );
};

export default PullRequestRow;
