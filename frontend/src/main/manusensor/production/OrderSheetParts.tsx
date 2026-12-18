import type { TFunction } from 'i18next';
import { Spinner } from 'react-bootstrap';
import { ChevronLeft, ChevronRight, LockFill, UnlockFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../../../components/ui/kit/ConfirmDialog';
import PillButton from '../../../components/ui/kit/PillButton';
import { MeasurePanel, ModulePanel } from '../ManuSensorParts';
import { isComplete } from './sheetRules';
import type { Cell } from './SheetTable';
import type { OrderSession, SheetRow } from './useOrderSession';
import type { SheetRelease } from './useSheetRelease';
import type { SheetModule } from './useSheetModule';

/** The sheet's and the module's pieces of OrderSheet. */

/** The sheet's bands "1 – 20" and how many of them are done. */
const SheetTitle = ({ session }: { session: OrderSession }) => {
  const { t } = useTranslation();
  const { rows } = session;
  const doneRows = rows.filter((row) => isComplete(row.entry) || row.producedElsewhere).length;
  const first = rows[0]?.sensor.nr;
  const last = rows[rows.length - 1]?.sensor.nr;
  return (
    <span className="mp-sheet-title" data-testid="production-sheet-title">
      <strong>{t('mp_sheet_of', { sheet: session.sheetNumber, sheets: session.sheetCount })}</strong>
      {first && ` · ${first} – ${last}`}
      {` · ${t('mp_sheet_done', { done: doneRows, total: rows.length })}`}
    </span>
  );
};

/** Previous/next sheet, unlock, release (or released). */
export const SheetNav = ({ session, release }: { session: OrderSession; release: SheetRelease }) => {
  const { t } = useTranslation();
  const { releasing } = release;
  return (
    <div className="mp-sheet-nav">
      <PillButton
        icon={<ChevronLeft aria-hidden />}
        label=""
        title={t('mp_sheet_prev')}
        disabled={session.sheetIndex === 0}
        onClick={() => session.goToSheet(session.sheetIndex - 1)}
        testId="production-sheet-prev"
      />
      <SheetTitle session={session} />
      <PillButton
        icon={<ChevronRight aria-hidden />}
        label=""
        title={t('mp_sheet_next')}
        disabled={session.sheetIndex >= session.sheetCount - 1}
        onClick={() => session.goToSheet(session.sheetIndex + 1)}
        testId="production-sheet-next"
      />
      <span className="mp-sheet-spacer" />
      {session.rows.some((row) => row.locked) && (
        <PillButton
          icon={<UnlockFill aria-hidden />}
          label={t('mp_unlock')}
          onClick={() => release.setConfirmUnlock(true)}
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
          onClick={() => void release.release(false)}
          testId="production-release"
        />
      )}
    </div>
  );
};

/** Where the module's next value goes - the marked cell's band and column. */
const moduleTarget = (
  t: TFunction,
  active: Cell | null,
  activeRow: SheetRow | null | undefined,
) =>
  activeRow && active && active.column !== 'metrierung'
    ? t('mp_module_target', {
        nr: activeRow.sensor.nr ?? activeRow.sensor.sensor,
        column: t(`mp_col_${active.column}`),
      })
    : t('mp_module_no_cell');

/** The measuring module beside the sheet: connect, measure, where the value goes. */
export const ModuleSide = ({
  sheetModule,
  rows,
  active,
}: {
  sheetModule: SheetModule;
  rows: SheetRow[];
  active: Cell | null;
}) => {
  const { t } = useTranslation();
  const { module, support, moduleHint } = sheetModule;
  const activeRow = active && rows.find((row) => row.id === active.id);
  return (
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
        {moduleHint ?? moduleTarget(t, active, activeRow)}
      </p>
    </div>
  );
};

/** Release despite flagged values? Unlock the sheet? */
export const ReleaseDialogs = ({ session, release }: { session: OrderSession; release: SheetRelease }) => {
  const { t } = useTranslation();
  return (
    <>
      <ConfirmDialog
        show={release.confirmFlagged}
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
        confirming={release.releasing}
        onConfirm={() => void release.release(true)}
        onCancel={() => release.setConfirmFlagged(false)}
        testId="production-release-confirm"
      />
      <ConfirmDialog
        show={release.confirmUnlock}
        title={t('mp_unlock_title', { sheet: session.sheetNumber })}
        message={t('mp_unlock_text')}
        confirmLabel={t('mp_unlock')}
        cancelLabel={t('mp_cancel')}
        danger
        onConfirm={release.unlock}
        onCancel={() => release.setConfirmUnlock(false)}
        testId="production-unlock-confirm"
      />
    </>
  );
};
