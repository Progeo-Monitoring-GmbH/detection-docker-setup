import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cellKey, firstOpenCell, nextCell, type Cell } from './SheetTable';
import type { SheetRow } from './useOrderSession';

/** A cell's input, as SheetTable registers it. */
type Handle = { focus: () => void; cancel: () => void };

/** The marked cell of the sheet and its focus - the first open one when a sheet is shown, the next after an entry. */
export const useSheetFocus = (rows: SheetRow[], phase: string, sheetIndex: number) => {
  const [active, setActive] = useState<Cell | null>(null);
  const handles = useRef(new Map<string, Handle>());
  const rowsRef = useRef<SheetRow[]>(rows);
  const activeRef = useRef(active);
  useLayoutEffect(() => {
    rowsRef.current = rows;
    activeRef.current = active;
  });
  const register = useCallback((cell: Cell, handle: Handle | null) => {
    if (handle) {
      handles.current.set(cellKey(cell), handle);
    } else {
      handles.current.delete(cellKey(cell));
    }
  }, []);
  const focusCell = useCallback((cell: Cell) => {
    setActive(cell);
    handles.current.get(cellKey(cell))?.focus();
  }, []);
  const advance = useCallback(
    (cell: Cell) => {
      const next = nextCell(rowsRef.current, cell);
      if (next) {
        focusCell(next);
      }
    },
    [focusCell],
  );
  // A sheet shown: its first open cell is marked (and focused).
  useEffect(() => {
    if (phase !== 'ready') {
      return undefined;
    }
    const cell = firstOpenCell(rowsRef.current);
    setActive(cell);
    if (!cell) {
      return undefined;
    }
    const frame = requestAnimationFrame(() => handles.current.get(cellKey(cell))?.focus());
    return () => cancelAnimationFrame(frame);
  }, [phase, sheetIndex]);

  /** Typing in the cell gives way to a measured value. */
  const cancelTyping = useCallback((cell: Cell) => handles.current.get(cellKey(cell))?.cancel(), []);

  return { active, setActive, activeRef, rowsRef, register, advance, cancelTyping };
};

export type SheetFocus = ReturnType<typeof useSheetFocus>;
