import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { Form, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import SearchableDataTable, {
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../../components/ui/kit/SegmentedControl';
import { repeatedTestId } from '../../testIds';
import {
  formatOhm,
  IMPORT_ACTIONS,
  type DmImportPreview,
  type DmImportRow,
  type DmProject,
  type ImportAction,
} from './factorySensors';

export const ALL = 'all';
export type ImportFilter = ImportAction | typeof ALL;

/** Why a row is skipped - or the R_Werk a present/linked sensor has. */
const ImportHint = ({ row }: { row: DmImportRow }) => {
  const { t, i18n } = useTranslation();
  const rWerk = () =>
    row.r_werk_ohm == null
      ? t('fs_r_werk_missing')
      : formatOhm(row.r_werk_ohm, i18n.language);
  return (
    <span className="fs-import-hint">
      {row.grund
        ? t(`fs_import_reason_${row.grund}`, {
            konflikt: row.konflikt.join(', '),
          })
        : row.aktion !== 'neu'
          ? t('fs_import_r_werk', { r_werk: rWerk() })
          : ''}
    </span>
  );
};

/** The Airtable row: number, sensor, length and production status. */
const importRowColumns = (
  t: TFunction,
  locale: string,
): SearchableColumn<DmImportRow>[] => [
  {
    id: 'nr',
    name: t('fs_col_airtable_nr'),
    selector: (row) => row.nr,
    cell: (row) => <span className="fw-bold">{row.nr || '–'}</span>,
    searchText: (row) => row.nr,
    sortable: true,
  },
  {
    id: 'sensor',
    name: t('fs_col_sensor'),
    selector: (row) => row.sensor ?? '',
    format: (row) => row.sensor ?? '–',
    sortable: true,
  },
  {
    id: 'laenge',
    name: t('fs_col_laenge'),
    selector: (row) => row.laenge_m ?? 0,
    format: (row) =>
      row.laenge_m == null ? '–' : `${row.laenge_m.toLocaleString(locale)} m`,
    sortable: true,
    right: true,
  },
  {
    id: 'produktionsstatus',
    name: t('fs_col_produktionsstatus'),
    selector: (row) => row.produktionsstatus ?? '',
    format: (row) => row.produktionsstatus ?? '–',
    sortable: true,
  },
];

/** The columns of the import preview: the row, then what the import does with it. */
const importColumns = (
  t: TFunction,
  locale: string,
): SearchableColumn<DmImportRow>[] => [
  ...importRowColumns(t, locale),
  {
    id: 'aktion',
    name: t('fs_col_aktion'),
    selector: (row) => row.aktion,
    cell: (row) => (
      <span
        className={`progeo-badge fs-import fs-import--${row.aktion}`}
        {...repeatedTestId('factory-sensor-import-action', row.airtable_id)}
      >
        {t(`fs_import_action_${row.aktion}`)}
      </span>
    ),
    searchText: (row) => t(`fs_import_action_${row.aktion}`),
    sortable: true,
  },
  {
    id: 'hinweis',
    name: t('fs_col_hinweis'),
    grow: 2,
    selector: (row) => row.grund ?? '',
    cell: (row) => <ImportHint row={row} />,
    searchText: (row) => (row.grund ? t(`fs_import_reason_${row.grund}`) : ''),
  },
];

type ProjectSelectProps = {
  projects: DmProject[] | null;
  project: string;
  onChoose: (project: string) => void;
};

/** The Airtable project to import - the page's one even without orders there. */
export const ImportProjectSelect = ({
  projects,
  project,
  onChoose,
}: ProjectSelectProps) => {
  const { t } = useTranslation();
  const options = useMemo(
    () =>
      (projects ?? []).map((item) => ({
        value: item.projekt,
        label: t('fs_import_project_option', {
          projekt: item.projekt,
          objekt: item.objekt ?? '–',
          airtable: item.sensoren_airtable,
          angelegt: item.sensoren_angelegt,
        }),
      })),
    [projects, t],
  );
  // The page's project may have no production orders in Airtable.
  const knownProject =
    !project || (projects ?? []).some((item) => item.projekt === project);
  return (
    <Form.Group controlId="fs-import-project" className="fs-field mb-3">
      <Form.Label>{t('fs_col_projekt')}</Form.Label>
      {projects === null ? (
        <div>
          <Spinner size="sm" />
        </div>
      ) : (
        <Form.Select
          value={project}
          onChange={(event) => onChoose(event.target.value)}
          data-testid="factory-sensor-import-project"
        >
          <option value="">{t('fs_import_pick_project')}</option>
          {!knownProject && (
            <option value={project}>
              {t('fs_import_project_unknown', { projekt: project })}
            </option>
          )}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Form.Select>
      )}
    </Form.Group>
  );
};

/** The action filter above the preview, each action with its count. */
const ActionFilter = ({
  counts,
  filter,
  setFilter,
}: {
  counts: DmImportPreview['kennzahlen'];
  filter: ImportFilter;
  setFilter: (filter: ImportFilter) => void;
}) => {
  const { t } = useTranslation();
  return (
    <SegmentedControl
      options={[ALL, ...IMPORT_ACTIONS].map((value) => ({
        value,
        label:
          value === ALL
            ? t('fs_status_all')
            : `${t(`fs_import_action_${value}`)} (${counts[value as ImportAction]})`,
      }))}
      value={filter}
      onChange={(value) => setFilter(value as ImportFilter)}
      testId="factory-sensor-import-filter"
    />
  );
};

type PreviewProps = {
  preview: DmImportPreview;
  filter: ImportFilter;
  setFilter: (filter: ImportFilter) => void;
};

/** The summary and the rows of the preview, filtered by action. */
export const ImportPreview = ({ preview, filter, setFilter }: PreviewProps) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const counts = preview.kennzahlen;
  const rows = useMemo(
    () =>
      preview.zeilen.filter((row) => filter === ALL || row.aktion === filter),
    [preview, filter],
  );
  const columns = useMemo(() => importColumns(t, locale), [locale, t]);
  return (
    <div data-testid="factory-sensor-import-preview">
      <div
        className="fs-preview-summary"
        data-testid="factory-sensor-import-summary"
      >
        {t('fs_import_summary', counts)}
      </div>
      <SearchableDataTable
        columns={columns}
        data={rows}
        testId="factory-sensor-import-table"
        labels={{
          placeholder: t('fs_search'),
          count: (shown: number, all: number) =>
            t('fs_search_count', { shown, total: all }),
          noMatches: t('fs_no_matches'),
        }}
        toolbar={
          <ActionFilter counts={counts} filter={filter} setFilter={setFilter} />
        }
        dense
        pagination
        paginationPerPage={25}
        mobileColumns={['nr', 'aktion', 'hinweis']}
        noDataComponent={
          <div className="progeo-table-empty">{t('fs_import_empty')}</div>
        }
      />
    </div>
  );
};

/** The submit button's text - with the count of new sensors, if any. */
export const importSubmitLabel = (
  t: TFunction,
  counts: DmImportPreview['kennzahlen'] | undefined,
) =>
  counts && counts.neu > 0
    ? t('fs_import_submit_new', { count: counts.neu })
    : t('fs_import_submit');
