/**
 * All state of /staff/measure-events/ (MeasureEventsView) in one place: the
 * filters in the URL, the list with its figures, where the detail goes after
 * a rating and - superusers only - the row selection and the deletes.
 */
import { listRequests } from './measureEventsViewState';
import { useMeasureEventsDelete } from './useMeasureEventsDelete';
import {
  useEventList,
  useEventNavigation,
  useFigures,
  useListParams,
  useRowSelection,
} from './useMeasureEventsList';

export const useMeasureEventsPage = (isSuperuser: boolean) => {
  const listParams = useListParams();
  const { params, update } = listParams;
  const requests = listRequests(params);
  const list = useEventList(params.page, requests, update);
  const figures = useFigures(requests.otherFilters);
  const { selected, selection, clearSelection } = useRowSelection(
    requests.listUrl,
    isSuperuser,
  );
  const navigation = useEventNavigation(
    list,
    params,
    update,
    figures.reloadFigures,
  );
  const deletion = useMeasureEventsDelete({
    rows: list.rows,
    filters: requests.filters,
    eventId: params.eventId,
    update,
    onFinished: () => {
      clearSelection();
      void list.reload();
      figures.reloadFigures();
    },
  });
  const selectedRows = list.rows.filter((row) => selected.has(row.id));
  // Superusers: the toolbar's deletes (the ticked rows, all of the filters).
  const deleteButtons = isSuperuser
    ? {
        selectedCount: selectedRows.length,
        total: list.total,
        onDeleteSelected: () => deletion.askDeleteRows(selectedRows),
        onDeleteAll: deletion.askDeleteMatching,
      }
    : null;
  const resetFilters = () => {
    listParams.setSearchInput('');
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
  return {
    ...listParams,
    resetFilters,
    list,
    figures,
    selection,
    navigation,
    deletion,
    deleteButtons,
  };
};
