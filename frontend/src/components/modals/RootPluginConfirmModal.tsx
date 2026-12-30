import { ConfirmModal, TextField, ToggleField } from '@decky/ui';
import { FC, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FaExclamationTriangle } from 'react-icons/fa';

import { InstallType } from '../../plugin';
import { PASSWORD_RETRY_SECONDS, rootApprovalErrorKind } from '../../rootApproval';
import { UI_COLORS } from '../../utils/uiStyles';

interface RootPluginConfirmModalProps {
  name: string;
  version: string;
  installType: InstallType;
  artifactHost: string;
  // How long the backend waits for the answer.
  validSeconds: number;
  // The sudo password to confirm, or null to cancel.
  onAnswer(password: string | null): Promise<unknown>;
  closeModal?(): void;
}

// Fork: every install or update of a plugin that needs root waits for this box.
// The user must wait, switch on the acknowledgement and enter the sudo password;
// the root plugin host checks the password.
const WAIT_SECONDS = 10;
// Close the box this long before the backend stops waiting, so a late click cannot be lost.
const EXPIRY_MARGIN_SECONDS = 5;

const RootPluginConfirmModal: FC<RootPluginConfirmModalProps> = ({
  name,
  version,
  installType,
  artifactHost,
  validSeconds,
  onAnswer,
  closeModal,
}) => {
  const { t } = useTranslation();
  const [waitTimer, setWaitTimer] = useState(WAIT_SECONDS);
  const [retryTimer, setRetryTimer] = useState(0);
  const [acknowledged, setAcknowledged] = useState(false);
  const [password, setPassword] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);
  const submitting = useRef(false);
  const passwordField = useRef<HTMLDivElement>(null);
  const isUpdate = installType === InstallType.UPDATE || installType === InstallType.DOWNGRADE;
  const buttonWait = Math.max(waitTimer, retryTimer);

  useEffect(() => {
    if (waitTimer <= 0) return;
    const timer = setTimeout(() => setWaitTimer(waitTimer - 1), 1000);
    return () => clearTimeout(timer);
  }, [waitTimer]);

  useEffect(() => {
    if (retryTimer <= 0) return;
    const timer = setTimeout(() => setRetryTimer(retryTimer - 1), 1000);
    return () => clearTimeout(timer);
  }, [retryTimer]);

  useEffect(() => {
    if (!checking && error) passwordField.current?.querySelector('input')?.focus();
  }, [checking, error]);

  useEffect(() => {
    const expiry = setTimeout(
      () => {
        if (done.current) return;
        done.current = true;
        setPassword('');
        closeModal?.();
        // A password check that still runs must not install after this message.
        onAnswer(null).catch(() => {});
        DeckyPluginLoader.toaster.toast({ title: t('RootPluginConfirm.expired', { name }), body: null });
      },
      Math.max(0, validSeconds - EXPIRY_MARGIN_SECONDS) * 1000,
    );
    return () => clearTimeout(expiry);
  }, []);

  const cancelled = () => {
    if (done.current) return;
    done.current = true;
    setPassword('');
    closeModal?.();
    onAnswer(null).catch(() => {});
  };

  const submit = async () => {
    if (done.current || submitting.current) return;
    if (waitTimer > 0 || retryTimer > 0 || !acknowledged || !password) return;
    submitting.current = true;
    setChecking(true);
    setError(null);
    try {
      await onAnswer(password);
      if (done.current) return;
      done.current = true;
      setPassword('');
      setChecking(false);
      closeModal?.();
    } catch (e) {
      if (done.current) return;
      setChecking(false);
      const kind = rootApprovalErrorKind(e);
      if (kind === 'wrong-password' || kind === 'retry-wait') {
        setPassword('');
        setError(
          kind === 'wrong-password'
            ? t('RootPluginConfirm.wrong_password')
            : e instanceof Error
              ? e.message
              : String(e),
        );
        setRetryTimer(PASSWORD_RETRY_SECONDS);
      } else if (kind === 'cancelled') {
        done.current = true;
        setPassword('');
        closeModal?.();
      } else {
        done.current = true;
        setPassword('');
        DeckyPluginLoader.toaster.toast({
          title: t('RootPluginConfirm.failed', { name }),
          body: e instanceof Error ? e.message : String(e),
        });
        closeModal?.();
      }
    } finally {
      submitting.current = false;
    }
  };

  return (
    <ConfirmModal
      bOKDisabled={checking || waitTimer > 0 || retryTimer > 0 || !acknowledged || !password}
      onOK={() => void submit()}
      onCancel={cancelled}
      onEscKeypress={cancelled}
      strTitle={
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <FaExclamationTriangle style={{ color: UI_COLORS.warning, flexShrink: 0 }} />
          {t('RootPluginConfirm.title', { name })}
        </div>
      }
      strOKButtonText={
        checking
          ? t('RootPluginConfirm.button_checking')
          : buttonWait > 0
            ? t('RootPluginConfirm.button_wait', { timer: buttonWait })
            : t(isUpdate ? 'RootPluginConfirm.button_update' : 'RootPluginConfirm.button_install')
      }
      strCancelButtonText={t('RootPluginConfirm.button_cancel')}
    >
      <div style={{ color: UI_COLORS.danger }}>{t('RootPluginConfirm.desc', { name, version })}</div>
      <div style={{ marginTop: '0.5em' }}>{t('RootPluginConfirm.source', { host: artifactHost })}</div>
      <ToggleField
        label={t('RootPluginConfirm.acknowledge', { name })}
        checked={acknowledged}
        onChange={setAcknowledged}
        bottomSeparator="none"
      />
      <div ref={passwordField}>
        <TextField
          label={t('RootPluginConfirm.password')}
          bIsPassword
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      {error && <div style={{ color: UI_COLORS.danger, marginTop: '0.5em' }}>{error}</div>}
    </ConfirmModal>
  );
};

export default RootPluginConfirmModal;
