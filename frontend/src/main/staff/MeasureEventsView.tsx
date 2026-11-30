import { useEffect, useMemo, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Shuffle } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import { useRequest } from '../../hooks/useRequest';
import { errorReason, showErrorBar } from '../../components/ui/Snackbar.jsx';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import PillSelect from '../../components/ui/kit/PillSelect';
import SearchableDataTable, {
  ROW_CLICK,
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import MeasureEventDetail from './MeasureEventDetail';
import {
  EVENT_CLASSES,
  formatScore,
  measureEventsUrl,
  ORDERING_FIELDS,
  strongestClass,
  type MeasureEventRow,
} from './measureEvents';
import './StaffInsights.css';
import './MeasureEventsView.css';

const ALL = 'all';
const SEARCH_DEBOUNCE_MS = 300;
/** The server's page size: a full page means there may be more events than shown. */
const PAGE_SIZE = 200;

const COLUMN_BY_ORDERING_FIELD = Object.fromEntries(
  Object.entries(ORDERING_FIELDS).map(([column, field]) => [field, column]),
) as Record<string, string>;

/** `?ordering=-onset_at` as the table's sort column and direction (none: server order). */
const sortOf = (ordering: string | null) => {
  if (!ordering) {
    return { fieldId: undefined, asc: true };
  }
  const descending = ordering.startsWith('-');
  return {
    fieldId:
      COLUMN_BY_ORDERING_FIELD[descending ? ordering.slice(1) : ordering],
    asc: !descending,
  };
};

/**
 * /staff/measure-events/ - the detected disturbance / leak events of the
 * measurement series, to be rated by staff. The list comes in the server's
 * order (random per user, events with fewer ratings first) unless a column
 * is clicked. A click on a row opens it (?event=<id>, the detail panel).
 */
const MeasureEventsView = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [searchParams, setSearchParams] = useSearchParams();
  // "Random" resets the table's sort indicator (it is only set when the table mounts).
  const [randomEpoch, setRandomEpoch] = useState(0);

  // The filters live in the URL, so a filtered view can be linked.
  const project = searchParams.get('project');
  const predicted = searchParams.get('predicted');
  const mine = searchParams.get('mine') === 'all' ? 'all' : 'unreviewed';
  const completeParam = searchParams.get('complete');
  const complete =
    completeParam === '1' || completeParam === '0' ? completeParam : null;
  const q = searchParams.get('q') ?? '';
  const ordering = searchParams.get('ordering');
  const eventParam = Number(searchParams.get('event'));
  const eventId =
    Number.isInteger(eventParam) && eventParam > 0 ? eventParam : null;

  const update = (changes: Record<string, string | null>) =>
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null || value === '') {
            next.delete(key);
          } else {
            next.set(key, value);
          }
        }
        return next;
      },
      { replace: true },
    );

  // The search reaches the URL (and so the server) 300 ms after the last key.
  const [searchInput, setSearchInput] = useState(q);
  useEffect(() => {
    if (searchInput === q) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (searchInput.trim()) {
            next.set('q', searchInput.trim());
          } else {
            next.delete('q');
          }
          return next;
        },
        { replace: true },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, q, setSearchParams]);

  const { data, loading, setData, reload } = useRequest<MeasureEventRow[]>(
    measureEventsUrl({
      project,
      predicted,
      mine,
      complete,
      search: q,
      ordering,
    }),
    {
      auth,
      transform: (body) => (body?.elements || []) as MeasureEventRow[],
      onError: (error) =>
        showErrorBar(
          enqueueSnackbar,
          t('me_load_failed', { reason: errorReason(error) }),
        ),
    },
  );
  const rows = useMemo(() => data ?? [], [data]);

  // A saved review: the row is updated (or leaves the "not rated by me" list)
  // and the detail goes on to the next row of the list as it is ordered now.
  const handleReviewed = (saved: MeasureEventRow) => {
    const position = rows.findIndex((row) => row.id === saved.id);
    const next = position >= 0 ? rows[position + 1] : undefined;
    setData((previous) =>
      previous
        ? mine === 'unreviewed'
          ? previous.filter((row) => row.id !== saved.id)
          : previous.map((row) => (row.id === saved.id ? saved : row))
        : previous,
    );
    if (next) {
      update({ event: String(next.id) });
    } else {
      update({ event: null });
      void reload();
    }
  };

  const columns = useMemo<SearchableColumn<MeasureEventRow>[]>(
    () => [
      {
        id: 'project',
        name: t('me_col_project'),
        selector: (row) => row.project_id,
        cell: (row) => (
          <span
            {...ROW_CLICK}
            {...repeatedTestId('measure-events-row', row.id)}
          >
            <b {...ROW_CLICK}>{row.project_id}</b>
            {row.location_name && (
              <span {...ROW_CLICK} className="me-location">
                {' '}
                {row.location_name}
              </span>
            )}
          </span>
        ),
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
        cell: (row) => <b {...ROW_CLICK}>{formatDate(row.onset_at)}</b>,
        searchText: (row) => formatDate(row.onset_at),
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
      {
        id: 'predicted',
        name: t('me_col_predicted'),
        selector: (row) => row.predicted_score ?? -1,
        cell: (row) =>
          row.predicted ? (
            <span
              {...ROW_CLICK}
              className={`me-class me-class--${row.predicted}`}
            >
              <b {...ROW_CLICK}>{t(`me_class_${row.predicted}`)}</b>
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
          ) : (
            '–'
          ),
        searchText: (row) =>
          row.predicted ? t(`me_class_${row.predicted}`) : '',
        sortable: true,
        grow: 1.8,
      },
      {
        id: 'complete',
        name: t('me_col_complete'),
        selector: (row) => String(row.complete),
        cell: (row) => (
          <span
            {...ROW_CLICK}
            className={row.complete ? undefined : 'text-muted'}
          >
            {row.complete ? t('me_complete') : t('me_incomplete')}
          </span>
        ),
        width: '120px',
      },
      {
        id: 'reviews',
        name: t('me_col_reviews'),
        selector: (row) => row.review_count,
        cell: (row) => {
          const strongest = strongestClass(row.mean_ratings);
          return (
            <span {...ROW_CLICK}>
              <b {...ROW_CLICK}>{row.review_count}</b>
              {strongest && (
                <span {...ROW_CLICK} className="me-strongest">
                  {' '}
                  {t(`me_class_${strongest.cls}`)}{' '}
                  <b {...ROW_CLICK}>{Math.round(strongest.level)}</b>
                </span>
              )}
            </span>
          );
        },
        searchText: (row) => String(row.review_count),
        sortable: true,
        grow: 1.4,
      },
    ],
    [t],
  );

  const sort = sortOf(ordering);
  const classOptions = [
    { value: ALL, label: t('me_filter_all_classes') },
    ...EVENT_CLASSES.map((cls) => ({
      value: cls,
      label: t(`me_class_${cls}`),
    })),
  ];

  const toolbar = (
    <span className="me-filters">
      {loading && data !== null && (
        <Spinner
          size="sm"
          animation="border"
          className="text-muted"
          data-testid="measure-events-busy"
        />
      )}
      <input
        type="search"
        className="form-control form-control-sm me-search"
        value={searchInput}
        placeholder={t('me_search')}
        aria-label={t('me_search')}
        onChange={(event) => setSearchInput(event.target.value)}
        data-testid="measure-events-server-search"
      />
      <PillSelect
        label={t('me_filter_class')}
        options={classOptions}
        value={predicted ?? ALL}
        onChange={(value) =>
          update({ predicted: value === ALL ? null : value })
        }
        testId="measure-events-predicted"
      />
      <PillSelect
        label={t('me_filter_mine')}
        options={[
          { value: 'unreviewed', label: t('me_mine_unreviewed') },
          { value: ALL, label: t('me_mine_all') },
        ]}
        value={mine}
        onChange={(value) => update({ mine: value === ALL ? 'all' : null })}
        testId="measure-events-mine"
      />
      <PillSelect
        label={t('me_filter_complete')}
        options={[
          { value: ALL, label: t('me_complete_any') },
          { value: '1', label: t('me_complete') },
          { value: '0', label: t('me_incomplete') },
        ]}
        value={complete ?? ALL}
        onChange={(value) => update({ complete: value === ALL ? null : value })}
        testId="measure-events-complete"
      />
      <PillButton
        label={t('me_order_random')}
        icon={<Shuffle size={12} />}
        active={!ordering}
        variant="ghost"
        onClick={() => {
          update({ ordering: null });
          setRandomEpoch((epoch) => epoch + 1);
        }}
        testId="measure-events-random"
      />
    </span>
  );

  return (
    <div className="staff-insights me-page" data-testid="page-measure-events">
      <PanelCard title={t('me_title')} testId="measure-events-header">
        <div className="staff-insights-subtitle">{t('me_subtitle')}</div>
      </PanelCard>
      <div
        className={`me-layout${eventId !== null ? ' me-layout--detail' : ''}`}
      >
        <PanelCard
          title={t('me_list_title')}
          testId="measure-events-panel"
          foldable={false}
        >
          {loading && data === null ? (
            <Spinner size="sm" />
          ) : (
            <SearchableDataTable
              key={randomEpoch}
              columns={columns}
              data={rows}
              testId="measure-events"
              labels={{
                placeholder: t('me_filter_shown'),
                count: (shown: number, total: number) =>
                  t('me_count', { shown, total }),
                noMatches: t('me_no_matches'),
              }}
              toolbar={toolbar}
              hideSearch
              sortServer
              onSort={(column, direction) => {
                const field =
                  ORDERING_FIELDS[column.id as keyof typeof ORDERING_FIELDS];
                if (field) {
                  update({
                    ordering: `${direction === 'desc' ? '-' : ''}${field}`,
                  });
                }
              }}
              defaultSortFieldId={sort.fieldId}
              defaultSortAsc={sort.asc}
              onRowClicked={(row) => update({ event: String(row.id) })}
              pointerOnHover
              mobileColumns={['onset', 'predicted', 'reviews']}
              columnWidthsKey="measure_events"
              noDataComponent={
                <div className="progeo-table-empty">{t('me_none')}</div>
              }
            />
          )}
          {rows.length >= PAGE_SIZE && (
            <div
              className="me-truncated text-muted small"
              data-testid="measure-events-truncated"
            >
              {t('me_truncated', { count: PAGE_SIZE })}
            </div>
          )}
        </PanelCard>
        {eventId !== null && (
          <PanelCard
            title={t('me_detail_title')}
            testId="measure-events-detail"
            foldable={false}
          >
            <MeasureEventDetail
              key={eventId}
              id={eventId}
              onReviewed={handleReviewed}
            />
          </PanelCard>
        )}
      </div>
    </div>
  );
};

export default MeasureEventsView;
