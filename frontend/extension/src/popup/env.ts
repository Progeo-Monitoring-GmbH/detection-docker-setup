import { ext } from '../browserApi';
import { fillLogin } from '../fill';
import { login, logout, readLogin, transport } from '../portal';
import {
  clearSnapshot,
  deviceId,
  loadPins,
  readSnapshot,
  saveSnapshot,
} from '../store';
import type { Env } from './controller';

/** The controller's surroundings in a real browser. */
export const browserEnv: Env = {
  readLogin,
  login,
  logout,
  transport,
  loadPins,
  deviceId,
  readSnapshot,
  saveSnapshot,
  clearSnapshot,
  activeTab: async () =>
    (await ext().tabs.query({ active: true, currentWindow: true }))[0] ?? null,
  tab: async (tabId) => {
    try {
      return await ext().tabs.get(tabId);
    } catch {
      return null;
    }
  },
  inject: async (tabId, origin, username, password) => {
    try {
      // The top frame only: a login form framed into another site is not filled.
      const [frame] = await ext().scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: fillLogin,
        args: [origin, username, password],
      });
      return frame?.result ?? { ok: false, reason: 'no_access' };
    } catch {
      // A page of the browser or its store, or the tab left the site the
      // popup was opened on (the access of activeTab ends there).
      return { ok: false, reason: 'no_access' };
    }
  },
};
