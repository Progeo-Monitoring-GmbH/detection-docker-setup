import { type ReactNode, useMemo } from 'react';
import { Alert, Button, Form, Spinner } from 'react-bootstrap';
import {
  ArrowClockwise,
  ArrowCounterclockwise,
  Trash,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable, {
  progeoTableStyles,
} from '../../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../../components/ui/kit/SegmentedControl';
import { formatDate } from '../dateFormat';
import { fineTuneColumns } from './thresholdFineTuneColumns';
import {
  type ApplyResult,
  bufferOf,
  type FileInfo,
  type Filter,
  type FineTuneEntry,
  type Findings,
  filterOptions,
} from './thresholdFineTuneModel';
import type {
  FineTuneChoices,
  FineTuneMutations,
  FineTuneRows,
  FineTuneStatus,
} from './useThresholdFineTune';

/** Title, the scan's parameters (or the intro) and the controls on the right. */
export const FineTuneHead = ({
  findings,
  children,
}: {
  findings: Findings | null;
  children: ReactNode;
}) => {
  const { t } = useTranslation();
  const params = findings?.params;
  return (
    <div className="staff-insights-head">
      <div>
        <h1 className="staff-insights-title">{t('ftt_title')}</h1>
        <div className="staff-insights-subtitle">
          {params
            ? t('ftt_subtitle', {
                at: formatDate(findings.created_at, 'dateTime'),
                days: params.days,
                buffer: params.buffer_percent,
                minimum: params.minimum,
                raise: params.max_raise_percent,
              })
            : t('ftt_intro')}
        </div>
      </div>
      <div className="d-flex flex-wrap align-items-center gap-2">
        {children}
      </div>
    </div>
  );
};

/** The findings file to show (hidden while there is none). */
export const FileSelect = ({
  files,
  file,
  onChange,
}: {
  files: FileInfo[] | null;
  file: string;
  onChange: (file: string) => void;
}) => {
  const { t } = useTranslation();
  if (!files || files.length === 0) {
    return null;
  }
  return (
    <Form.Select
      size="sm"
      value={file}
      onChange={(event) => onChange(event.target.value)}
      className="ftt-file-select"
      aria-label={t('ftt_file')}
      data-testid="ftt-file"
    >
      {files.map((item) => (
        <option key={item.file} value={item.file}>
          {formatDate(item.created_at, 'dateTime')} ·{' '}
          {t('ftt_file_locations', { count: item.locations })}
          {item.applied
            ? ` · ${t('ftt_file_applied', { count: item.applied })}`
            : ''}
        </option>
      ))}
    </Form.Select>
  );
};

export const ReloadButton = ({
  loading,
  onClick,
}: {
  loading: boolean;
  onClick: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <PillButton
      label={t('ftt_reload')}
      icon={
        loading ? <Spinner animation="border" size="sm" /> : <ArrowClockwise />
      }
      onClick={onClick}
      disabled={loading}
      variant="ghost"
      testId="ftt-reload"
    />
  );
};

const ResultAlert = ({
  result,
  onClose,
}: {
  result: ApplyResult;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <Alert
      variant={result.skipped.length ? 'warning' : 'success'}
      className="mb-0 small"
      dismissible
      onClose={onClose}
      data-testid="ftt-result"
    >
      <div>{t('ftt_result_applied', { count: result.applied.length })}</div>
      {result.skipped.length > 0 && (
        <ul className="mb-0 mt-1">
          {result.skipped.map((item) => (
            <li key={item.key}>
              <span className="fw-bold">{item.name ?? item.key}</span>:{' '}
              {item.reason}
            </li>
          ))}
        </ul>
      )}
    </Alert>
  );
};

/** Error, stale file, the last apply result and "no files yet". */
export const FineTuneAlerts = ({
  status,
  findings,
  files,
}: {
  status: FineTuneStatus;
  findings: Findings | null;
  files: FileInfo[] | null;
}) => {
  const { t } = useTranslation();
  return (
    <>
      {status.error && (
        <Alert
          variant="danger"
          className="mb-0 small"
          dismissible
          onClose={() => status.setError(null)}
          data-testid="ftt-error"
        >
          {status.error}
        </Alert>
      )}
      {findings?.stale && (
        <Alert variant="warning" className="mb-0 small" data-testid="ftt-stale">
          {t('ftt_stale')}{' '}
          <span className="text-muted">({findings.stale})</span>
        </Alert>
      )}
      {status.result && (
        <ResultAlert
          result={status.result}
          onClose={() => status.setResult(null)}
        />
      )}
      {files && files.length === 0 && (
        <Alert
          variant="secondary"
          className="mb-0 small"
          data-testid="ftt-no-files"
        >
          {t('ftt_no_files')} <code>python manage.py fine_tune_thresholds</code>
        </Alert>
      )}
    </>
  );
};

/** Filter, apply the pending changes, remove the selected entries, reset the picks. */
const FineTuneToolbar = ({
  rows,
  choices,
  mutations,
  stale,
}: {
  rows: FineTuneRows;
  choices: FineTuneChoices;
  mutations: FineTuneMutations;
  stale: string | null;
}) => {
  const { t } = useTranslation();
  const { changes, selectedEntries } = rows;
  const { busy } = mutations;
  return (
    <div className="d-flex flex-wrap align-items-center gap-2">
      <SegmentedControl
        options={filterOptions(t, rows.counts)}
        value={rows.filter}
        onChange={(value) => rows.setFilter(value as Filter)}
        testId="ftt-filter"
      />
      <Button
        size="sm"
        variant="primary"
        disabled={changes.length === 0 || Boolean(stale) || busy}
        onClick={() => mutations.setConfirmApply(changes)}
        title={stale ? t('ftt_stale') : undefined}
        data-testid="ftt-apply"
      >
        {t('ftt_apply', { count: changes.length })}
      </Button>
      <PillButton
        label={t('ftt_remove', { count: selectedEntries.length })}
        icon={<Trash />}
        onClick={() => mutations.setConfirmRemove(selectedEntries)}
        disabled={selectedEntries.length === 0 || busy}
        variant="ghost"
        testId="ftt-remove"
      />
      {Object.keys(choices.chosen).length > 0 && (
        <PillButton
          label={t('ftt_reset')}
          icon={<ArrowCounterclockwise />}
          onClick={choices.resetChosen}
          variant="ghost"
          testId="ftt-reset"
        />
      )}
    </div>
  );
};

const rowKey = (entry: FineTuneEntry) => entry.key;

/** The findings table with its toolbar and the note on the buffer. */
export const FineTuneTable = ({
  findings,
  rows,
  choices,
  mutations,
  loading,
}: {
  findings: Findings;
  rows: FineTuneRows;
  choices: FineTuneChoices;
  mutations: FineTuneMutations;
  loading: boolean;
}) => {
  const { t } = useTranslation();
  const columns = useMemo(() => fineTuneColumns(t), [t]);
  return (
    <PanelCard title={t('ftt_table_title')} testId="ftt-table">
      <SearchableDataTable
        columns={columns}
        data={rows.shown}
        keyField="key"
        columnWidthsKey="staff-thresholds"
        pagination
        paginationPerPage={50}
        paginationRowsPerPageOptions={[25, 50, 100, 500]}
        customStyles={progeoTableStyles}
        progressPending={loading}
        progressComponent={
          <div className="py-4">
            <Spinner animation="border" size="sm" />
          </div>
        }
        noDataComponent={
          <div className="small text-muted py-3">{t('ftt_empty')}</div>
        }
        selection={{
          rowKey,
          selected: choices.selected,
          onChange: choices.setSelected,
          toggleOnRowClick: false,
        }}
        mobileColumns={['location', 'threshold', 'margin']}
        toolbar={
          <FineTuneToolbar
            rows={rows}
            choices={choices}
            mutations={mutations}
            stale={findings.stale}
          />
        }
        testId="ftt-rows"
      />
      <div className="staff-insights-note">
        {t('ftt_note', { buffer: bufferOf(findings) })}
      </div>
    </PanelCard>
  );
};
