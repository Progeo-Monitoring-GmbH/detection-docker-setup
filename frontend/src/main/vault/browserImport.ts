import { hostOf, hostsOf, isWebAddress, withScheme } from './hosts';
import { VaultApiError } from './vaultApi';
import type { Item, ItemMeta, ItemSecret } from './vaultClient';

/**
 * The passwords a browser has saved, read from the file its own password
 * manager exports (Chrome, Edge, Firefox, Safari - a CSV file with one login
 * per line). No page and no extension can read a browser's saved passwords
 * directly; the export is the one way out the browsers offer.
 *
 * The file is plain text with every password in it. It is read here, in the
 * page, and never sent anywhere: each login becomes an item, encrypted like
 * one typed into the dialog (vaultClient.createItem).
 */

/**
 * A quoted field from `start` (just after its opening quote): its text, a
 * doubled quote read as one, and where the text goes on after its closing
 * quote. Without a closing quote it runs to the end of the text.
 */
const readQuoted = (source: string, start: number): [string, number] => {
  let value = '';
  let index = start;
  while (index < source.length) {
    const char = source[index];
    if (char !== '"') {
      value += char;
      index += 1;
    } else if (source[index + 1] === '"') {
      value += '"';
      index += 2;
    } else {
      return [value, index + 1];
    }
  }
  return [value, index];
};

/** The rows of a CSV text (RFC 4180): quoted fields, doubled quotes, line breaks inside quotes. Empty lines are left out. */
export const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  const endRow = () => {
    row.push(field);
    field = '';
    if (row.some((value) => value !== '')) {
      rows.push(row);
    }
    row = [];
  };
  // A byte order mark is no part of the first column's name.
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    index += 1;
    if (char === '"' && field === '') {
      [field, index] = readQuoted(source, index);
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      // CR LF is one line break.
      if (char === '\r' && source[index] === '\n') {
        index += 1;
      }
      endRow();
    } else {
      field += char;
    }
  }
  endRow();
  return rows;
};

/** One login of the file, as the item it becomes. */
export type ImportEntry = {
  /** Its place in the file - tells the entries apart in the list. */
  key: number;
  meta: ItemMeta;
  secret: ItemSecret;
};

export type ImportFile = {
  entries: ImportEntry[];
  /** Lines without a password: nothing to keep. */
  withoutPassword: number;
  /** Lines that say the same as an earlier one. */
  repeated: number;
};

/** The file is not what a browser's password manager exports. */
export class NotALoginExport extends Error {
  constructor() {
    super('not a login export');
    this.name = 'NotALoginExport';
  }
}

/**
 * The column names the browsers (and the common password managers) use:
 *   Chrome, Edge   name,url,username,password,note
 *   Firefox        url,username,password,httpRealm,formActionOrigin,…
 *   Safari         Title,URL,Username,Password,Notes,OTPAuth
 */
const COLUMNS = {
  name: ['name', 'title'],
  url: ['url', 'login_uri', 'website', 'web site'],
  username: ['username', 'login_username', 'user name', 'login'],
  password: ['password', 'login_password'],
  notes: ['note', 'notes', 'comment'],
  totp: ['otpauth', 'totp', 'login_totp'],
  folder: ['folder'],
} as const;

/** What the item dialog allows (VaultItemModal). */
const LIMITS = {
  name: 200,
  username: 300,
  password: 1000,
  url: 500,
  totp: 500,
  notes: 5000,
  folder: 100,
};

/** Larger than any browser's export - a file this size is something else. */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;

export const readLoginExport = (text: string): ImportFile => {
  const [header, ...lines] = parseCsv(text);
  const names = (header ?? []).map((name) => name.trim().toLowerCase());
  const column = (field: keyof typeof COLUMNS) =>
    names.findIndex((name) =>
      (COLUMNS[field] as readonly string[]).includes(name),
    );
  const at = {
    name: column('name'),
    url: column('url'),
    username: column('username'),
    password: column('password'),
    notes: column('notes'),
    totp: column('totp'),
    folder: column('folder'),
  };
  if (at.password < 0 || (at.url < 0 && at.name < 0)) {
    throw new NotALoginExport();
  }

  const file: ImportFile = { entries: [], withoutPassword: 0, repeated: 0 };
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    const value = (field: keyof typeof at) =>
      (at[field] < 0 ? '' : (line[at[field]] ?? ''))
        .trim()
        .slice(0, LIMITS[field]);
    // A password is kept as it is - a space at its end may belong to it.
    const password = (line[at.password] ?? '').slice(0, LIMITS.password);
    if (!password) {
      file.withoutPassword += 1;
      return;
    }
    // Chrome also lists the logins of Android apps ("android://…"): no
    // address of a page a login could be offered on.
    const address = value('url');
    const url = isWebAddress(address) ? withScheme(address) : '';
    const username = value('username');
    const same = JSON.stringify([hostOf(url), username, password]);
    if (seen.has(same)) {
      file.repeated += 1;
      return;
    }
    seen.add(same);
    const totp = value('totp');
    const notes = value('notes');
    const folder = value('folder');
    file.entries.push({
      key: index,
      meta: {
        // Firefox names no login: its site stands for it.
        name: value('name') || hostOf(url) || username || address || '–',
        ...(username ? { username } : {}),
        ...(url ? { urls: [url] } : {}),
        ...(folder ? { folder } : {}),
      },
      secret: {
        password,
        ...(totp ? { totp } : {}),
        ...(notes ? { notes } : {}),
      },
    });
  });
  return file;
};

/**
 * Is this login in the vault already? Told from what the list knows - the
 * same user name on the same site (without a site: under the same name).
 * The passwords are not compared: that would fetch every secret.
 */
export const alreadyIn = (entry: ImportEntry, items: readonly Item[]) => {
  const hosts = hostsOf(entry.meta.urls);
  const username = entry.meta.username ?? '';
  return items.some((item) => {
    if (!item.meta || (item.meta.username ?? '') !== username) {
      return false;
    }
    return hosts.length
      ? hostsOf(item.meta.urls).some((host) => hosts.includes(host))
      : !hostsOf(item.meta.urls).length && item.meta.name === entry.meta.name;
  });
};

export type ImportOutcome = {
  imported: number;
  /** What the server did not take, each with its reason. */
  failed: { entry: ImportEntry; error: unknown }[];
  /** Not tried any more: the import stopped (stoppedBy says why). */
  left: number;
  stoppedBy: unknown;
};

/** Refusals that the next item would meet as well: the import stops there. */
const STOPS = new Set([
  'network',
  'not_authenticated',
  'vault_locked',
  'vault_full',
  'role_required',
  'permission_required',
  'membership_pending',
  'not_found',
]);

/**
 * Create the entries one after the other. An entry the server refuses for
 * itself is noted and the next one tried; a refusal that concerns all of
 * them ends the import.
 */
export const importEntries = async (
  entries: readonly ImportEntry[],
  create: (entry: ImportEntry) => Promise<unknown>,
  onProgress?: (done: number) => void,
): Promise<ImportOutcome> => {
  const outcome: ImportOutcome = {
    imported: 0,
    failed: [],
    left: 0,
    stoppedBy: null,
  };
  for (const [index, entry] of entries.entries()) {
    try {
      await create(entry);
      outcome.imported += 1;
    } catch (error) {
      if (!(error instanceof VaultApiError) || STOPS.has(error.code)) {
        outcome.stoppedBy = error;
        outcome.left = entries.length - index;
        break;
      }
      outcome.failed.push({ entry, error });
    }
    onProgress?.(index + 1);
  }
  return outcome;
};
