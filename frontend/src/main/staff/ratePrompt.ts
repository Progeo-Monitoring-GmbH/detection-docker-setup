/**
 * The prompt after a staff login to rate a few measure events (RatePromptModal):
 * the login marks it for this tab, the modal takes the mark once.
 */
import type { MeasureEventRow } from './measureEvents';

const KEY = 'progeo.measureEventsPrompt';

/** GET: rule "leak" events the user has not rated yet (the training queue, backend _prompt_rows). */
export const PROMPT_URL = '/v1/measure-events/prompt/';
/** Events asked for after a login. */
export const PROMPT_COUNT = 3;

export type PromptAnswer = {
  events: MeasureEventRow[];
  /** The ids among them in the evaluation set (the backend's fixed random sample). */
  evaluation: number[];
};

/** Called on a login: ask once in this tab (sessionStorage - unavailable: no prompt). */
export const markRatePrompt = () => {
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // private mode / blocked storage: no prompt, nothing else breaks
  }
};

const DAY_KEY = 'progeo.measureEventsPromptDay';

/** The local day as YYYY-MM-DD. */
const today = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/**
 * Whether the prompt was shown to this user today already (in this browser) - it
 * asks at most once a day, however often they log in.
 */
export const promptedToday = (userId: number | string | null) => {
  try {
    return localStorage.getItem(DAY_KEY) === `${userId ?? ''}:${today()}`;
  } catch {
    return false;
  }
};

/** The prompt was shown to this user: not again today. */
export const markPrompted = (userId: number | string | null) => {
  try {
    localStorage.setItem(DAY_KEY, `${userId ?? ''}:${today()}`);
  } catch {
    // blocked storage: it may ask again at the next login
  }
};

/** Whether a login waits for the prompt - true once, the mark is taken. */
export const takeRatePrompt = () => {
  try {
    const pending = sessionStorage.getItem(KEY) === '1';
    sessionStorage.removeItem(KEY);
    return pending;
  } catch {
    return false;
  }
};
