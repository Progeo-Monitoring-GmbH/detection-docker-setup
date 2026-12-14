import { useState } from 'react';
import { type BandEdit, type BandProposal, initialEdit } from './dmTransferBands';

/** How many edits can be undone. */
const HISTORY = 100;

type History = { past: BandEdit[]; present: BandEdit };

const EMPTY: BandEdit = { lines: [], edited: [], next: 1 };

/**
 * The edits of dm-Transfer's bands (dmTransferBands.ts) with their undo
 * history: `apply` is one step; a drag is one step too - `begin` when it
 * starts, `update` while it moves.
 */
export const useBandEdit = () => {
  const [history, setHistory] = useState<History>({ past: [], present: EMPTY });

  const apply = (change: (edit: BandEdit) => BandEdit) =>
    setHistory(({ past, present }) => {
      const next = change(present);
      return next === present ? { past, present } : { past: [...past, present].slice(-HISTORY), present: next };
    });

  const begin = () =>
    setHistory(({ past, present }) => ({
      past: [...past, present].slice(-HISTORY),
      present,
    }));

  const update = (change: (edit: BandEdit) => BandEdit) =>
    setHistory(({ past, present }) => ({ past, present: change(present) }));

  const undo = () =>
    setHistory(({ past, present }) =>
      past.length ? { past: past.slice(0, -1), present: past[past.length - 1] } : { past, present },
    );

  /** Fresh proposals: their bands, nothing edited. */
  const reset = (proposals: BandProposal[]) => setHistory({ past: [], present: initialEdit(proposals) });

  /** All edits undone (one step itself). */
  const discard = (proposals: BandProposal[]) => apply(() => initialEdit(proposals));

  return {
    edit: history.present,
    canUndo: history.past.length > 0,
    apply,
    begin,
    update,
    undo,
    reset,
    discard,
  };
};

export type BandEditor = ReturnType<typeof useBandEdit>;
