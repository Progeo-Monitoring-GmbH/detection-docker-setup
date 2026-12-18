import { type ChangeEvent, useMemo, useState } from 'react';
import {
  alreadyIn,
  IMPORT_MAX_BYTES,
  type ImportEntry,
  importEntries,
  type ImportFile,
  type ImportOutcome,
  readLoginExport,
} from './browserImport';
import type { Item, VaultEntry } from './vaultClient';
import type { VaultSession } from './vaultSession';

/** A login of the file in the list - and whether the vault has it already. */
export type ImportRow = ImportEntry & { exists: boolean };

export type ImportStep =
  | { at: 'choose'; problem: 'unreadable' | 'too_large' | 'empty' | null }
  | { at: 'review'; file: ImportFile; fileName: string }
  | { at: 'running'; done: number; total: number }
  | { at: 'done'; outcome: ImportOutcome };

/** The file read, the logins picked from it and their import into the vault (VaultImportModal). */
export const useVaultImport = ({
  session,
  vault,
  items,
  limit,
  onImported,
}: {
  session: VaultSession;
  vault: VaultEntry;
  items: readonly Item[];
  limit: number;
  onImported: () => void;
}) => {
  const [step, setStep] = useState<ImportStep>({ at: 'choose', problem: null });
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());

  const rows = useMemo<ImportRow[]>(
    () =>
      step.at === 'review'
        ? step.file.entries.map((entry) => ({
            ...entry,
            exists: alreadyIn(entry, items),
          }))
        : [],
    [step, items],
  );

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    if (file.size > IMPORT_MAX_BYTES) {
      setStep({ at: 'choose', problem: 'too_large' });
      return;
    }
    try {
      const read = readLoginExport(await file.text());
      if (!read.entries.length) {
        setStep({ at: 'choose', problem: 'empty' });
        return;
      }
      setSelected(
        new Set(
          read.entries
            .filter((entry) => !alreadyIn(entry, items))
            .map((entry) => entry.key),
        ),
      );
      setStep({ at: 'review', file: read, fileName: file.name });
    } catch {
      setStep({ at: 'choose', problem: 'unreadable' });
    }
  };

  const chosen = rows.filter((row) => selected.has(row.key));
  const room = Math.max(0, limit - items.length);

  const run = async () => {
    const entries = chosen;
    setStep({ at: 'running', done: 0, total: entries.length });
    const outcome = await importEntries(
      entries,
      (entry) =>
        session.run((client) =>
          client.createItem(vault.id, entry.meta, entry.secret),
        ),
      (done) => setStep({ at: 'running', done, total: entries.length }),
    );
    // The passwords read from the file are let go of here.
    setSelected(new Set());
    setStep({ at: 'done', outcome });
    if (outcome.imported) {
      onImported();
    }
  };

  return { step, setStep, selected, setSelected, rows, chosen, room, choose, run };
};
