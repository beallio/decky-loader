export interface FilePickerResult {
  path: string;
  realpath: string;
}

export interface FilePickerHandle {
  Close: () => void;
  ClosedPromise: Promise<void>;
}

/**
 * Opens the file picker and settles its promise, closing only its own modal
 * handle when the optional signal aborts. Cancel still closes the modal itself.
 */
export function openCancellableFilePicker(
  signal: AbortSignal | undefined,
  open: (submit: (file: FilePickerResult) => void, cancel: () => void) => FilePickerHandle,
): Promise<FilePickerResult> {
  return new Promise<FilePickerResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }

    let handle: FilePickerHandle | undefined;
    let settled = false;
    let closeOnOpen = false;
    const cleanup = () => signal?.removeEventListener('abort', onAbort);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (handle) handle.Close();
      else closeOnOpen = true;
    };

    const submit = (file: FilePickerResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(file);
    };

    const cancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject('User canceled');
    };

    // Listen before opening so an abort raised inside showModal still stops the
    // picker; the handle is closed below once it exists.
    signal?.addEventListener('abort', onAbort);
    try {
      handle = open(submit, cancel);
    } catch (e) {
      cleanup();
      throw e;
    }

    if (closeOnOpen) handle.Close();
    handle.ClosedPromise.then(cancel, cancel);
  });
}
