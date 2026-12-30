import { FC } from 'react';
import { useTranslation } from 'react-i18next';
import { FaExclamationTriangle, FaQuestionCircle, FaUserSlash } from 'react-icons/fa';

import type { PickerError } from './pickerState';

const icons = { missing: FaExclamationTriangle, denied: FaUserSlash, unknown: FaQuestionCircle };

const FilePickerError: FC<{ error: PickerError }> = ({ error }) => {
  const { t } = useTranslation();
  const Icon = icons[error.kind];
  return (
    <div role="alert" style={{ textAlign: 'center', margin: 'auto', overflowWrap: 'anywhere' }}>
      <Icon size="2em" />
      <p>
        {error.kind === 'missing' && t('FilePickerError.errors.file_not_found')}
        {error.kind === 'denied' && t('FilePickerError.errors.perm_denied')}
        {error.kind === 'unknown' && t('FilePickerError.errors.unknown', { raw_error: error.message })}
      </p>
    </div>
  );
};

export default FilePickerError;
