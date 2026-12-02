import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { Form, Nav } from 'react-bootstrap';
import DataTable, { type TableColumn } from 'react-data-table-component';
import { useTranslation } from 'react-i18next';
import { progeoTableStyles } from '../../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../../testIds';
import type { FactorySensorInput, parseSensorCsv } from './factorySensors';
import type { Draft, Field, Mode } from './factorySensorDraft';
import { FactorySensorModalError } from './FactorySensorModalFrame';

type ParsedCsv = ReturnType<typeof parseSensorCsv>;

/** The tabs: one sensor in a form, or many as CSV. */
export const ModeTabs = ({
  mode,
  onSelect,
}: {
  mode: Mode;
  onSelect: (mode: Mode) => void;
}) => {
  const { t } = useTranslation();
  return (
    <Nav variant="tabs" activeKey={mode} className="mb-3">
      {(['single', 'csv'] as Mode[]).map((key) => (
        <Nav.Item key={key}>
          <Nav.Link
            as="button"
            eventKey={key}
            onClick={() => onSelect(key)}
            {...repeatedTestId('factory-sensor-create-tab', key)}
          >
            {t(`fs_create_tab_${key}`)}
          </Nav.Link>
        </Nav.Item>
      ))}
    </Nav>
  );
};

type DraftFieldProps = {
  field: Field;
  value: string;
  /** The server's message when it refused this field, else null. */
  invalid: string | null;
  onChange: (field: Field, value: string) => void;
  type?: string;
  required?: boolean;
  placeholder?: string;
};

/** One field of the single-sensor form. */
const DraftField = ({
  field,
  value,
  invalid,
  onChange,
  type,
  required,
  placeholder,
}: DraftFieldProps) => {
  const { t } = useTranslation();
  return (
    <Form.Group className="fs-field" controlId={`fs-create-${field}`}>
      <Form.Label>
        {t(`fs_col_${field}`)}
        {required && ' *'}
      </Form.Label>
      <Form.Control
        type={type ?? 'text'}
        value={value}
        placeholder={placeholder}
        isInvalid={invalid !== null}
        onChange={(event) => onChange(field, event.target.value)}
        data-testid={`factory-sensor-create-${field}`}
      />
      {invalid !== null && (
        <Form.Control.Feedback type="invalid">{invalid}</Form.Control.Feedback>
      )}
    </Form.Group>
  );
};

type SingleFormProps = {
  draft: Draft;
  /** The server's message for a refused field, else null. */
  invalid: (field: Field) => string | null;
  onChange: (field: Field, value: string) => void;
};

/** The form of one sensor. */
export const SingleSensorForm = ({
  draft,
  invalid,
  onChange,
}: SingleFormProps) => {
  const field = (name: Field) => ({
    field: name,
    value: draft[name],
    invalid: invalid(name),
    onChange,
  });
  return (
    <div className="fs-form">
      <DraftField {...field('projekt')} required placeholder="1500" />
      <DraftField {...field('sensor')} required placeholder="000001" />
      <DraftField {...field('band')} placeholder="4711" />
      <DraftField {...field('tag_uid')} placeholder="04A1B2C3D4E5F6" />
      <DraftField {...field('r_werk_ohm')} required placeholder="88120" />
      <DraftField {...field('gemessen_am')} type="datetime-local" />
    </div>
  );
};

/** The columns of the CSV preview: the CSV line, then the parsed row. */
const previewColumns = (
  t: TFunction,
  lines: number[],
): TableColumn<FactorySensorInput>[] => [
  {
    id: 'line',
    name: t('fs_col_line'),
    width: '64px',
    cell: (_row, index) => (
      <span
        {...repeatedTestId('factory-sensor-create-preview-row', lines[index])}
      >
        {lines[index]}
      </span>
    ),
  },
  {
    id: 'projekt',
    name: t('fs_col_projekt'),
    cell: (row) => <span className="fw-bold">{row.projekt}</span>,
  },
  {
    id: 'sensor',
    name: t('fs_col_sensor'),
    cell: (row) => <span className="fw-bold">{row.sensor}</span>,
  },
  { id: 'band', name: t('fs_col_band'), selector: (row) => row.band ?? '–' },
  {
    id: 'tag_uid',
    name: t('fs_col_tag_uid'),
    selector: (row) => row.tag_uid ?? '–',
  },
  {
    id: 'r_werk_ohm',
    name: t('fs_col_r_werk_ohm'),
    selector: (row) => String(row.r_werk_ohm),
  },
  {
    id: 'gemessen_am',
    name: t('fs_col_gemessen_am'),
    selector: (row) => row.gemessen_am ?? '–',
  },
];

type CsvPreviewProps = {
  parsed: ParsedCsv;
  /** The row the server refused, else null. */
  errorIndex: number | null | undefined;
};

/** The parsed CSV rows - those with a parse error or refused marked. */
const CsvPreview = ({ parsed, errorIndex }: CsvPreviewProps) => {
  const { t } = useTranslation();
  const columns = useMemo(
    () => previewColumns(t, parsed.lines),
    [parsed.lines, t],
  );
  const csvErrorLines = useMemo(
    () => new Set(parsed.errors.map((item) => item.line)),
    [parsed],
  );
  return (
    <div className="fs-preview" data-testid="factory-sensor-create-preview">
      <div className="fs-preview-summary">
        {t('fs_csv_rows', { count: parsed.rows.length })}
        {parsed.errors.length > 0 && (
          <span className="text-danger ms-2">
            {parsed.errors.map((item) => t('fs_csv_error', item)).join(' · ')}
          </span>
        )}
      </div>
      <DataTable
        columns={columns}
        data={parsed.rows}
        customStyles={progeoTableStyles}
        dense
        conditionalRowStyles={[
          {
            when: (row) => {
              const index = parsed.rows.indexOf(row);
              return (
                csvErrorLines.has(parsed.lines[index]) || errorIndex === index
              );
            },
            classNames: ['fs-preview-error'],
          },
        ]}
      />
    </div>
  );
};

type CsvFormProps = CsvPreviewProps & {
  csv: string;
  onChange: (csv: string) => void;
};

/** Many sensors pasted in the import command's CSV format, with a preview. */
export const CsvSensorForm = ({
  csv,
  onChange,
  parsed,
  errorIndex,
}: CsvFormProps) => {
  const { t } = useTranslation();
  return (
    <>
      <Form.Group controlId="fs-create-csv">
        <Form.Label>{t('fs_csv_hint')}</Form.Label>
        <Form.Control
          as="textarea"
          rows={6}
          className="fs-csv"
          value={csv}
          placeholder={
            'projekt;sensor;band;tag_uid;r_werk_ohm;gemessen_am\n1500;1;4711;;88120;'
          }
          onChange={(event) => onChange(event.target.value)}
          data-testid="factory-sensor-create-csv"
        />
      </Form.Group>
      {parsed.rows.length > 0 && (
        <CsvPreview parsed={parsed} errorIndex={errorIndex} />
      )}
    </>
  );
};

type CreateErrorProps = {
  error: { message: string; index: number | null };
  /** The CSV's line numbers in CSV mode (a refused row names its line), else null. */
  csvLines: number[] | null;
};

/** The server's refusal that no form field shows. */
export const CreateErrorAlert = ({ error, csvLines }: CreateErrorProps) => {
  const { t } = useTranslation();
  return (
    <FactorySensorModalError testId="factory-sensor-create-error">
      {error.index != null && csvLines && (
        <span className="fw-bold">
          {t('fs_csv_line', { line: csvLines[error.index] })}{' '}
        </span>
      )}
      {error.message}
    </FactorySensorModalError>
  );
};
