/**
 * The list of /staff/measure-events/ (MeasureEventsView): the events page by
 * page from the server, sorted by the server on a column click - a click on a
 * row opens it.
 */
import { useMemo, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import SearchableDataTable, {
  ROW_CLICK,
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import { EventClassTerm } from './EventClassHelp';
import {
  DEFAULT_PAGE_SIZE,
  formatScore,
  PAGE_SIZES,
  strongestClass,
  type MeasureEventRow,
} from './measureEvents';
import { orderingOf, sortOf, type ListParams } from './measureEventsViewState';
import type { UpdateParams, useRowSelection } from './useMeasureEventsList';

type CellProps = { row: MeasureEventRow };

const ProjectCell = ({ row }: CellProps) => (
  <span {...ROW_CLICK} {...repeatedTestId('measure-events-row', row.id)}>
    <b {...ROW_CLICK}>{row.project_id}</b>
    {row.location_name && (
      <span {...ROW_CLICK} className="me-location">
        {' '}
        {row.location_name}
      </span>
    )}
  </span>
);

/** The onset - a manual event (marked on the chart) or a heatmap one with its badge. */
const OnsetCell = ({ row }: CellProps) => {
  const { t } = useTranslation();
  return (
    <span {...ROW_CLICK}>
      <b {...ROW_CLICK}>{formatDate(row.onset_at)}</b>
      {row.origin !== 'detected' && (
        <span
          {...ROW_CLICK}
          className="badge me-manual-badge"
          title={t(`me_${row.origin}_title`)}
          {...repeatedTestId(`measure-events-${row.origin}`, row.id)}
        >
          {t(`me_${row.origin}`)}
        </span>
      )}
    </span>
  );
};

/** The detector's class with its (uncalibrated) score. */
const PredictedCell = ({ row }: CellProps) => {
  const { t } = useTranslation();
  if (!row.predicted) {
    return '–';
  }
  return (
    <span {...ROW_CLICK} className={`me-class me-class--${row.predicted}`}>
      <b {...ROW_CLICK}>
        <EventClassTerm cls={row.predicted} attributes={ROW_CLICK}>
          {t(`me_class_${row.predicted}`)}
        </EventClassTerm>
      </b>
      {row.predicted_score != null && (
        <b {...ROW_CLICK} className="me-score">
          {formatScore(row.predicted_score)}
        </b>
      )}
      <span
        {...ROW_CLICK}
        className="badge text-bg-light border me-uncalibrated"
        title={t('me_uncalibrated_hint')}
      >
        {t('me_uncalibrated')}
      </span>
    </span>
  );
};

const CompleteCell = ({ row }: CellProps) => {
  const { t } = useTranslation();
  return (
    <span {...ROW_CLICK} className={row.complete ? undefined : 'text-muted'}>
      {row.complete ? t('me_complete') : t('me_incomplete')}
    </span>
  );
};

/** How often rated, and the class the ratings see strongest. */
const ReviewsCell = ({ row }: CellProps) => {
  const { t } = useTranslation();
  const strongest = strongestClass(row.mean_ratings);
  return (
    <span {...ROW_CLICK}>
      <b {...ROW_CLICK}>{row.review_count}</b>
      {strongest && (
        <span {...ROW_CLICK} className="me-strongest">
          {' '}
          <EventClassTerm cls={strongest.cls} attributes={ROW_CLICK}>
            {t(`me_class_${strongest.cls}`)}
          </EventClassTerm>{' '}
          <b {...ROW_CLICK}>{Math.round(strongest.level)}</b>
        </span>
      )}
    </span>
  );
};

/** Where and when: project, device, onset and the number of sensors. */
const placeColumns = (t: TFunction): SearchableColumn<MeasureEventRow>[] => [
  {
    id: 'project',
    name: t('me_col_project'),
    selector: (row) => row.project_id,
    cell: (row) => <ProjectCell row={row} />,
    searchText: (row) => `${row.project_id} ${row.location_name ?? ''}`,
    grow: 1.6,
  },
  {
    id: 'device',
    name: t('me_col_device'),
    selector: (row) => row.device_label,
    cell: (row) => <b {...ROW_CLICK}>{row.device_label}</b>,
    grow: 1.2,
  },
  {
    id: 'onset',
    name: t('me_col_onset'),
    selector: (row) => row.onset_at ?? '',
    cell: (row) => <OnsetCell row={row} />,
    searchText: (row) =>
      `${formatDate(row.onset_at)}${row.origin === 'manual' ? ` ${t('me_manual')}` : ''}`,
    sortable: true,
    grow: 1.3,
  },
  {
    id: 'sensors',
    name: t('me_col_sensors'),
    selector: (row) => row.sensor_count,
    cell: (row) => <b {...ROW_CLICK}>{row.sensor_count}</b>,
    right: true,
    width: '90px',
  },
];

/** What it is: the detector's class, whether complete, and the ratings. */
const classColumns = (t: TFunction): SearchableColumn<MeasureEventRow>[] => [
  {
    id: 'predicted',
    name: t('me_col_predicted'),
    selector: (row) => row.predicted_score ?? -1,
    cell: (row) => <PredictedCell row={row} />,
    searchText: (row) => (row.predicted ? t(`me_class_${row.predicted}`) : ''),
    sortable: true,
    grow: 1.8,
  },
  {
    id: 'complete',
    name: t('me_col_complete'),
    selector: (row) => String(row.complete),
    cell: (row) => <CompleteCell row={row} />,
    width: '120px',
  },
  {
    id: 'reviews',
    name: t('me_col_reviews'),
    selector: (row) => row.review_count,
    cell: (row) => <ReviewsCell row={row} />,
    searchText: (row) => String(row.review_count),
    sortable: true,
    grow: 1.4,
  },
];

const measureEventColumns = (t: TFunction) => [
  ...placeColumns(t),
  ...classColumns(t),
];

/** The table's texts: the search, the selection and the paging. */
const tableTexts = (t: TFunction) => ({
  labels: {
    placeholder: t('me_filter_shown'),
    count: (shown: number, all: number) => t('me_count', { shown, total: all }),
    noMatches: t('me_no_matches'),
    selectAll: t('me_select_all'),
    selectRow: t('me_select_row'),
  },
  pagination: {
    rowsPerPageText: t('me_rows_per_page'),
    rangeSeparatorText: t('me_range_separator'),
  },
});

/** A column click, another page or page size: into the URL - the server sorts and pages. */
const serverPaging = (page: number, update: UpdateParams) => ({
  onSort: (column: { id?: unknown }, direction: string) => {
    const nextOrdering = orderingOf(column.id, direction);
    if (nextOrdering) {
      update({ ordering: nextOrdering, page: null });
    }
  },
  onChangePage: (next: number) => {
    if (next !== page) {
      update({ page: next > 1 ? String(next) : null });
    }
  },
  onChangeRowsPerPage: (size: number) =>
    update({
      page_size: size === DEFAULT_PAGE_SIZE ? null : String(size),
      page: null,
    }),
});

type MeasureEventsTableProps = {
  rows: MeasureEventRow[];
  /** All events of the filters (the server's count). */
  total: number;
  /** The page, its size and the order from the URL. */
  params: Pick<ListParams, 'page' | 'pageSize' | 'ordering'>;
  update: UpdateParams;
  /** Superusers: the ticked rows. */
  selection: ReturnType<typeof useRowSelection>['selection'];
  toolbar: ReactNode;
  /** Shown instead of the rows when there are none. */
  empty: ReactNode;
};

export const MeasureEventsTable = ({
  rows,
  total,
  params: { page, pageSize, ordering },
  update,
  selection,
  toolbar,
  empty,
}: MeasureEventsTableProps) => {
  const { t } = useTranslation();
  const columns = useMemo(() => measureEventColumns(t), [t]);
  const sort = sortOf(ordering);
  const texts = tableTexts(t);
  const paging = serverPaging(page, update);
  return (
    <SearchableDataTable
      columns={columns}
      data={rows}
      testId="measure-events"
      selection={selection}
      labels={texts.labels}
      toolbar={toolbar}
      hideSearch
      sortServer
      onSort={paging.onSort}
      defaultSortFieldId={sort.fieldId}
      defaultSortAsc={sort.asc}
      pagination
      paginationServer
      paginationTotalRows={total}
      paginationPerPage={pageSize}
      paginationDefaultPage={page}
      paginationPage={page}
      paginationRowsPerPageOptions={PAGE_SIZES}
      paginationComponentOptions={texts.pagination}
      onChangePage={paging.onChangePage}
      onChangeRowsPerPage={paging.onChangeRowsPerPage}
      onRowClicked={(row) => update({ event: String(row.id) })}
      pointerOnHover
      mobileColumns={['onset', 'predicted', 'reviews']}
      columnWidthsKey="measure_events"
      noDataComponent={empty}
    />
  );
};
