import type { SortOptions } from './i18n/TSortOptions';
import type { File } from './index';

export interface FileListing {
  realpath: string;
  files: File[];
  total: number;
}

interface Query {
  path: string;
  max: number;
  sort: SortOptions;
  showHidden: boolean;
  selectedExts?: string[];
}

export interface PickerError {
  kind: 'missing' | 'denied' | 'unknown';
  message: string;
}

export interface PickerState {
  query: Query;
  page: number;
  loading: boolean;
  listing?: FileListing;
  error?: PickerError;
}

type Action =
  | { type: 'change'; query: Partial<Query> }
  | { type: 'more' }
  | { type: 'loaded'; request: PickerState; listing: FileListing }
  | { type: 'failed'; request: PickerState; error: unknown };

function pickerError(error: unknown): PickerError {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
  if (/\[(Errno 2|Errno 20|WinError 3)\]/i.test(message)) return { kind: 'missing', message };
  if (/\[Errno 13\]/i.test(message)) return { kind: 'denied', message };
  return { kind: 'unknown', message };
}

export function firstPage(query: Query): PickerState {
  return { query, page: 1, loading: true };
}

export function hasMorePages({ listing, page, query }: PickerState) {
  return !!listing && page * query.max < listing.total;
}

export function pickerReducer(state: PickerState, action: Action): PickerState {
  if (action.type === 'change') return firstPage({ ...state.query, ...action.query });
  if (action.type === 'more') {
    if (state.loading || !hasMorePages(state)) return state;
    return { ...state, loading: true, page: state.page + 1 };
  }

  // Fork: a reply belongs to the exact request, even after leaving and revisiting the same folder.
  if (action.request !== state) return state;
  if (action.type === 'failed') {
    return { ...state, loading: false, listing: undefined, error: pickerError(action.error) };
  }

  let { listing } = action;
  if (state.listing) {
    // A new directory entry can shift a row across the page boundary.
    const seen = new Set(state.listing.files.map((file) => file.name));
    const files = state.listing.files.concat(listing.files.filter((file) => !seen.has(file.name)));
    listing = { ...listing, files };
  }
  // The backend opens home for an empty path and the parent folder for a file.
  return { ...state, loading: false, query: { ...state.query, path: listing.realpath }, listing };
}

export function childPath(path: string, name: string) {
  return `${path}${path.endsWith('/') ? '' : '/'}${name}`;
}

export function pickerSelection(pickFiles: boolean, listing?: FileListing, file?: File) {
  if (!listing || file?.isdir || pickFiles !== !!file) return;
  const path = listing.realpath;
  return file ? { path: childPath(path, file.name), realpath: file.realpath } : { path, realpath: path };
}
