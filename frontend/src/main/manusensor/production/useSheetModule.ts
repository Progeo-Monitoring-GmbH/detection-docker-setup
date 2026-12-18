import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { bluetoothSupport } from '../bleModule';
import { normalizeModuleId } from '../moduleAccess';
import type { RawMeasurement } from '../moduleProtocol';
import { useModule } from '../useModule';
import type { OrderSession } from './useOrderSession';
import type { SheetFocus } from './useSheetFocus';
import type { Reading } from './werkApi';

/** The module's value as the protocol takes it: a short counts as its value (or 0 Ω). */
const readingOf = (raw: RawMeasurement): Reading | null => {
  if (raw.status === 'offen') {
    return { ohm: null, status: 'offen' };
  }
  if (raw.status === 'kurzschluss') {
    return { ohm: Math.round(raw.r ?? 0), status: 'ok' };
  }
  return raw.r == null ? null : { ohm: Math.round(raw.r), status: 'ok' };
};

/** The measuring module of the sheet: its values go into the marked cell, then on to the next one. */
export const useSheetModule = (session: OrderSession, focus: SheetFocus) => {
  const { t } = useTranslation();
  const support = useMemo(() => bluetoothSupport(), []);
  const [moduleHint, setModuleHint] = useState<string | null>(null);
  const module = useModule({
    onMeasurement: (raw) => {
      const cell = focus.activeRef.current;
      const row = cell && focus.rowsRef.current.find((candidate) => candidate.id === cell.id);
      if (!cell || !row || cell.column === 'metrierung' || row.locked) {
        setModuleHint(t('mp_module_no_cell'));
        return;
      }
      const reading = readingOf(raw);
      if (!reading) {
        return;
      }
      setModuleHint(null);
      focus.cancelTyping(cell);
      session.setReading(cell.id, cell.column, reading, 'modul', normalizeModuleId(raw.dev));
      focus.advance(cell);
    },
    onTag: () => undefined,
  });
  return { module, support, moduleHint };
};

export type SheetModule = ReturnType<typeof useSheetModule>;
