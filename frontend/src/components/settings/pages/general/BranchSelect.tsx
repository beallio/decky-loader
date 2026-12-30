import { Dropdown, Field } from '@decky/ui';
import { FunctionComponent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { applyBranch } from '../../../../branchSelection';
import Logger from '../../../../logger';
import { checkForUpdates } from '../../../../updater';
import { getSetting, setSetting } from '../../../../utils/settings';
import { UI_COLORS } from '../../../../utils/uiStyles';

const logger = new Logger('BranchSelect');

export enum UpdateBranch {
  Stable,
  Prerelease,
  Testing,
}

enum LessUpdateBranch {
  Stable,
  Prerelease,
}

const BranchSelect: FunctionComponent<{}> = () => {
  const { t } = useTranslation();
  const tBranches = [
    t('BranchSelect.update_channel.stable'),
    t('BranchSelect.update_channel.prerelease'),
    t('BranchSelect.update_channel.testing'),
  ];
  const [savedBranch, setSavedBranch] = useState<UpdateBranch>(UpdateBranch.Stable);
  const [selectedBranch, setSelectedBranch] = useState<UpdateBranch>(UpdateBranch.Stable);
  const [pending, setPending] = useState<boolean>(true);
  const [error, setError] = useState<'save' | 'check'>();

  useEffect(() => {
    getSetting<UpdateBranch>('branch', UpdateBranch.Stable).then(
      (branch) => {
        setSavedBranch(branch);
        setSelectedBranch(branch);
        setPending(false);
      },
      (e) => {
        logger.warn('Could not read the update channel', e);
        setPending(false);
      },
    );
  }, []);

  return (
    // Returns numerical values from 0 to 2 (with current branch setup as of 6/16/23)
    // 0 being stable, 1 being pre-release and 2 being testing (not a branch!)
    <Field
      label={t('BranchSelect.update_channel.label')}
      description={
        error && (
          <span role="alert" style={{ color: UI_COLORS.danger }}>
            {t(
              error === 'save' ? 'BranchSelect.update_channel.save_failed' : 'BranchSelect.update_channel.check_failed',
            )}
          </span>
        )
      }
      childrenContainerWidth={'fixed'}
    >
      <Dropdown
        disabled={pending}
        rgOptions={Object.values(selectedBranch == UpdateBranch.Testing ? UpdateBranch : LessUpdateBranch)
          .filter((branch) => typeof branch == 'number')
          .map((branch) => ({
            label: tBranches[branch as number],
            data: branch,
          }))}
        selectedOption={selectedBranch}
        onChange={async (newVal) => {
          if (pending) return;
          const branch = newVal.data as UpdateBranch;
          setError(undefined);
          setPending(true);
          setSelectedBranch(branch);
          const result = await applyBranch(
            branch,
            savedBranch,
            (value) => setSetting('branch', value),
            checkForUpdates,
          );
          setSavedBranch(result.saved);
          setSelectedBranch(result.value);
          setError(result.error);
          setPending(false);
          logger.log('switching branches!');
        }}
      />
    </Field>
  );
};

export default BranchSelect;
