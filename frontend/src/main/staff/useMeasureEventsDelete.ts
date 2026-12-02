/**
 * Superusers delete measure events on /staff/measure-events/ (MeasureEventsView):
 * selected rows, the opened one or all of the filters - each after a dialog
 * with how many (and how many rated) events go.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import type { RequestError } from '../../hooks/useRequest';
import {
  errorReason,
  showErrorBar,
  showInfoBar,
  showSuccessBar,
} from '../../components/ui/Snackbar.jsx';
import {
  BULK_DELETE_URL,
  deleteMatchingUrl,
  MAX_DELETE_MATCHING,
  measureEventUrl,
  summaryUrl,
  type DeleteResult,
  type MeasureEventRow,
} from './measureEvents';
import {
  deletesOpened,
  matchingDelete,
  rowsDelete,
  staleDelete,
  summaryOf,
  type ListRequests,
  type PendingDelete,
} from './measureEventsViewState';
import type { UpdateParams } from './useMeasureEventsList';

type DeleteContext = {
  /** The rows of the page. */
  rows: MeasureEventRow[];
  /** All events of these filters for "delete all". */
  filters: ListRequests['filters'];
  /** The opened event - closed when the delete took it along. */
  eventId: number | null;
  update: UpdateParams;
  /** After a delete (or its failure): reload the list and the figures. */
  onFinished: () => void;
};

type SetPending = (pending: PendingDelete | null) => void;

/** The error bar of a failed delete (or of the count before it). */
const useDeleteFailedBar = () => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  return (error: RequestError) =>
    showErrorBar(
      enqueueSnackbar,
      t('me_delete_failed', { reason: errorReason(error) }),
    );
};

/** The questions before a delete: the ticked rows, one event, or all of the filters. */
const useDeleteQuestions = (
  { rows, filters }: Pick<DeleteContext, 'rows' | 'filters'>,
  setPendingDelete: SetPending,
) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const deleteFailed = useDeleteFailedBar();

  const askDeleteRows = (picked: MeasureEventRow[]) =>
    setPendingDelete(rowsDelete(picked));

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
        const pending = matchingDelete(current, MAX_DELETE_MATCHING);
        if (pending === 'nothing') {
          showInfoBar(enqueueSnackbar, t('me_delete_nothing'));
        } else if (pending === 'too_many') {
          showInfoBar(
            enqueueSnackbar,
            t('me_delete_too_many', {
              count: current.total,
              max: MAX_DELETE_MATCHING,
            }),
          );
        } else {
          setPendingDelete(pending);
        }
      },
      deleteFailed,
    );

  return { askDeleteRows, askDeleteOne, askDeleteMatching };
};

type OutcomeArgs = Pick<DeleteContext, 'eventId' | 'update' | 'onFinished'> & {
  setPendingDelete: SetPending;
  setDeleting: (deleting: boolean) => void;
};

/** After a delete: the counts (the opened event closes if it went along) - or, stale, the question again. */
const useDeleteOutcome = ({
  eventId,
  update,
  onFinished,
  setPendingDelete,
  setDeleting,
}: OutcomeArgs) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const deleteFailed = useDeleteFailedBar();

  const finished = () => {
    setDeleting(false);
    setPendingDelete(null);
    onFinished();
  };

  const deleted = (
    ids: number[] | null,
    response: { data?: Partial<DeleteResult> },
  ) => {
    showSuccessBar(
      enqueueSnackbar,
      t('me_deleted', {
        count: response?.data?.deleted ?? 0,
        reviewed: response?.data?.deleted_reviewed ?? 0,
      }),
    );
    if (deletesOpened(eventId, ids)) {
      update({ event: null });
    }
    finished();
  };

  const failed = (ids: number[] | null, error: RequestError) => {
    const stale = staleDelete(error, ids);
    finished();
    if (stale) {
      // Nothing deleted: the same question again with the server's numbers.
      showErrorBar(enqueueSnackbar, t('me_delete_stale'));
      setPendingDelete(stale);
    } else {
      deleteFailed(error);
    }
  };

  return { deleted, failed };
};

export const useMeasureEventsDelete = (context: DeleteContext) => {
  const auth = useAuth();
  const { filters } = context;
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);
  const questions = useDeleteQuestions(context, setPendingDelete);
  const { deleted, failed } = useDeleteOutcome({
    ...context,
    setPendingDelete,
    setDeleting,
  });

  const confirmDelete = () => {
    if (!pendingDelete) {
      return;
    }
    const { ids, count } = pendingDelete;
    setDeleting(true);
    void axiosConfig.perform_post(
      auth,
      ids ? BULK_DELETE_URL : deleteMatchingUrl(filters),
      ids ? { ids } : { confirm_count: count },
      (response: { data?: Partial<DeleteResult> }) => deleted(ids, response),
      (error: RequestError) => failed(ids, error),
    );
  };

  return {
    pendingDelete,
    deleting,
    ...questions,
    confirmDelete,
    cancelDelete: () => setPendingDelete(null),
  };
};
