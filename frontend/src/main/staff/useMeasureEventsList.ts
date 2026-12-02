/**
 * The state of /staff/measure-events/ (MeasureEventsView): the filters in the
 * URL, the list page by page, the pie's and the training's figures, the
 * superusers' row selection and the steps through the list after a rating.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import { useRequest } from '../../hooks/useRequest';
import {
  errorReason,
  showErrorBar,
  showSuccessBar,
} from '../../components/ui/Snackbar.jsx';
import {
  summaryUrl,
  TRAINING_URL,
  type MeasureEventPage,
  type MeasureEventRow,
  type MeasureEventSummary,
} from './measureEvents';
import {
  dropRow,
  nextOnLoadStep,
  pageOf,
  readListParams,
  replaceRow,
  rowAfter,
  summaryOf,
  withChanges,
  withSearch,
  type ListParams,
  type ListRequests,
} from './measureEventsViewState';

const SEARCH_DEBOUNCE_MS = 300;

/** Changes the URL's query (null or '': removed). */
export type UpdateParams = (changes: Record<string, string | null>) => void;

/**
 * The filters and the page - they live in the URL, so a view can be linked -
 * and the search box, which reaches the URL (and so the server) 300 ms after
 * the last key.
 */
export const useListParams = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const params = readListParams(searchParams);
  const { q } = params;
  const update: UpdateParams = (changes) =>
    setSearchParams((previous) => withChanges(previous, changes), {
      replace: true,
    });

  const [searchInput, setSearchInput] = useState(q);
  useEffect(() => {
    if (searchInput === q) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setSearchParams((previous) => withSearch(previous, searchInput), {
        replace: true,
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, q, setSearchParams]);

  return { params, update, searchInput, setSearchInput };
};

/**
 * The page of the list. It remembers the rows shown so far in this order (any
 * page), so after a rating the next row not shown yet can open once a page
 * is loaded (wantNextOnLoad).
 */
export const useEventList = (
  page: number,
  { listUrl, listKey }: ListRequests,
  update: UpdateParams,
) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const seen = useRef({ key: '', ids: new Set<number>() });
  // A saved review on the page's last row (all events): open the next row not yet shown once loaded.
  const nextOnLoad = useRef(false);
  const request = useRequest<MeasureEventPage>(listUrl, {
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
      const step = nextOnLoadStep(loaded, shownBefore, page);
      if (step.done) {
        nextOnLoad.current = false;
      }
      update(step.changes);
    },
    onError: (error) => {
      nextOnLoad.current = false;
      showErrorBar(
        enqueueSnackbar,
        t('me_load_failed', { reason: errorReason(error) }),
      );
    },
  });
  const { data } = request;
  const rows = useMemo(() => data?.elements ?? [], [data]);
  const wantNextOnLoad = () => {
    nextOnLoad.current = true;
  };
  return { ...request, rows, total: data?.count ?? 0, wantNextOnLoad };
};
type EventList = ReturnType<typeof useEventList>;

/** The pie's summary (the filters without the class) and the training data of the leak model. */
export const useFigures = (otherFilters: ListRequests['otherFilters']) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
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
  return { summary, training, reloadFigures };
};

/** Superusers: the rows ticked on this page (another page or filter starts empty). */
export const useRowSelection = (listUrl: string, enabled: boolean) => {
  const [selected, setSelected] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [selectionUrl, setSelectionUrl] = useState(listUrl);
  if (selectionUrl !== listUrl) {
    setSelectionUrl(listUrl);
    setSelected(new Set());
  }
  const selection = useMemo(
    () =>
      enabled
        ? {
            rowKey: (row: MeasureEventRow) => row.id,
            selected,
            onChange: setSelected,
            // A row click opens the event; only the checkbox selects.
            toggleOnRowClick: false,
          }
        : undefined,
    [enabled, selected],
  );
  const clearSelection = () => setSelected(new Set());
  return { selected, selection, clearSelection };
};

/**
 * A rated event's row: it leaves the "not rated by me" list, else it stays,
 * updated - the next row of the list opens (past the page's last row onto
 * the next page).
 */
const useAdvance = (
  { rows, setData, reload, wantNextOnLoad }: EventList,
  mine: ListParams['mine'],
  update: UpdateParams,
  reloadFigures: () => void,
) => {
  // Not rated by me any more: the row leaves the list.
  const leave = (saved: MeasureEventRow) => {
    const { position, next } = rowAfter(rows, saved.id);
    setData(dropRow(saved));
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
  };

  // All events: the row stays, updated.
  const stay = (saved: MeasureEventRow) => {
    const { next } = rowAfter(rows, saved.id);
    setData(replaceRow(saved));
    if (next) {
      update({ event: String(next.id) });
    } else {
      // Not straight to page + 1: every rating moved an event of this page
      // back, as many later ones moved up onto it (onSuccess picks the row).
      wantNextOnLoad();
      void reload();
    }
  };

  const advance = (saved: MeasureEventRow) => {
    reloadFigures();
    if (mine === 'unreviewed') {
      leave(saved);
    } else {
      stay(saved);
    }
  };

  return advance;
};

/**
 * Where the detail goes after a rating, "next event" or a marked region. A
 * saved review updates the row. Once every sensor of the event is rated by me
 * (or on "next event" after a rating) it leaves the "not rated by me" list
 * and the detail goes on to the next row of the list as it is ordered now -
 * past the page's last row onto the next page.
 */
export const useEventNavigation = (
  list: EventList,
  { page, mine }: ListParams,
  update: UpdateParams,
  reloadFigures: () => void,
) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const { rows, data, setData, reload, wantNextOnLoad } = list;
  const advance = useAdvance(list, mine, update, reloadFigures);

  const handleReviewed = (saved: MeasureEventRow, done: boolean) => {
    if (done) {
      advance(saved);
      return;
    }
    // More sensors of the event to rate: the detail stays, the row stays in the list.
    reloadFigures();
    setData(replaceRow(saved));
  };

  // "Next event" in the detail: a rated event goes on like after its last
  // sensor, an unrated one is skipped - it stays in the list.
  const handleNext = (current: MeasureEventRow) => {
    if (current.reviewed_by_me) {
      advance(current);
      return;
    }
    const { next } = rowAfter(rows, current.id);
    if (next) {
      update({ event: String(next.id) });
    } else if (data && page < data.pages) {
      // The first row of the next page opens once it is loaded (onSuccess).
      wantNextOnLoad();
      update({ page: String(page + 1) });
    } else {
      update({ event: null });
    }
  };

  // A region marked on the chart (a manual event): it opens for rating.
  const handleMarked = (saved: MeasureEventRow) => {
    showSuccessBar(enqueueSnackbar, t('me_mark_saved'));
    update({ event: String(saved.id) });
    void reload();
    reloadFigures();
  };

  return { handleReviewed, handleNext, handleMarked };
};
