import {
  ControlsList,
  DialogBody,
  DialogButton,
  DialogButtonPrimary,
  DialogControlsSection,
  DialogFooter,
  Dropdown,
  Focusable,
  Marquee,
  SteamSpinner,
  TextField,
  ToggleField,
  gamepadDialogClasses,
} from '@decky/ui';
import { filesize } from 'filesize';
import { FunctionComponent, useCallback, useEffect, useMemo, useReducer } from 'react';
import { DefaultExtensionType, FileIcon, defaultStyles } from 'react-file-icon';
import { useTranslation } from 'react-i18next';
import { FaArrowUp, FaFolder } from 'react-icons/fa';

import Logger from '../../../logger';
import { UI_COLORS } from '../../../utils/uiStyles';
import DropdownMultiselect from '../DropdownMultiselect';
import FilePickerError from './FilePickerError';
import TSortOption, { SortOptions } from './i18n/TSortOptions';
import { styleDefObj } from './iconCustomizations';
import { FileListing, childPath, firstPage, hasMorePages, pickerReducer, pickerSelection } from './pickerState';

const logger = new Logger('FilePicker');

export interface FilePickerProps {
  startPath?: string | null;
  includeFiles?: boolean;
  includeFolders?: boolean;
  filter?: RegExp | ((file: File) => boolean);
  validFileExtensions?: string[];
  allowAllFiles?: boolean;
  defaultHidden?: boolean;
  max?: number;
  fileSelType?: FileSelectionType;
  onSubmit: (val: { path: string; realpath: string }) => void;
  closeModal?: () => void;
}

export interface File {
  isdir: boolean;
  ishidden: boolean;
  name: string;
  realpath: string;
  size: number;
  modified: number;
  created: number;
}

export enum FileSelectionType {
  FILE,
  FOLDER,
}

const sortOptions = [
  {
    data: SortOptions.name_desc,
    label: <TSortOption trans_part={SortOptions.name_desc} />,
  },
  {
    data: SortOptions.name_asc,
    label: <TSortOption trans_part={SortOptions.name_asc} />,
  },
  {
    data: SortOptions.modified_desc,
    label: <TSortOption trans_part={SortOptions.modified_desc} />,
  },
  {
    data: SortOptions.modified_asc,
    label: <TSortOption trans_part={SortOptions.modified_asc} />,
  },
  {
    data: SortOptions.created_desc,
    label: <TSortOption trans_part={SortOptions.created_desc} />,
  },
  {
    data: SortOptions.created_asc,
    label: <TSortOption trans_part={SortOptions.created_asc} />,
  },
  {
    data: SortOptions.size_desc,
    label: <TSortOption trans_part={SortOptions.size_desc} />,
  },
  {
    data: SortOptions.size_asc,
    label: <TSortOption trans_part={SortOptions.size_asc} />,
  },
];

const getList = DeckyBackend.callable<
  [
    path: string,
    includeFiles?: boolean,
    includeFolders?: boolean,
    includeExt?: string[] | null,
    includeHidden?: boolean,
    orderBy?: SortOptions,
    filterFor?: RegExp | ((file: File) => boolean) | null,
    pageNumber?: number,
    max?: number,
  ],
  FileListing
>('utilities/filepicker_ls');

const iconStyles = {
  paddingRight: '10px',
  width: '1em',
};

const FilePicker: FunctionComponent<FilePickerProps> = ({
  startPath,
  // What are we allowing to show in the file picker
  includeFiles = true,
  includeFolders = true,
  // Parameter for specifying a specific filename match
  filter = undefined,
  // Filter for specific extensions as an array
  validFileExtensions = undefined,
  // Allow to override the fixed extension above
  allowAllFiles = true,
  // If we need to show hidden files and folders (both Win and Linux should work)
  defaultHidden = false, // false by default makes sense for most users
  // How many files per page to show, default 1000
  max = 1000,
  // Which picking option to select by default
  fileSelType = FileSelectionType.FOLDER,
  onSubmit,
  closeModal,
}) => {
  const { t } = useTranslation();

  // An empty start path lets the backend choose the home folder.
  let start = startPath ?? '';
  if (start !== '/' && start.endsWith('/')) start = start.substring(0, start.length - 1); // remove trailing path
  const [state, dispatch] = useReducer(
    pickerReducer,
    { path: start, max, sort: SortOptions.name_desc, showHidden: defaultHidden, selectedExts: validFileExtensions },
    firstPage,
  );
  const { query, listing, error, page, loading } = state;
  const { path, sort, showHidden, selectedExts } = query;
  const pickFiles = fileSelType === FileSelectionType.FILE;
  const folder = !loading && pickerSelection(pickFiles, listing);
  const showMore = hasMorePages(state);

  function setPath(path: string) {
    dispatch({ type: 'change', query: { path } });
  }

  function submit(selection: { path: string; realpath: string }) {
    onSubmit(selection);
    closeModal?.();
  }

  const validExtsOptions = useMemo(() => {
    let validExt: { label: string; value: string }[] = [];
    if (validFileExtensions) {
      if (allowAllFiles) {
        validExt.push({ label: t('FilePickerIndex.files.all_files'), value: 'all_files' });
      }
      validExt.push(...validFileExtensions.map((x) => ({ label: x, value: x })));
    }
    return validExt;
  }, [validFileExtensions, allowAllFiles]);

  const handleExtsSelect = useCallback(
    (val: string[]) => {
      const next = allowAllFiles && val.includes('all_files') ? ['all_files'] : val;
      if (!next.length || (next.length === selectedExts?.length && next.every((ext) => selectedExts.includes(ext))))
        return;
      dispatch({ type: 'change', query: { selectedExts: next } });
    },
    [allowAllFiles, selectedExts],
  );

  useEffect(() => {
    if (!loading) return;
    getList(path, includeFiles, includeFolders, selectedExts, showHidden, sort, filter, page, query.max).then(
      (listing) => dispatch({ type: 'loaded', request: state, listing }),
      (error) => {
        logger.debug(error);
        dispatch({ type: 'failed', request: state, error });
      },
    );
  }, [state, includeFiles, includeFolders, filter]);

  return (
    <div
      className="deckyFilePicker"
      style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 144px)' }}
    >
      <style>{`
        :where(.deckyFileMetadata) { font-size: 14px; color: ${UI_COLORS.textBody}; }
        .deckyFilePicker .DialogButton:is(.gpfocus, :focus, :hover) .deckyFileMetadata { color: inherit; }
      `}</style>
      <DialogBody style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
        <DialogControlsSection style={{ flexShrink: 0 }}>
          <Focusable flow-children="right" style={{ display: 'flex', marginBottom: '1em' }}>
            <DialogButton
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: 'unset',
                width: '40px',
                borderRadius: 'unset',
                margin: '0',
                padding: '10px',
              }}
              onClick={() => {
                const newPathArr = path.split('/');
                const lastPath = newPathArr.pop();
                //If I have a single / with spaces, pop the array twice
                if (lastPath?.match(/^\/\s*$/) != null) newPathArr.pop();
                let newPath = newPathArr.join('/');
                if (newPath == '') newPath = '/';
                setPath(newPath);
              }}
              aria-label={t('FilePickerIndex.folder.up')}
              onOKActionDescription={t('FilePickerIndex.folder.up')}
            >
              <FaArrowUp />
            </DialogButton>
            <div style={{ width: '100%' }}>
              <TextField
                value={path}
                onChange={(e) => {
                  e.target.value && setPath(e.target.value);
                }}
                style={{ height: '100%' }}
              />
            </div>
          </Focusable>
          <ControlsList alignItems="center" spacing="standard">
            <ToggleField
              highlightOnFocus={false}
              label={t('FilePickerIndex.files.show_hidden')}
              bottomSeparator="none"
              checked={showHidden}
              onChange={() => dispatch({ type: 'change', query: { showHidden: !showHidden } })}
            />
            <Dropdown
              rgOptions={sortOptions}
              selectedOption={sort}
              onChange={(x) => dispatch({ type: 'change', query: { sort: x.data } })}
            />
            {validFileExtensions && (
              <DropdownMultiselect
                label={t('FilePickerIndex.files.file_type')}
                items={validExtsOptions}
                selected={selectedExts ? selectedExts : []}
                onSelect={handleExtsSelect}
              />
            )}
          </ControlsList>
        </DialogControlsSection>
        <DialogControlsSection style={{ marginTop: '1em', minHeight: 0, flex: 1 }}>
          <Focusable
            flow-children="down"
            style={{ display: 'flex', gap: '.25em', flexDirection: 'column', height: '100%', overflowY: 'auto' }}
          >
            {loading && !listing && <SteamSpinner style={{ height: '100%' }} />}
            {listing?.files.map((file) => {
              const extension = file.realpath.split('.').pop() as string;
              return (
                <DialogButton
                  key={file.realpath}
                  style={{ borderRadius: 'unset', margin: '0', padding: '10px', flexShrink: 0 }}
                  disabled={!file.isdir && !pickFiles}
                  onClick={() => {
                    if (file.isdir) return setPath(childPath(path, file.name));
                    const selection = pickerSelection(pickFiles, listing, file);
                    if (selection) submit(selection);
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-start' }}>
                    {file.isdir ? (
                      <FaFolder style={iconStyles} />
                    ) : (
                      <div style={iconStyles}>
                        {file.realpath.includes('.') ? (
                          <FileIcon
                            {...defaultStyles[extension as DefaultExtensionType]}
                            // @ts-expect-error
                            {...styleDefObj[extension]}
                            extension={''}
                          />
                        ) : (
                          <FileIcon />
                        )}
                      </div>
                    )}
                    <Marquee>{file.name}</Marquee>
                  </div>
                  <div
                    className={`deckyFileMetadata ${gamepadDialogClasses.FieldDescription}`}
                    style={{ display: 'flex', textAlign: 'left', marginTop: '.25em' }}
                  >
                    {file.isdir ? t('FilePickerIndex.folder.label') : filesize(file.size, { standard: 'iec' })}
                    <span style={{ marginLeft: 'auto' }}>{new Date(file.modified * 1000).toLocaleString()}</span>
                  </div>
                </DialogButton>
              );
            })}
            {error && <FilePickerError error={error} />}
          </Focusable>
        </DialogControlsSection>
      </DialogBody>
      {(showMore || folder) && (
        <DialogFooter style={{ flexShrink: 0 }}>
          <Focusable style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '10px' }}>
            {showMore && (
              <DialogButton disabled={loading} onClick={() => dispatch({ type: 'more' })}>
                {t('FilePickerIndex.folder.show_more')}
              </DialogButton>
            )}
            {folder && (
              <DialogButtonPrimary onClick={() => submit(folder)}>
                {t('FilePickerIndex.folder.select')}
              </DialogButtonPrimary>
            )}
          </Focusable>
        </DialogFooter>
      )}
    </div>
  );
};

export default FilePicker;
