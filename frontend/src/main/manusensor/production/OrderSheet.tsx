import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import {
  ArrowClockwise,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  FileEarmarkPdf,
  LockFill,
  UnlockFill,
} from 'react-bootstrap-icons';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import BoldTrans from '../../../components/ui/kit/BoldTrans';
import ConfirmDialog from '../../../components/ui/kit/ConfirmDialog';
import PanelCard from '../../../components/ui/kit/PanelCard';
import PillButton from '../../../components/ui/kit/PillButton';
import { formatDate } from '../../dateFormat';
import { bluetoothSupport } from '../bleModule';
import { MeasurePanel, ModulePanel } from '../ManuSensorParts';
import { normalizeModuleId } from '../moduleAccess';
import type { RawMeasurement } from '../moduleProtocol';
import { useModule } from '../useModule';
import { orderTitle } from './OrdersList';
import RollDialog from './RollDialog';
import SheetTable, { cellKey, firstOpenCell, nextCell, type Cell } from './SheetTable';
import { formatMeters2, isComplete } from './sheetRules';
import { useOrderSession, type SheetRow } from './useOrderSession';
import type { Reading, Roll, RollType, WerkMe } from './werkApi';

type Handle = { focus: () => void; cancel: () => void };

/** A bar of the header: what is used of a roll, or how far the order is. */
const Bar = ({
  label,
  value,
  share,
  hint,
  warn,
  onClick,
  testId,
}: {
  label: string;
  value: string;
  share: number;
  hint?: string | null;
  warn?: boolean;
  onClick?: () => void;
  testId: string;
}) => {
  const body = (
    <>
      <span className="mp-bar-head">
        <span>{label}</span>
        <strong>{value}</strong>
      </span>
      <span className="mp-bar">
        {/* The share as width: the one dynamic value. */}
        <span className="mp-bar-fill" style={{ width: `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%` }} />
      </span>
      {hint && <span className={warn ? 'mp-bar-hint mp-bar-hint--warn' : 'mp-bar-hint'}>{hint}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="mp-bar-box mp-bar-box--button" onClick={onClick} data-testid={testId}>
      {body}
    </button>
  ) : (
    <div className="mp-bar-box" data-testid={testId}>
      {body}
    </div>
  );
};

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

type OrderSheetProps = { orderId: string; me: WerkMe; onBack: () => void };

/**
 * One order's protocol, as the app's sheet screen: the rolls and the order's
 * progress on top, the sheet of 20 bands to type into, release of the sheet,
 * the measuring module whose values go into the marked cell ①–③.
 */
const OrderSheet = ({ orderId, me, onBack }: OrderSheetProps) => {
  const { t, i18n } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const session = useOrderSession(orderId, me);
  const { order, rows } = session;
  const locale = i18n.language;

  // ------------------------------------------------------------------ cells and focus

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
  const { phase, sheetIndex } = session;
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

  // ------------------------------------------------------------------ the measuring module

  const support = useMemo(() => bluetoothSupport(), []);
  const [moduleHint, setModuleHint] = useState<string | null>(null);
  const module = useModule({
    onMeasurement: (raw) => {
      const cell = activeRef.current;
      const row = cell && rowsRef.current.find((candidate) => candidate.id === cell.id);
      if (!cell || !row || cell.column === 'metrierung' || row.locked) {
        setModuleHint(t('mp_module_no_cell'));
        return;
      }
      const reading = readingOf(raw);
      if (!reading) {
        return;
      }
      setModuleHint(null);
      // Typing in the cell gives way to the measured value.
      handles.current.get(cellKey(cell))?.cancel();
      session.setReading(cell.id, cell.column, reading, 'modul', normalizeModuleId(raw.dev));
      advance(cell);
    },
    onTag: () => undefined,
  });

  // ------------------------------------------------------------------ rolls

  const [rollTypes, setRollTypes] = useState<RollType[] | null>(null);
  const askedRolls = useRef(false);
  const { needsRolls } = session;
  const anyOpen = session.captured + session.producedOnPaper < session.total;
  // The order starts with the choice of the rolls (as in the app) - once.
  useEffect(() => {
    if (phase === 'ready' && needsRolls && anyOpen && !askedRolls.current) {
      askedRolls.current = true;
      setRollTypes(['messband', 'vorlauf']);
    }
  }, [anyOpen, needsRolls, phase]);

  const rollsChosen = (chosen: Partial<Record<RollType, Roll>>) => {
    const types = rollTypes ?? [];
    setRollTypes(null);
    if (types.length > 1) {
      if (chosen.messband && chosen.vorlauf) {
        session.chooseRolls(chosen.messband, chosen.vorlauf);
      }
      return;
    }
    const type = types[0];
    const roll = type && chosen[type];
    if (!roll) {
      return;
    }
    // The first roll of a kind: chosen, not changed.
    if ((type === 'messband' ? session.tape : session.lead) == null) {
      const other = type === 'messband' ? session.lead : session.tape;
      if (other) {
        session.chooseRolls(type === 'messband' ? roll : other, type === 'vorlauf' ? roll : other);
        return;
      }
    }
    session.changeRoll(type, roll, activeRef.current?.id);
  };

  // ------------------------------------------------------------------ release

  const [confirmFlagged, setConfirmFlagged] = useState(false);
  const [confirmUnlock, setConfirmUnlock] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const release = async (confirmed: boolean) => {
    setReleasing(true);
    const outcome = await session.release(confirmed);
    setReleasing(false);
    if (outcome.kind === 'confirm') {
      setConfirmFlagged(true);
      return;
    }
    setConfirmFlagged(false);
    if (outcome.kind === 'done') {
      enqueueSnackbar(t('mp_released', { sheet: session.sheetNumber }), { variant: 'success' });
    } else if (outcome.kind === 'unsent') {
      enqueueSnackbar(t('mp_release_unsent'), { variant: 'warning' });
    } else if (outcome.kind === 'error') {
      enqueueSnackbar(t('mp_release_failed', { meldung: outcome.meldung }), { variant: 'error' });
    }
  };

  // ------------------------------------------------------------------ render

  if (session.phase === 'loading' && !order) {
    return <Spinner size="sm" />;
  }
  if (session.phase === 'error' || !order) {
    return (
      <div className="ms-notice ms-notice--error" data-testid="production-order-error">
        <span>{session.error}</span>
        <PillButton label={t('mp_back')} onClick={onBack} />
      </div>
    );
  }

  const doneRows = rows.filter((row) => isComplete(row.entry) || row.producedElsewhere).length;
  const first = rows[0]?.sensor.nr;
  const last = rows[rows.length - 1]?.sensor.nr;
  const { tape, lead } = session;
  const done = session.captured + session.producedOnPaper;
  const activeRow = active && rows.find((row) => row.id === active.id);
  const pdfs = (order.pdf_auftrag ?? []).filter((pdf) => pdf.url);

  return (
    <div className="mp-order" data-testid="production-order">
      <header className="mp-head">
        <PillButton icon={<ArrowLeft aria-hidden />} label={t('mp_back')} onClick={onBack} testId="production-back" />
        <h2>{t('mp_order_title', { title: orderTitle(order) })}</h2>
        <span className="mp-me" data-testid="production-me">
          {me.name || me.benutzer}
          {me.kuerzel && ` (${me.kuerzel})`}
        </span>
        {pdfs.map((pdf) => (
          <a key={pdf.url} className="mp-pdf" href={pdf.url ?? undefined} target="_blank" rel="noreferrer">
            <FileEarmarkPdf aria-hidden /> {pdf.name || t('mp_pdf')}
          </a>
        ))}
        <PillButton
          icon={<ArrowClockwise aria-hidden />}
          label={t('mp_reload')}
          onClick={session.reload}
          testId="production-reload"
        />
      </header>

      <div className="mp-bars">
        <Bar
          label={tape ? t('mp_bar_tape', { nummer: tape.nummer }) : t('mp_roll_tape')}
          value={tape ? `${formatMeters2(tape.rest_m ?? tape.nennlaenge_m, locale)} / ${formatMeters2(tape.nennlaenge_m, locale)} m` : '–'}
          share={tape ? (tape.rest_m ?? tape.nennlaenge_m) / tape.nennlaenge_m : 0}
          hint={
            !tape
              ? t('mp_roll_missing')
              : session.tapeLeft === 0
                ? t('mp_tape_empty')
                : session.lastTapeNr
                  ? t('mp_tape_reaches', { nr: session.lastTapeNr })
                  : null
          }
          warn={!tape || session.tapeLeft === 0}
          onClick={() => setRollTypes(session.tape && session.lead ? ['messband'] : ['messband', 'vorlauf'])}
          testId="production-bar-tape"
        />
        <Bar
          label={lead ? t('mp_bar_lead', { nummer: lead.nummer }) : t('mp_roll_lead')}
          value={
            lead && session.leadRest != null
              ? `${formatMeters2(session.leadRest, locale)} / ${formatMeters2(lead.nennlaenge_m, locale)} m`
              : '–'
          }
          share={lead && session.leadRest != null ? session.leadRest / lead.nennlaenge_m : 0}
          hint={!lead ? t('mp_roll_missing') : session.leadLeft != null ? t('mp_lead_reaches', { count: session.leadLeft }) : null}
          warn={!lead || session.leadLeft === 0}
          onClick={() => setRollTypes(session.tape && session.lead ? ['vorlauf'] : ['messband', 'vorlauf'])}
          testId="production-bar-lead"
        />
        <Bar
          label={t('mp_bar_order', { released: session.released.size, sheets: session.sheetCount })}
          value={t('mp_sensors_done', { done, total: session.total })}
          share={session.total ? done / session.total : 0}
          hint={session.producedOnPaper ? t('mp_paper_count', { count: session.producedOnPaper }) : null}
          testId="production-bar-order"
        />
      </div>

      {(order.hinweis || order.bemerkung) && (
        <div className="ms-notice ms-notice--info" data-testid="production-note">
          <span>{[order.hinweis, order.bemerkung].filter(Boolean).join(' · ')}</span>
        </div>
      )}
      {session.otherDevice && (
        <div className="ms-notice ms-notice--warning" data-testid="production-other-device">
          <span>
            <BoldTrans
              i18nKey="mp_other_device"
              values={{
                benutzer: session.otherDevice.benutzer ?? '–',
                geraet: session.otherDevice.id,
                zeit: formatDate(session.otherDevice.zuletzt, 'dateTime'),
              }}
            />
          </span>
          <button type="button" className="ms-notice-close" onClick={session.dismissOtherDevice} aria-label={t('ms_close')}>
            ×
          </button>
        </div>
      )}
      {session.needsRolls && anyOpen && (
        <div className="ms-notice ms-notice--warning" data-testid="production-needs-rolls">
          <span>{t('mp_needs_rolls')}</span>
          <PillButton label={t('mp_roll_choose')} onClick={() => setRollTypes(['messband', 'vorlauf'])} />
        </div>
      )}
      {session.sendError && (
        <div className="ms-notice ms-notice--warning" data-testid="production-send-later">
          <span>{t('mp_send_later', { count: session.unsent, meldung: session.sendError })}</span>
        </div>
      )}
      {session.rejectedCount > 0 && (
        <div className="ms-notice ms-notice--error" data-testid="production-rejected">
          <span>{t('mp_rejected', { count: session.rejectedCount })}</span>
          <PillButton label={t('mp_retry')} onClick={session.retryRejected} testId="production-retry" />
        </div>
      )}

      <div className="mp-layout">
        <PanelCard foldable={false} testId="production-sheet-panel" className="mp-sheet-panel">
          <div className="mp-sheet-nav">
            <PillButton
              icon={<ChevronLeft aria-hidden />}
              label=""
              title={t('mp_sheet_prev')}
              disabled={session.sheetIndex === 0}
              onClick={() => session.goToSheet(session.sheetIndex - 1)}
              testId="production-sheet-prev"
            />
            <span className="mp-sheet-title" data-testid="production-sheet-title">
              <strong>{t('mp_sheet_of', { sheet: session.sheetNumber, sheets: session.sheetCount })}</strong>
              {first && ` · ${first} – ${last}`}
              {` · ${t('mp_sheet_done', { done: doneRows, total: rows.length })}`}
            </span>
            <PillButton
              icon={<ChevronRight aria-hidden />}
              label=""
              title={t('mp_sheet_next')}
              disabled={session.sheetIndex >= session.sheetCount - 1}
              onClick={() => session.goToSheet(session.sheetIndex + 1)}
              testId="production-sheet-next"
            />
            <span className="mp-sheet-spacer" />
            {rows.some((row) => row.locked) && (
              <PillButton
                icon={<UnlockFill aria-hidden />}
                label={t('mp_unlock')}
                onClick={() => setConfirmUnlock(true)}
                testId="production-unlock"
              />
            )}
            {session.sheetReleased ? (
              <span className="mp-released" data-testid="production-sheet-released">
                <LockFill aria-hidden /> {t('mp_sheet_released')}
              </span>
            ) : (
              <PillButton
                variant="accent"
                label={releasing ? <Spinner size="sm" /> : t('mp_release')}
                disabled={!session.sheetComplete || releasing}
                title={session.sheetComplete ? undefined : t('mp_release_incomplete')}
                onClick={() => void release(false)}
                testId="production-release"
              />
            )}
          </div>
          <SheetTable
            session={session}
            me={me}
            active={active}
            setActive={setActive}
            register={register}
            advance={advance}
          />
          {session.meteringStartMissing && (
            <p className="mp-hint mp-hint--warn" data-testid="production-metering-start-missing">
              {t('mp_metering_start_missing', { roll: session.lead?.nummer })}
            </p>
          )}
          <p className="mp-hint">{t('mp_input_hint')}</p>
        </PanelCard>

        <div className="mp-side">
          <ModulePanel
            state={module.state}
            support={support}
            onConnect={(everyDevice) => void module.choose(everyDevice, null)}
            onDisconnect={module.disconnect}
          />
          <MeasurePanel
            state={module.state}
            blocked={!activeRow || activeRow.locked || active?.column === 'metrierung'}
            onMeasure={() => void module.measure()}
            onDismiss={module.clearNotice}
          />
          <p className="mp-hint" data-testid="production-module-target">
            {moduleHint ??
              (activeRow && active && active.column !== 'metrierung'
                ? t('mp_module_target', {
                    nr: activeRow.sensor.nr ?? activeRow.sensor.sensor,
                    column: t(`mp_col_${active.column}`),
                  })
                : t('mp_module_no_cell'))}
          </p>
        </div>
      </div>

      {rollTypes && (
        <RollDialog
          types={rollTypes}
          current={{ messband: session.tape, vorlauf: session.lead }}
          onCancel={() => setRollTypes(null)}
          onChosen={rollsChosen}
        />
      )}
      <ConfirmDialog
        show={confirmFlagged}
        title={t('mp_release_flagged_title', { sheet: session.sheetNumber })}
        message={
          <>
            <p>{t('mp_release_flagged_text')}</p>
            <ul className="mp-flagged-list">
              {session.flagged.map((row) => (
                <li key={row.id}>
                  <strong>{row.sensor.nr ?? row.sensor.sensor}</strong>
                </li>
              ))}
            </ul>
          </>
        }
        confirmLabel={t('mp_release')}
        cancelLabel={t('mp_cancel')}
        confirming={releasing}
        onConfirm={() => void release(true)}
        onCancel={() => setConfirmFlagged(false)}
        testId="production-release-confirm"
      />
      <ConfirmDialog
        show={confirmUnlock}
        title={t('mp_unlock_title', { sheet: session.sheetNumber })}
        message={t('mp_unlock_text')}
        confirmLabel={t('mp_unlock')}
        cancelLabel={t('mp_cancel')}
        danger
        onConfirm={() => {
          session.unlockSheet(session.sheetNumber);
          setConfirmUnlock(false);
        }}
        onCancel={() => setConfirmUnlock(false)}
        testId="production-unlock-confirm"
      />
    </div>
  );
};

export default OrderSheet;
