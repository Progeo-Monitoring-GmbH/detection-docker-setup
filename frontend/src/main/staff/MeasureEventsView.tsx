import { useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Shuffle, Trash, X } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { useRequest, type RequestError } from '../../hooks/useRequest';
import {
  errorReason,
  showErrorBar,
  showInfoBar,
  showSuccessBar,
} from '../../components/ui/Snackbar.jsx';
import BoldTrans from '../../components/ui/kit/BoldTrans';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import PillSelect from '../../components/ui/kit/PillSelect';
import SearchableDataTable, {
  ROW_CLICK,
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { staffFlags } from '../access';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import MeasureEventDetail from './MeasureEventDetail';
import MeasureEventsPie from './MeasureEventsPie';
import {
  BULK_DELETE_URL,
  DEFAULT_PAGE_SIZE,
  deleteMatchingUrl,
  EVENT_CLASSES,
  formatScore,
  measureEventsUrl,
  MAX_DELETE_MATCHING,
  measureEventUrl,
  newSeed,
  ORDERING_FIELDS,
  PAGE_SIZES,
  strongestClass,
  summaryUrl,
  TRAINING_URL,
  type DeleteResult,
  type EventClass,
  type EventOrigin,
  type MeasureEventPage,
  type MeasureEventRow,
  type MeasureEventSummary,
} from './measureEvents';
import './StaffInsights.css';
import './MeasureEventsView.css';
import { MeasureEventsTraining } from './MeasureEventsTraining';

const ALL = 'all';
const SEARCH_DEBOUNCE_MS = 300;
/** ?seed= as the server takes it: a non-negative integer of at most 18 digits. */
const SEED_PATTERN = /^\d{1,18}$/;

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

const pageOf = (body: any): MeasureEventPage => {
  const elements = (body?.elements || []) as MeasureEventRow[];
  return {
    count: body?.count ?? elements.length,
    pages: body?.pages ?? 1,
    elements,
  };
};

const summaryOf = (body: any): MeasureEventSummary => ({
  total: body?.total ?? 0,
  reviewed: body?.reviewed ?? 0,
  by_class: body?.by_class ?? {},
});

/** A delete waiting for its confirmation: these index ids, or (null) all events of the filters. */
type PendingDelete = { ids: number[] | null; count: number; reviewed: number };

/**
 * /staff/measure-events/ - the detected disturbance / leak events of the
 * measurement series, to be rated by staff. The list comes page by page in
 * the server's order (random per user and ?seed, events with fewer ratings
 * first) unless a column is clicked. A click on a row opens it (?event=<id>,
 * the detail panel). Above it a pie of the filtered events by class - a
 * click on a slice filters the list to that class. Superusers may delete
 * events (selected rows, the opened one or all of the filters).
 */
const MeasureEventsView = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { isSuperuser } = staffFlags(auth?.user);
  const { enqueueSnackbar } = useSnackbar();
  const [searchParams, setSearchParams] = useSearchParams();
  // "Random" resets the table's sort indicator (it is only set when the table mounts).
  const [randomEpoch, setRandomEpoch] = useState(0);

  // The filters and the page live in the URL, so a view can be linked.
  const project = searchParams.get('project');
  const predicted = searchParams.get('predicted');
  const mine = searchParams.get('mine') === 'all' ? 'all' : 'unreviewed';
  const originParam = searchParams.get('origin');
  const origin: EventOrigin | null =
    originParam === 'manual' || originParam === 'detected' ? originParam : null;
  const completeParam = searchParams.get('complete');
  const complete =
    completeParam === '1' || completeParam === '0' ? completeParam : null;
  const q = searchParams.get('q') ?? '';
  const ordering = searchParams.get('ordering');
  const seedParam = searchParams.get('seed');
  const seed = seedParam && SEED_PATTERN.test(seedParam) ? seedParam : null;
  const pageParam = Number(searchParams.get('page'));
  const page = Number.isInteger(pageParam) && pageParam > 1 ? pageParam : 1;
  const sizeParam = Number(searchParams.get('page_size'));
  const pageSize = PAGE_SIZES.includes(sizeParam)
    ? sizeParam
    : DEFAULT_PAGE_SIZE;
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
  // A number is looked for in all projects: it replaces the project filter of
  // a link (/staff/measure-events/?project=4161 from a location), else "2449"
  // would find nothing outside project 4161.
  const [searchInput, setSearchInput] = useState(q);
  useEffect(() => {
    if (searchInput === q) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          const term = searchInput.trim();
          if (term) {
            next.set('q', term);
          } else {
            next.delete('q');
          }
          if (/^\d+$/.test(term) && next.get('project') !== term) {
            next.delete('project');
          }
          next.delete('page');
          return next;
        },
        { replace: true },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, q, setSearchParams]);

  // The pie leaves the class filter out: it shows all classes of the other filters.
  const otherFilters = { project, mine, complete, origin, search: q } as const;
  const filters = { ...otherFilters, predicted };
  const listUrl = measureEventsUrl({
    ...filters,
    ordering,
    seed: ordering ? null : seed,
    page: page > 1 ? page : null,
    page_size: pageSize !== DEFAULT_PAGE_SIZE ? pageSize : null,
  });

  // The rows shown so far in this order (any page) - the list without its page.
  const listKey = measureEventsUrl({
    ...filters,
    ordering,
    seed: ordering ? null : seed,
    page_size: pageSize,
  });
  const seen = useRef({ key: '', ids: new Set<number>() });
  // A saved review on the page's last row (all events): open the next row not yet shown once loaded.
  const nextOnLoad = useRef(false);
  const { data, loading, setData, reload } = useRequest<MeasureEventPage>(
    listUrl,
    {
      auth,
      transform: pageOf,
      onSuccess: (loaded) => {
        // Past the end (the list shrank): the server answered with its last page.
        if (page > loaded.pages) {
          update({ page: loaded.pages > 1 ? String(loaded.pages) : null });
        }
        if (seen.current.key !== listKey) {
          seen.current = { key: listKey, ids: new Set() };
        }
        const shownBefore = new Set(seen.current.ids);
        for (const row of loaded.elements) {
          seen.current.ids.add(row.id);
        }
        if (!nextOnLoad.current) {
          return;
        }
        // Rated events move back (fewer ratings first) and later ones move up
        // onto this page: the first row not shown yet, else on to the next page.
        const unseen = loaded.elements.find((row) => !shownBefore.has(row.id));
        if (unseen) {
          nextOnLoad.current = false;
          update({ event: String(unseen.id) });
        } else if (Math.min(page, loaded.pages) < loaded.pages) {
          update({ page: String(Math.min(page, loaded.pages) + 1) });
        } else {
          nextOnLoad.current = false;
          update({ event: null });
        }
      },
      onError: (error) => {
        nextOnLoad.current = false;
        showErrorBar(
          enqueueSnackbar,
          t('me_load_failed', { reason: errorReason(error) }),
        );
      },
    },
  );
  const rows = useMemo(() => data?.elements ?? [], [data]);
  const total = data?.count ?? 0;

  const { data: summary, reload: reloadSummary } =
    useRequest<MeasureEventSummary>(summaryUrl(otherFilters), {
      auth,
      transform: summaryOf,
      onError: (error) =>
        showErrorBar(
          enqueueSnackbar,
          t('me_summary_failed', { reason: errorReason(error) }),
        ),
    });

  // The training data of the leak model - reloaded with the summary (after every rating).
  const { data: training, reload: reloadTraining } = useRequest<unknown>(
    TRAINING_URL,
    { auth },
  );
  const reloadFigures = () => {
    void reloadSummary();
    void reloadTraining();
  };

  // Superusers: the rows ticked on this page (another page or filter starts empty).
  const [selected, setSelected] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [selectionUrl, setSelectionUrl] = useState(listUrl);
  if (selectionUrl !== listUrl) {
    setSelectionUrl(listUrl);
    setSelected(new Set());
  }
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const selection = useMemo(
    () =>
      isSuperuser
        ? {
            rowKey: (row: MeasureEventRow) => row.id,
            selected,
            onChange: setSelected,
            // A row click opens the event; only the checkbox selects.
            toggleOnRowClick: false,
          }
        : undefined,
    [isSuperuser, selected],
  );

  // A saved review: the row is updated. Once every sensor of the event is
  // rated by me (or on "next event" after a rating) it leaves the "not rated
  // by me" list and the detail goes on to the next row of the list as it is
  // ordered now - past the page's last row onto the next page.
  const handleReviewed = (saved: MeasureEventRow, done: boolean) => {
    if (done) {
      advance(saved);
      return;
    }
    // More sensors of the event to rate: the detail stays, the row stays in the list.
    reloadFigures();
    setData((previous) =>
      previous
        ? {
            ...previous,
            elements: previous.elements.map((row) =>
              row.id === saved.id ? saved : row,
            ),
          }
        : previous,
    );
  };

  // "Next event" in the detail: a rated event goes on like after its last
  // sensor, an unrated one is skipped - it stays in the list.
  const handleNext = (current: MeasureEventRow) => {
    if (current.reviewed_by_me) {
      advance(current);
      return;
    }
    const position = rows.findIndex((row) => row.id === current.id);
    const next = position >= 0 ? rows[position + 1] : undefined;
    if (next) {
      update({ event: String(next.id) });
    } else if (data && page < data.pages) {
      // The first row of the next page opens once it is loaded (onSuccess).
      nextOnLoad.current = true;
      update({ page: String(page + 1) });
    } else {
      update({ event: null });
    }
  };

  const advance = (saved: MeasureEventRow) => {
    const position = rows.findIndex((row) => row.id === saved.id);
    const next = position >= 0 ? rows[position + 1] : undefined;
    reloadFigures();
    if (mine === 'unreviewed') {
      setData((previous) =>
        previous
          ? {
              ...previous,
              count: Math.max(0, previous.count - 1),
              elements: previous.elements.filter((row) => row.id !== saved.id),
            }
          : previous,
      );
      if (next) {
        update({ event: String(next.id) });
      }
      // The server's page now starts one event later: read it again, so its
      // last rows (and paging on) skip nothing. Without a next row here the
      // row that moved up into the saved one's place opens.
      void reload().then((fresh) => {
        if (next || fresh === undefined) {
          return;
        }
        const moved = fresh.elements[Math.max(0, position)];
        update({ event: moved ? String(moved.id) : null });
      });
      return;
    }
    setData((previous) =>
      previous
        ? {
            ...previous,
            elements: previous.elements.map((row) =>
              row.id === saved.id ? saved : row,
            ),
          }
        : previous,
    );
    if (next) {
      update({ event: String(next.id) });
    } else {
      // Not straight to page + 1: every rating moved an event of this page
      // back, as many later ones moved up onto it (onSuccess picks the row).
      nextOnLoad.current = true;
      void reload();
    }
  };

  // A region marked on the chart (a manual event): it opens for rating.
  const handleMarked = (saved: MeasureEventRow) => {
    showSuccessBar(enqueueSnackbar, t('me_mark_saved'));
    update({ event: String(saved.id) });
    void reload();
    reloadFigures();
  };

  // ------------------------------------------------------------------ delete (superusers)

  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);

  const deleteFailed = (error: RequestError) =>
    showErrorBar(
      enqueueSnackbar,
      t('me_delete_failed', { reason: errorReason(error) }),
    );

  const askDeleteRows = (picked: MeasureEventRow[]) =>
    setPendingDelete({
      ids: picked.map((row) => row.id),
      count: picked.length,
      reviewed: picked.filter((row) => row.review_count > 0).length,
    });

  const askDeleteOne = (id: number) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (row) {
      askDeleteRows([row]);
      return;
    }
    // Opened by a link, not on this page: its rating count from the event.
    void axiosConfig.perform_get(
      auth,
      measureEventUrl(id),
      (response: { data?: { index?: MeasureEventRow } }) =>
        setPendingDelete({
          ids: [id],
          count: 1,
          reviewed: (response?.data?.index?.review_count ?? 0) > 0 ? 1 : 0,
        }),
      deleteFailed,
    );
  };

  // The count right before the dialog - the server deletes only if it still matches.
  const askDeleteMatching = () =>
    void axiosConfig.perform_get(
      auth,
      summaryUrl(filters),
      (response: { data?: unknown }) => {
        const current = summaryOf(response?.data);
        if (!current.total) {
          showInfoBar(enqueueSnackbar, t('me_delete_nothing'));
          return;
        }
        if (current.total > MAX_DELETE_MATCHING) {
          showInfoBar(
            enqueueSnackbar,
            t('me_delete_too_many', {
              count: current.total,
              max: MAX_DELETE_MATCHING,
            }),
          );
          return;
        }
        setPendingDelete({
          ids: null,
          count: current.total,
          reviewed: current.reviewed,
        });
      },
      deleteFailed,
    );

  const confirmDelete = () => {
    if (!pendingDelete) {
      return;
    }
    const { ids, count } = pendingDelete;
    const finished = () => {
      setDeleting(false);
      setPendingDelete(null);
      setSelected(new Set());
      void reload();
      reloadFigures();
    };
    setDeleting(true);
    void axiosConfig.perform_post(
      auth,
      ids ? BULK_DELETE_URL : deleteMatchingUrl(filters),
      ids ? { ids } : { confirm_count: count },
      (response: { data?: Partial<DeleteResult> }) => {
        showSuccessBar(
          enqueueSnackbar,
          t('me_deleted', {
            count: response?.data?.deleted ?? 0,
            reviewed: response?.data?.deleted_reviewed ?? 0,
          }),
        );
        // "All of the filters" may well have taken the opened event along.
        if (eventId !== null && (ids === null || ids.includes(eventId))) {
          update({ event: null });
        }
        finished();
      },
      (error: RequestError) => {
        const changed = error?.response?.data as
          | { count?: number; reviewed?: number }
          | undefined;
        finished();
        if (error?.response?.status === 409 && ids === null && changed?.count) {
          // Nothing deleted: the same question again with the server's numbers.
          showErrorBar(enqueueSnackbar, t('me_delete_stale'));
          setPendingDelete({
            ids: null,
            count: changed.count,
            reviewed: changed.reviewed ?? 0,
          });
        } else {
          deleteFailed(error);
        }
      },
    );
  };

  // ------------------------------------------------------------------ table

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
        cell: (row) => (
          <span {...ROW_CLICK}>
            <b {...ROW_CLICK}>{formatDate(row.onset_at)}</b>
            {row.origin === 'manual' && (
              <span
                {...ROW_CLICK}
                className="badge me-manual-badge"
                title={t('me_manual_title')}
                {...repeatedTestId('measure-events-manual', row.id)}
              >
                {t('me_manual')}
              </span>
            )}
          </span>
        ),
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
  const pieClass = EVENT_CLASSES.find((cls) => cls === predicted) ?? null;

  // Active filters the toolbar's controls do not show (the project comes from a link).
  const projectName = project
    ? rows.find((candidate) => String(candidate.project_id) === project)
        ?.location_name
    : null;
  const projectLabel = projectName ?? project;
  const searchIsProject =
    project !== null && /^\d+$/.test(q) && q !== project;
  const activeFilters: string[] = [
    ...(project ? [t('me_chip_project', { project: projectLabel })] : []),
    ...(pieClass ? [t(`me_class_${pieClass}`)] : []),
    ...(complete ? [complete === '1' ? t('me_complete') : t('me_incomplete')] : []),
    ...(origin ? [t(`me_origin_${origin}`)] : []),
    ...(mine === 'unreviewed' ? [t('me_mine_unreviewed')] : []),
    ...(q ? [`"${q}"`] : []),
  ];
  const resetFilters = () => {
    setSearchInput('');
    update({
      project: null,
      predicted: null,
      complete: null,
      origin: null,
      mine: 'all',
      q: null,
      page: null,
    });
  };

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
      {project && (
        <span className="me-chip" data-testid="measure-events-project-chip">
          <b>{t('me_chip_project', { project: projectLabel })}</b>
          <button
            type="button"
            className="me-chip-remove"
            aria-label={t('me_chip_remove')}
            title={t('me_chip_remove')}
            onClick={() => update({ project: null, page: null })}
            data-testid="measure-events-project-remove"
          >
            <X size={14} />
          </button>
        </span>
      )}
      {searchIsProject && (
        <span className="me-hint" data-testid="measure-events-project-hint">
          <BoldTrans
            i18nKey="me_search_in_project"
            values={{ project: projectLabel }}
          />
          <PillButton
            label={t('me_search_remove_project')}
            variant="ghost"
            onClick={() => update({ project: null, page: null })}
            testId="measure-events-hint-remove"
          />
        </span>
      )}
      <PillSelect
        label={t('me_filter_class')}
        options={classOptions}
        value={predicted ?? ALL}
        onChange={(value) =>
          update({ predicted: value === ALL ? null : value, page: null })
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
        onChange={(value) =>
          update({ mine: value === ALL ? 'all' : null, page: null })
        }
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
        onChange={(value) =>
          update({ complete: value === ALL ? null : value, page: null })
        }
        testId="measure-events-complete"
      />
      <PillSelect
        label={t('me_filter_origin')}
        options={[
          { value: ALL, label: t('me_origin_any') },
          { value: 'detected', label: t('me_origin_detected') },
          { value: 'manual', label: t('me_origin_manual') },
        ]}
        value={origin ?? ALL}
        onChange={(value) =>
          update({ origin: value === ALL ? null : value, page: null })
        }
        testId="measure-events-origin"
      />
      <PillButton
        label={t('me_order_random')}
        icon={<Shuffle size={12} />}
        active={!ordering}
        variant="ghost"
        onClick={() => {
          // A new seed: the server's order is fixed per user and seed.
          update({ ordering: null, seed: newSeed(), page: null });
          setRandomEpoch((epoch) => epoch + 1);
        }}
        testId="measure-events-random"
      />
      {isSuperuser && (
        <>
          <PillButton
            label={t('me_delete_selected', { count: selectedRows.length })}
            icon={<Trash size={12} />}
            variant="ghost"
            className="me-delete"
            disabled={!selectedRows.length}
            onClick={() => askDeleteRows(selectedRows)}
            testId="measure-events-delete-selected"
          />
          <PillButton
            label={t('me_delete_all', { count: total })}
            icon={<Trash size={12} />}
            variant="ghost"
            className="me-delete"
            disabled={!total}
            onClick={askDeleteMatching}
            testId="measure-events-delete-all"
          />
        </>
      )}
    </span>
  );

  return (
    <div className="staff-insights me-page" data-testid="page-measure-events">
      <PanelCard title={t('me_title')} testId="measure-events-header">
        <div className="staff-insights-subtitle">{t('me_subtitle')}</div>
        <MeasureEventsTraining stats={training} />
      </PanelCard>
      <div
        className={`me-layout${eventId !== null ? ' me-layout--detail' : ''}`}
      >
        <PanelCard
          title={t('me_list_title')}
          testId="measure-events-panel"
          foldable={false}
        >
          <MeasureEventsPie
            summary={summary}
            selected={pieClass}
            onSelect={(cls: EventClass | null) =>
              update({ predicted: cls, page: null })
            }
          />
          {loading && data === null ? (
            <Spinner size="sm" />
          ) : (
            <SearchableDataTable
              key={randomEpoch}
              columns={columns}
              data={rows}
              testId="measure-events"
              selection={selection}
              labels={{
                placeholder: t('me_filter_shown'),
                count: (shown: number, all: number) =>
                  t('me_count', { shown, total: all }),
                noMatches: t('me_no_matches'),
                selectAll: t('me_select_all'),
                selectRow: t('me_select_row'),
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
                    page: null,
                  });
                }
              }}
              defaultSortFieldId={sort.fieldId}
              defaultSortAsc={sort.asc}
              pagination
              paginationServer
              paginationTotalRows={total}
              paginationPerPage={pageSize}
              paginationDefaultPage={page}
              paginationPage={page}
              paginationRowsPerPageOptions={PAGE_SIZES}
              paginationComponentOptions={{
                rowsPerPageText: t('me_rows_per_page'),
                rangeSeparatorText: t('me_range_separator'),
              }}
              onChangePage={(next) => {
                if (next !== page) {
                  update({ page: next > 1 ? String(next) : null });
                }
              }}
              onChangeRowsPerPage={(size) =>
                update({
                  page_size:
                    size === DEFAULT_PAGE_SIZE ? null : String(size),
                  page: null,
                })
              }
              onRowClicked={(row) => update({ event: String(row.id) })}
              pointerOnHover
              mobileColumns={['onset', 'predicted', 'reviews']}
              columnWidthsKey="measure_events"
              noDataComponent={
                <div
                  className="progeo-table-empty"
                  data-testid="measure-events-empty"
                >
                  {activeFilters.length ? (
                    <>
                      <div>
                        {t('me_none_filtered')}{' '}
                        {activeFilters.map((label, index) => (
                          <span key={label}>
                            {index > 0 && ', '}
                            <b>{label}</b>
                          </span>
                        ))}
                      </div>
                      <PillButton
                        label={t('me_filters_reset')}
                        variant="ghost"
                        onClick={resetFilters}
                        testId="measure-events-reset"
                      />
                    </>
                  ) : (
                    t('me_none')
                  )}
                </div>
              }
            />
          )}
        </PanelCard>
        {eventId !== null && (
          <PanelCard
            title={t('me_detail_title')}
            testId="measure-events-detail"
            foldable={false}
            actions={
              isSuperuser && (
                <PillButton
                  label={t('me_delete_one')}
                  icon={<Trash size={12} />}
                  variant="ghost"
                  className="me-delete"
                  onClick={() => askDeleteOne(eventId)}
                  testId="measure-events-delete-one"
                />
              )
            }
          >
            <MeasureEventDetail
              key={eventId}
              id={eventId}
              onReviewed={handleReviewed}
              onNext={handleNext}
              onMarked={handleMarked}
            />
          </PanelCard>
        )}
      </div>
      <ConfirmDialog
        show={pendingDelete !== null}
        title={t('me_delete_title')}
        message={
          pendingDelete && (
            <>
              <div data-testid="measure-events-delete-count">
                <BoldTrans
                  i18nKey={
                    pendingDelete.ids
                      ? 'me_delete_message'
                      : 'me_delete_all_message'
                  }
                  values={{ count: pendingDelete.count }}
                />
              </div>
              {pendingDelete.reviewed > 0 ? (
                <div
                  className="me-delete-warning"
                  data-testid="measure-events-delete-reviewed"
                >
                  <BoldTrans
                    i18nKey="me_delete_reviewed"
                    values={{ reviewed: pendingDelete.reviewed }}
                  />
                </div>
              ) : (
                <div className="text-muted">
                  {t('me_delete_none_reviewed')}
                </div>
              )}
            </>
          )
        }
        confirmLabel={t('me_delete_confirm', {
          count: pendingDelete?.count ?? 0,
        })}
        cancelLabel={t('me_cancel')}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
        confirming={deleting}
        testId="measure-events-delete-dialog"
      />
    </div>
  );
};

export default MeasureEventsView;
