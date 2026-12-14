import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { ArrowRepeat, CloudArrowUp, ExclamationTriangleFill, FileEarmarkText } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import SearchableDataTable, { type SearchableColumn } from '../../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../../dateFormat';
import {
  formatMeters2,
  formatOhmPlain,
  initialsOf,
  isComplete,
  isOpenText,
  parseMeters,
  parseOhm,
} from './sheetRules';
import type { OrderSession, SheetRow } from './useOrderSession';
import { MEASURES, type Measure, type Reading, type WerkMe } from './werkApi';

/** A cell the worker types into: ①, ② or ③ or the Metrierung. */
export type Column = Measure | 'metrierung';
export type Cell = { id: string; column: Column };

const cellKey = (cell: Cell) => `${cell.id}:${cell.column}`;

type Handle = { focus: () => void; cancel: () => void };

type SheetContext = {
  session: OrderSession;
  me: WerkMe;
  active: Cell | null;
  setActive: (cell: Cell) => void;
  register: (cell: Cell, handle: Handle | null) => void;
  /** After a value: ① → ② → ③ → (Metrierung if it must be typed) → the next open row. */
  advance: (cell: Cell) => void;
};

const Context = createContext<SheetContext | null>(null);
const useSheet = () => useContext(Context) as SheetContext;

/** The cell after `cell` - as the app's OrderSession.advance. */
export const nextCell = (rows: SheetRow[], cell: Cell): Cell | null => {
  const index = rows.findIndex((row) => row.id === cell.id);
  const row = rows[index];
  if (!row) {
    return null;
  }
  if (cell.column === 'r_platine') {
    return { id: row.id, column: 'r_aufgespult' };
  }
  if (cell.column === 'r_aufgespult') {
    return { id: row.id, column: 'r_kurzschluss' };
  }
  if (cell.column === 'r_kurzschluss' && row.meteringM == null) {
    return { id: row.id, column: 'metrierung' };
  }
  const next = rows.slice(index + 1).find((candidate) => !candidate.locked);
  return next ? firstCellOf(next) : null;
};

/** The first measurement a row still needs (① if it has all). */
const firstCellOf = (row: SheetRow): Cell => ({
  id: row.id,
  column: MEASURES.find((measure) => !row.entry?.[measure]) ?? 'r_platine',
});

/** The first open cell of the sheet: the first row not complete and not locked. */
export const firstOpenCell = (rows: SheetRow[]): Cell | null => {
  const row = rows.find((candidate) => !candidate.locked && !isComplete(candidate.entry));
  return row ? firstCellOf(row) : null;
};

/**
 * A text field of the sheet: shows the value, takes a typed one - Enter
 * stores it and goes on, Escape takes the typing back. A value it can't read
 * stays red until it is corrected.
 */
const useTypedCell = (cell: Cell, shown: string, commit: (text: string) => boolean) => {
  const { register, setActive, advance } = useSheet();
  const input = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const startRef = useRef('');
  const [invalid, setInvalid] = useState(false);
  const change = (value: string | null) => {
    draftRef.current = value;
    setDraft(value);
  };
  const cancel = () => {
    change(null);
    setInvalid(false);
  };
  const cancelRef = useRef(cancel);
  useLayoutEffect(() => {
    cancelRef.current = cancel;
  });
  const { id, column } = cell;
  useEffect(() => {
    const at = { id, column };
    register(at, { focus: () => input.current?.focus(), cancel: () => cancelRef.current() });
    return () => register(at, null);
  }, [column, id, register]);

  /** Stores the typing (unchanged: nothing) - false if it can't be read. */
  const store = () => {
    const text = draftRef.current;
    if (text == null) {
      return true;
    }
    if (text.trim() !== startRef.current.trim() && !commit(text)) {
      setInvalid(true);
      return false;
    }
    cancel();
    return true;
  };

  return {
    ref: input,
    value: draft ?? shown,
    invalid,
    onFocus: () => {
      startRef.current = shown;
      change(shown);
      setActive({ id, column });
    },
    onChange: (value: string) => {
      setInvalid(false);
      change(value);
    },
    onBlur: () => {
      store();
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (store()) {
          advance({ id, column });
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      }
    },
  };
};

const ReadingCell = ({ row, measure }: { row: SheetRow; measure: Measure }) => {
  const { t } = useTranslation();
  const { session, active } = useSheet();
  const reading = row.entry?.[measure] ?? null;
  const shown = !reading ? '' : reading.status === 'offen' ? t('mp_open') : formatOhmPlain(reading.ohm ?? 0);
  const typed = useTypedCell({ id: row.id, column: measure }, shown, (text) => {
    let next: Reading | null;
    if (!text.trim()) {
      next = null;
    } else if (isOpenText(text)) {
      next = { ohm: null, status: 'offen' };
    } else {
      const ohm = parseOhm(text);
      if (ohm == null) {
        return false;
      }
      next = { ohm, status: 'ok' };
    }
    session.setReading(row.id, measure, next);
    return true;
  });
  const isActive = active?.id === row.id && active.column === measure;
  return (
    <input
      ref={typed.ref}
      className={`mp-cell mp-flag-${row.flags[measure]}${typed.invalid ? ' is-invalid' : ''}${isActive ? ' mp-cell--active' : ''}`}
      value={typed.value}
      readOnly={row.locked}
      inputMode="decimal"
      autoComplete="off"
      aria-label={`${row.sensor.nr ?? row.sensor.sensor} ${t(`mp_col_${measure}`)}`}
      onFocus={typed.onFocus}
      onChange={(event) => typed.onChange(event.target.value)}
      onBlur={typed.onBlur}
      onKeyDown={typed.onKeyDown}
      data-testid="production-cell"
      data-test-key={`${row.sensor.sensor}:${measure}`}
    />
  );
};

const MeteringCell = ({ row }: { row: SheetRow }) => {
  const { t, i18n } = useTranslation();
  const { session, active } = useSheet();
  const shown = formatMeters2(row.meteringM, i18n.language);
  const typed = useTypedCell({ id: row.id, column: 'metrierung' }, shown, (text) => {
    if (!text.trim()) {
      session.setMetering(row.id, null);
      return true;
    }
    const meters = parseMeters(text);
    if (meters == null) {
      return false;
    }
    session.setMetering(row.id, meters);
    return true;
  });
  const isActive = active?.id === row.id && active.column === 'metrierung';
  return (
    <input
      ref={typed.ref}
      className={`mp-cell mp-metering${row.meteringAuto ? ' mp-metering--auto' : ''}${typed.invalid ? ' is-invalid' : ''}${isActive ? ' mp-cell--active' : ''}`}
      value={typed.value}
      readOnly={row.locked}
      inputMode="decimal"
      autoComplete="off"
      title={row.meteringAuto ? t('mp_metering_auto') : t('mp_metering_manual')}
      aria-label={`${row.sensor.nr ?? row.sensor.sensor} ${t('mp_col_metering')}`}
      onFocus={typed.onFocus}
      onChange={(event) => typed.onChange(event.target.value)}
      onBlur={typed.onBlur}
      onKeyDown={typed.onKeyDown}
      data-testid="production-cell"
      data-test-key={`${row.sensor.sensor}:metrierung`}
    />
  );
};

const NrCell = ({ row }: { row: SheetRow }) => {
  const { t } = useTranslation();
  return (
    <span className="mp-nr">
      <strong>{row.sensor.nr ?? row.sensor.sensor}</strong>
      {row.rollChanges.map((change) => (
        <span
          key={`${change.typ}-${change.to}`}
          className="mp-roll-change"
          title={t(change.typ === 'messband' ? 'mp_roll_changed_tape' : 'mp_roll_changed_lead', {
            from: change.from ?? '–',
            to: change.to,
          })}
          data-testid="production-roll-change"
        >
          <ArrowRepeat aria-hidden />
        </span>
      ))}
      {row.producedElsewhere && (
        <span className="mp-paper" title={t('mp_paper_hint')}>
          <FileEarmarkText aria-hidden /> {t('mp_paper')}
        </span>
      )}
      {row.rejected ? (
        <span className="mp-rejected" title={row.rejected} data-testid="production-row-rejected">
          <ExclamationTriangleFill aria-label={row.rejected} />
        </span>
      ) : (
        row.unsent && (
          <span className="mp-unsent" title={t('mp_unsent_row')}>
            <CloudArrowUp aria-label={t('mp_unsent_row')} />
          </span>
        )
      )}
    </span>
  );
};

const Initials = ({ row }: { row: SheetRow }) => {
  const { me } = useSheet();
  const by = row.entry?.erfasst_von;
  if (!by) {
    return null;
  }
  return <>{by === me.benutzer ? me.kuerzel || initialsOf(by) : initialsOf(by)}</>;
};

const Meters = ({ value }: { value: number | null | undefined }) => {
  const { i18n } = useTranslation();
  return <>{formatMeters2(value, i18n.language)}</>;
};

const COLUMNS: SearchableColumn<SheetRow>[] = [
  { id: 'nr', name: 'mp_col_nr', cell: (row) => <NrCell row={row} />, minWidth: '9rem', grow: 1.4 },
  { id: 'laenge', name: 'mp_col_length', cell: (row) => <Meters value={row.sensor.laenge_m} />, right: true, width: '5.5rem' },
  { id: 'vorlauf', name: 'mp_col_lead', cell: (row) => <Meters value={row.sensor.vorlauf_gesamt_m} />, right: true, width: '5.5rem' },
  ...MEASURES.map(
    (measure): SearchableColumn<SheetRow> => ({
      id: measure,
      name: `mp_col_${measure}`,
      cell: (row) => <ReadingCell row={row} measure={measure} />,
      minWidth: '7.5rem',
    }),
  ),
  { id: 'metrierung', name: 'mp_col_metering', cell: (row) => <MeteringCell row={row} />, minWidth: '7.5rem' },
  {
    id: 'datum',
    name: 'mp_col_date',
    cell: (row) => (row.entry ? formatDate(row.entry.erfasst_am, 'dayMonth') : ''),
    width: '5rem',
  },
  { id: 'kuerzel', name: 'mp_col_initials', cell: (row) => <Initials row={row} />, width: '4.5rem' },
];

type SheetTableProps = {
  session: OrderSession;
  me: WerkMe;
  active: Cell | null;
  setActive: (cell: Cell) => void;
  register: (cell: Cell, handle: Handle | null) => void;
  advance: (cell: Cell) => void;
};

/**
 * The sheet as on the paper form: one row per band, ①②③ and the Metrierung
 * typed in place (italic: counted on from the row above). Not sortable: the
 * rows are the order the bands are made in.
 */
const SheetTable = ({ session, me, active, setActive, register, advance }: SheetTableProps) => {
  const { t } = useTranslation();
  const columns = useColumns(t);
  return (
    <Context.Provider value={{ session, me, active, setActive, register, advance }}>
      <SearchableDataTable
        columns={columns}
        data={session.rows}
        keyField="id"
        hideSearch
        dense
        testId="production-sheet"
        conditionalRowStyles={ROW_STYLES}
      />
    </Context.Provider>
  );
};

const ROW_STYLES = [
  { when: (row: SheetRow) => row.locked, classNames: ['mp-row-locked'] },
  { when: (row: SheetRow) => row.producedElsewhere, classNames: ['mp-row-paper'] },
];

/** The columns with their headers in the user's language (stable: the cells keep their focus). */
const useColumns = (t: (key: string) => string) =>
  useMemo(() => COLUMNS.map((column) => ({ ...column, name: t(column.name as string) })), [t]);

export { cellKey };
export default SheetTable;
