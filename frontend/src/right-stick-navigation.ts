import { GamepadButton } from '@decky/ui';

import Logger from './logger';
import { DirectionPayload, SessionMode, SteamUILike, createRightStickController } from './rightStickNavigationLogic';
import { createToggleSetting } from './toggleSetting';
import { getSetting, setSetting } from './utils/settings';

const SETTING_KEY = 'rightStickNavigation';

export class RightStickNavigationService extends Logger {
  private controller: ReturnType<typeof createRightStickController>;
  readonly setting = createToggleSetting(
    () => getSetting(SETTING_KEY, false),
    (enabled) => setSetting(SETTING_KEY, enabled),
    (enabled) => this.apply(enabled),
  );

  constructor() {
    super('RightStickNavigationService');
    this.controller = createRightStickController({
      buttons: {
        up: GamepadButton.DIR_UP,
        down: GamepadButton.DIR_DOWN,
        left: GamepadButton.DIR_LEFT,
        right: GamepadButton.DIR_RIGHT,
      },
      getSteamUI: () => window.SteamUIStore as unknown as SteamUILike | undefined,
      getSessionMode: () => DeckyBackend.call<[], SessionMode>('utilities/right_stick/get_session_mode'),
      setFocus: (session, active) =>
        DeckyBackend.call<[string, boolean], void>('utilities/right_stick/set_focus', session, active),
      subscribeDirection: (listener) => {
        const handler = (payload: DirectionPayload) => listener(payload);
        DeckyBackend.addEventListener('loader/right_stick_direction', handler);
        return () => DeckyBackend.removeEventListener('loader/right_stick_direction', handler);
      },
      registerResume: (callback) => {
        try {
          const registration = (
            window as unknown as {
              SteamClient?: {
                System?: { RegisterForOnResumeFromSuspend?: (cb: () => void) => { unregister(): void } };
              };
            }
          ).SteamClient?.System?.RegisterForOnResumeFromSuspend?.(callback);
          return () => registration?.unregister();
        } catch {
          return () => {};
        }
      },
      setIntervalFn: (fn, ms) => window.setInterval(fn, ms),
      clearIntervalFn: (id) => window.clearInterval(id),
    });
  }

  init() {
    return this.setting.load();
  }

  deinit() {
    this.setting.invalidate();
    this.controller.stop();
  }

  private apply(enabled: boolean) {
    if (enabled) {
      this.controller.start();
    } else {
      this.controller.stop();
    }
  }
}
