export interface ToastLifecycleOptions {
  /** Removes the toast from Steam's tray and waiting queue. */
  cleanup: () => void;
  /** Returns Steam's dismiss callback when this toast's popup is on screen. */
  getActiveDismiss?: () => (() => void) | undefined;
}

export interface ToastLifecycle {
  /** Closes the active popup (when available) and cleans up the tray/queue. */
  dismiss(): void;
  /** Cleans up the tray/queue without cutting the active popup's display time. */
  expire(): void;
}

export function createToastLifecycle({ cleanup, getActiveDismiss }: ToastLifecycleOptions): ToastLifecycle {
  let dismissed = false;
  let cleaned = false;

  const expire = () => {
    if (cleaned) return;
    cleaned = true;
    cleanup();
  };

  return {
    dismiss() {
      if (dismissed) return;
      dismissed = true;
      try {
        // The popup can outlive the tray entry; the callback belongs to this toast only.
        getActiveDismiss?.()?.();
      } finally {
        expire();
      }
    },
    expire,
  };
}
