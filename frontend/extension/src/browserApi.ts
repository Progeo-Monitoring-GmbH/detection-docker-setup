/**
 * The few WebExtension APIs the extension uses, typed here instead of with a
 * types package: what is not listed is not used. Firefox offers them as
 * `browser`, Chrome and Edge as `chrome`; in Manifest V3 both answer with
 * promises.
 */

type StorageArea = {
  get: (keys?: string | string[] | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
};

export type Tab = { id?: number; url?: string };

type ExtensionApi = {
  storage: { local: StorageArea; session: StorageArea };
  tabs: {
    query: (query: {
      active: boolean;
      currentWindow: boolean;
    }) => Promise<Tab[]>;
    get: (tabId: number) => Promise<Tab>;
    create: (properties: { url: string }) => Promise<Tab>;
  };
  scripting: {
    executeScript: <Args extends unknown[], Result>(injection: {
      target: { tabId: number; frameIds: number[] };
      func: (...args: Args) => Result;
      args: Args;
    }) => Promise<{ result?: Result }[]>;
  };
  alarms: {
    create: (name: string, info: { when: number }) => Promise<void> | void;
    clear: (name: string) => Promise<boolean>;
    onAlarm: {
      addListener: (listener: (alarm: { name: string }) => void) => void;
    };
  };
};

/** Asked for at every use, not at import: the specs put a stand-in there. */
export const ext = (): ExtensionApi => {
  const scope = globalThis as { browser?: ExtensionApi; chrome?: ExtensionApi };
  const api = scope.browser ?? scope.chrome;
  if (!api) {
    throw new Error('not running as a browser extension');
  }
  return api;
};
