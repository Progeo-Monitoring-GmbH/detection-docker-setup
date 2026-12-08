import { describe, expect, it, vi } from 'vitest';
import {
  alreadyIn,
  type ImportEntry,
  importEntries,
  NotALoginExport,
  parseCsv,
  readLoginExport,
} from './browserImport';
import { VaultApiError } from './vaultApi';
import type { Item } from './vaultClient';

/** The export files of the browsers' password managers, and what becomes of their lines. */

const CHROME = [
  'name,url,username,password,note',
  'portal.progeo.com,https://portal.progeo.com/login,technik@progeo.com,Portal-Passwort-1,',
  'Lieferant,https://lieferant.test/,einkauf,"Komma, ""Anführung"" und',
  'Zeilenumbruch",Kundennummer 4711',
  'App,android://abc123@com.progeo.app/,technik,App-Passwort-1,',
  '',
].join('\r\n');

const FIREFOX = [
  '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"',
  '"https://portal.progeo.com","technik@progeo.com","Portal-Passwort-1",,"https://portal.progeo.com","{1f0c}","1700000000000","1700000000000","1700000000000"',
].join('\n');

const SAFARI = [
  'Title,URL,Username,Password,Notes,OTPAuth',
  'Kundenportal (technik),https://portal.progeo.com/,technik,Portal-Passwort-1,Hinweis,otpauth://totp/Portal?secret=JBSWY3DPEHPK3PXP',
].join('\n');

const entry = (
  key: number,
  name: string,
  username: string,
  url?: string,
): ImportEntry => ({
  key,
  meta: { name, username, ...(url ? { urls: [url] } : {}) },
  secret: { password: `Passwort-${key}` },
});

const item = (name: string, username: string, urls?: string[]): Item => ({
  id: name,
  vaultId: 'v',
  version: 1,
  updatedAt: null,
  updatedBy: null,
  meta: { name, username, ...(urls ? { urls } : {}) },
  problem: null,
});

describe('reading CSV', () => {
  it('reads quoted fields with commas, quotes and line breaks in them', () => {
    expect(parseCsv('a,b\r\n"1,5","sagt ""ja"""\n"zwei\nZeilen",x\n')).toEqual([
      ['a', 'b'],
      ['1,5', 'sagt "ja"'],
      ['zwei\nZeilen', 'x'],
    ]);
  });

  it('skips a byte order mark and empty lines, and keeps empty fields', () => {
    expect(parseCsv('﻿url,username\n\n\nhttps://progeo.com,\n')).toEqual([
      ['url', 'username'],
      ['https://progeo.com', ''],
    ]);
    expect(parseCsv('')).toEqual([]);
  });
});

describe('the export of a browser', () => {
  it('reads what Chrome and Edge write', () => {
    const file = readLoginExport(CHROME);
    expect(file.withoutPassword).toBe(0);
    expect(file.entries.map(({ meta, secret }) => ({ meta, secret }))).toEqual([
      {
        meta: {
          name: 'portal.progeo.com',
          username: 'technik@progeo.com',
          urls: ['https://portal.progeo.com/login'],
        },
        secret: { password: 'Portal-Passwort-1' },
      },
      {
        meta: {
          name: 'Lieferant',
          username: 'einkauf',
          urls: ['https://lieferant.test/'],
        },
        secret: {
          password: 'Komma, "Anführung" und\r\nZeilenumbruch',
          notes: 'Kundennummer 4711',
        },
      },
      // The login of an app: kept, without an address to offer it on.
      {
        meta: { name: 'App', username: 'technik' },
        secret: { password: 'App-Passwort-1' },
      },
    ]);
  });

  it('reads what Firefox writes - the site stands for the missing name', () => {
    expect(readLoginExport(FIREFOX).entries).toMatchObject([
      {
        meta: {
          name: 'portal.progeo.com',
          username: 'technik@progeo.com',
          urls: ['https://portal.progeo.com'],
        },
        secret: { password: 'Portal-Passwort-1' },
      },
    ]);
  });

  it('reads what Safari writes, with the one-time code secret', () => {
    expect(readLoginExport(SAFARI).entries).toMatchObject([
      {
        meta: { name: 'Kundenportal (technik)', username: 'technik' },
        secret: {
          password: 'Portal-Passwort-1',
          notes: 'Hinweis',
          totp: 'otpauth://totp/Portal?secret=JBSWY3DPEHPK3PXP',
        },
      },
    ]);
  });

  it('leaves out lines without a password and lines that repeat one', () => {
    const file = readLoginExport(
      [
        'name,url,username,password',
        'a,https://progeo.com/a,technik,Passwort-1',
        'b,https://progeo.com/b,technik,Passwort-1',
        'c,https://progeo.com/,technik,Passwort-2',
        'd,https://progeo.com/,technik,',
      ].join('\n'),
    );
    // The same site, name and password twice - another password is another login.
    expect(file.entries.map((line) => line.meta.name)).toEqual(['a', 'c']);
    expect(file).toMatchObject({ repeated: 1, withoutPassword: 1 });
  });

  it('keeps a password as it is and takes no address that is no web page', () => {
    const [line] = readLoginExport(
      'url,username,password\njavascript:alert(1), technik ,"  Passwort mit Rand  "',
    ).entries;
    expect(line.secret.password).toBe('  Passwort mit Rand  ');
    expect(line.meta).toEqual({ name: 'technik', username: 'technik' });
  });

  it('refuses a file that is something else', () => {
    for (const text of [
      '',
      'Datum;Betrag\n1.1.2026;12,50',
      'name,url,username\nportal,https://progeo.com,technik',
      'password\nnur-ein-Passwort',
    ]) {
      expect(() => readLoginExport(text)).toThrow(NotALoginExport);
    }
  });
});

describe('what is in the vault already', () => {
  const items = [
    item('Kundenportal', 'technik', ['https://portal.progeo.com/login']),
    item('Tresor im Büro', 'technik'),
    { ...item('nicht lesbar', 'x'), meta: null },
  ];

  it('is the same user name on the same site', () => {
    expect(
      alreadyIn(
        entry(1, 'portal', 'technik', 'https://portal.progeo.com/'),
        items,
      ),
    ).toBe(true);
    expect(
      alreadyIn(
        entry(2, 'portal', 'einkauf', 'https://portal.progeo.com/'),
        items,
      ),
    ).toBe(false);
    expect(
      alreadyIn(
        entry(3, 'portal', 'technik', 'https://other.progeo.com/'),
        items,
      ),
    ).toBe(false);
  });

  it('is told by the name where there is no site', () => {
    expect(alreadyIn(entry(4, 'Tresor im Büro', 'technik'), items)).toBe(true);
    expect(alreadyIn(entry(5, 'Tresor im Lager', 'technik'), items)).toBe(
      false,
    );
    expect(alreadyIn(entry(6, 'Kundenportal', 'technik'), items)).toBe(false);
  });
});

describe('importing', () => {
  const entries = [1, 2, 3, 4].map((key) =>
    entry(key, `Zugang ${key}`, 'technik'),
  );

  it('creates one item after the other and tells how far it is', async () => {
    const created: number[] = [];
    const progress: number[] = [];
    const outcome = await importEntries(
      entries,
      async (line) => void created.push(line.key),
      (done) => progress.push(done),
    );
    expect(created).toEqual([1, 2, 3, 4]);
    expect(progress).toEqual([1, 2, 3, 4]);
    expect(outcome).toEqual({
      imported: 4,
      failed: [],
      left: 0,
      stoppedBy: null,
    });
  });

  it('goes on after an item the server refuses for itself', async () => {
    const refusal = new VaultApiError(400, 'invalid_format', 'too large');
    const outcome = await importEntries(entries, async (line) => {
      if (line.key === 2) {
        throw refusal;
      }
    });
    expect(outcome).toMatchObject({ imported: 3, left: 0, stoppedBy: null });
    expect(outcome.failed).toEqual([{ entry: entries[1], error: refusal }]);
  });

  it('stops at a refusal the next item would meet as well', async () => {
    for (const code of [
      'vault_full',
      'vault_locked',
      'network',
      'role_required',
    ]) {
      const create = vi.fn(async (line: ImportEntry) => {
        if (line.key === 3) {
          throw new VaultApiError(403, code, code);
        }
      });
      const outcome = await importEntries(entries, create);
      expect(create).toHaveBeenCalledTimes(3);
      expect(outcome).toMatchObject({ imported: 2, failed: [], left: 2 });
      expect((outcome.stoppedBy as VaultApiError).code).toBe(code);
    }
  });

  it('stops when the client itself does not go on', async () => {
    const outcome = await importEntries(entries, async () => {
      throw new Error('kein Schlüssel');
    });
    expect(outcome).toMatchObject({ imported: 0, left: 4 });
  });
});
