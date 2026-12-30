import type { ToastData, ToastNotification } from '@decky/api';
import {
  ESteamNotificationAction,
  ErrorBoundary,
  Patch,
  callOriginal,
  findVar,
  injectFCTrampoline,
  replacePatch,
} from '@decky/ui';
import { useEffect } from 'react';

import Toast, { ToastLocation } from '../components/Toast';
import Logger from '../logger';
import { createToastLifecycle } from './toastLifecycle';

// Fork: Steam's active toast popup exposes its own dismiss callback through the renderer props.
const activeToastDismiss = new Map<number, () => void>();

interface ActiveToastNotification {
  nNotificationID?: number;
  notificationID?: number;
}

function notificationId(notification: ActiveToastNotification | undefined): number | undefined {
  return notification?.nNotificationID ?? notification?.notificationID;
}

function ActiveToast({
  toast,
  newIndicator,
  location,
  onDismiss,
  notification,
}: {
  toast: ToastData;
  newIndicator?: boolean;
  location: ToastLocation;
  onDismiss?: () => void;
  notification: ActiveToastNotification;
}) {
  const id = notificationId(notification);
  useEffect(() => {
    if (typeof onDismiss !== 'function' || id === undefined) return;
    activeToastDismiss.set(id, onDismiss);
    return () => {
      if (activeToastDismiss.get(id) === onDismiss) activeToastDismiss.delete(id);
    };
  }, [id, onDismiss]);
  return (
    <ErrorBoundary>
      <Toast toast={toast} newIndicator={newIndicator} location={location} />
    </ErrorBoundary>
  );
}

declare global {
  interface Window {
    __TOASTER_INSTANCE: any;
  }
}

class Toaster extends Logger {
  private toastPatch?: Patch;

  constructor() {
    super('Toaster');

    window.__TOASTER_INSTANCE?.deinit?.();
    window.__TOASTER_INSTANCE = this;

    // Steam's source quotes this as "..." on Stable (Webpack) and `...` on the ESM client (Oxc).
    const ValveToastRenderer = findVar(
      (e) => typeof e == 'function' && /controller:[`"]notification[`"],method:/.test(e?.toString?.() ?? ''),
    );
    // TODO find a way to undo this if possible?
    const patchedRenderer = injectFCTrampoline(ValveToastRenderer);
    this.toastPatch = replacePatch(patchedRenderer, 'component', (args: any[]) => {
      if (args?.[0]?.group?.decky || args?.[0]?.group?.notifications?.[0]?.decky) {
        const onDismiss = typeof args?.[0]?.onDismiss === 'function' ? args[0].onDismiss : undefined;
        return args[0].group.notifications.map((notification: any) => (
          <ActiveToast
            key={notificationId(notification)}
            notification={notification}
            toast={notification.data}
            newIndicator={notification.bNewIndicator}
            location={args?.[0]?.location}
            onDismiss={onDismiss}
          />
        ));
      }
      return callOriginal;
    });

    this.log('Initialized');
  }

  toast(toast: ToastData): ToastNotification {
    if (toast.sound === undefined) toast.sound = 6;
    if (toast.playSound === undefined) toast.playSound = true;
    if (toast.showToast === undefined) toast.showToast = true;
    if (toast.timestamp === undefined) toast.timestamp = new Date();
    if (toast.showNewIndicator === undefined) toast.showNewIndicator = true;
    /* eType 13 
      13: {
        proto: m.mu,
        fnTray: null,
        showToast: !0,
        sound: f.PN.ToastMisc,
        eFeature: l.uX
      }
    */
    const notificationId = window.NotificationStore.m_nNextTestNotificationID++;
    let toastData = {
      nNotificationID: notificationId,
      notificationID: notificationId,
      bNewIndicator: toast.showNewIndicator,
      rtCreated: Date.now(),
      eType: toast.eType || 31,
      eSource: 1, // Client
      nToastDurationMS: toast.duration || (toast.duration = 5e3),
      data: toast,
      decky: true,
    };
    let group: any;
    function fnTray(toast: any, tray: any) {
      group = {
        eType: toast.eType,
        notifications: [toast],
      };
      tray.unshift(group);
    }
    const info = {
      showToast: toast.showToast,
      sound: toast.sound,
      playSound: toast.playSound,
      eFeature: 0,
      toastDurationMS: toastData.nToastDurationMS,
      bCritical: toast.critical,
      fnTray,
    };
    const self = this;
    let expirationTimeout: number;
    function remove() {
      group && window.NotificationStore.RemoveGroupFromTray(group);
      // The queue holds a copy of toastData, so match by ID. The predicate selects entries to keep.
      // @decky/ui types call the field notificationID; Steam's queued copy has nNotificationID.
      window.NotificationStore.RemoveFromToastsWhere(
        (n) => (n as { nNotificationID?: number } | undefined)?.nNotificationID !== toastData.nNotificationID,
      );
    }
    const lifecycle = createToastLifecycle({
      cleanup: remove,
      getActiveDismiss: () => activeToastDismiss.get(toastData.nNotificationID),
    });
    const toastResult: ToastNotification = {
      data: toast,
      dismiss() {
        try {
          expirationTimeout && clearTimeout(expirationTimeout);
          lifecycle.dismiss();
        } catch (e) {
          self.error('Error while dismissing toast:', e);
        }
      },
    };
    if (toast.expiration) {
      expirationTimeout = setTimeout(() => {
        try {
          lifecycle.expire();
        } catch (e) {
          this.error('Error while dismissing expired toast:', e);
        }
      }, toast.expiration);
    }
    try {
      window.NotificationStore.ProcessNotification(info, toastData, ESteamNotificationAction.New);
    } catch (e) {
      this.error('Error while sending toast:', e);
    }
    return toastResult;
  }

  deinit() {
    this.toastPatch?.unpatch();
  }
}

export default Toaster;
