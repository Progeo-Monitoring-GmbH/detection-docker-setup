/**
 * The parts of /staff/measure-events/ (MeasureEventsView) around its list:
 * the toolbar with the filters, the empty list naming its filters, and the
 * superusers' delete dialog.
 */
import { Spinner } from 'react-bootstrap';
import { Shuffle, Trash, X } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import BoldTrans from '../../components/ui/kit/BoldTrans';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import PillButton from '../../components/ui/kit/PillButton';
import PillSelect from '../../components/ui/kit/PillSelect';
import { EventClassGuide } from './EventClassHelp';
import { EVENT_CLASSES, newSeed } from './measureEvents';
import {
  ALL,
  searchIsProject,
  type ListParams,
  type PendingDelete,
} from './measureEventsViewState';
import type { UpdateParams } from './useMeasureEventsList';

type ProjectFilterProps = {
  project: string | null;
  q: string;
  /** The project's location name if a row shows it, else its number. */
  projectLabel: string | null | undefined;
  update: UpdateParams;
};

/** The project filter of a link as a chip - and a hint when a number searched for is another project. */
const ProjectFilter = ({
  project,
  q,
  projectLabel,
  update,
}: ProjectFilterProps) => {
  const { t } = useTranslation();
  const removeProject = () => update({ project: null, page: null });
  return (
    <>
      {project && (
        <span className="me-chip" data-testid="measure-events-project-chip">
          <b>{t('me_chip_project', { project: projectLabel })}</b>
          <button
            type="button"
            className="me-chip-remove"
            aria-label={t('me_chip_remove')}
            title={t('me_chip_remove')}
            onClick={removeProject}
            data-testid="measure-events-project-remove"
          >
            <X size={14} />
          </button>
        </span>
      )}
      {searchIsProject(project, q) && (
        <span className="me-hint" data-testid="measure-events-project-hint">
          <BoldTrans
            i18nKey="me_search_in_project"
            values={{ project: projectLabel }}
          />
          <PillButton
            label={t('me_search_remove_project')}
            variant="ghost"
            onClick={removeProject}
            testId="measure-events-hint-remove"
          />
        </span>
      )}
    </>
  );
};

/** A select's value: "all" for null, and back. */
const orAll = (value: string | null) => value ?? ALL;
const unlessAll = (value: string) => (value === ALL ? null : value);

/** The options of the class, "mine", complete and origin filters. */
const classOptions = (t: TFunction) => [
  { value: ALL, label: t('me_filter_all_classes') },
  ...EVENT_CLASSES.map((cls) => ({
    value: cls,
    label: t(`me_class_${cls}`),
  })),
];

const mineOptions = (t: TFunction) => [
  { value: 'unreviewed', label: t('me_mine_unreviewed') },
  { value: ALL, label: t('me_mine_all') },
];

const completeOptions = (t: TFunction) => [
  { value: ALL, label: t('me_complete_any') },
  { value: '1', label: t('me_complete') },
  { value: '0', label: t('me_incomplete') },
];

const originOptions = (t: TFunction) => [
  { value: ALL, label: t('me_origin_any') },
  { value: 'detected', label: t('me_origin_detected') },
  { value: 'manual', label: t('me_origin_manual') },
  { value: 'heatmap', label: t('me_origin_heatmap') },
];

type FilterSelectsProps = {
  params: ListParams;
  update: UpdateParams;
  /** A new random order (the table's sort indicator resets). */
  onRandom: () => void;
};

/** The random order - active while no column sorts. */
const RandomOrderButton = ({
  ordering,
  update,
  onRandom,
}: Pick<FilterSelectsProps, 'update' | 'onRandom'> & {
  ordering: string | null;
}) => {
  const { t } = useTranslation();
  const random = () => {
    // A new seed: the server's order is fixed per user and seed.
    update({ ordering: null, seed: newSeed(), page: null });
    onRandom();
  };
  return (
    <PillButton
      label={t('me_order_random')}
      icon={<Shuffle size={12} />}
      active={!ordering}
      variant="ghost"
      onClick={random}
      testId="measure-events-random"
    />
  );
};

/** The class, "mine", complete and origin filters, and the random order. */
const FilterSelects = ({
  params: { predicted, mine, complete, origin, ordering },
  update,
  onRandom,
}: FilterSelectsProps) => {
  const { t } = useTranslation();
  return (
    <>
      <PillSelect
        label={t('me_filter_class')}
        options={classOptions(t)}
        value={orAll(predicted)}
        onChange={(value) =>
          update({ predicted: unlessAll(value), page: null })
        }
        testId="measure-events-predicted"
      />
      {/* What a "Kasten", a "Sprung" ... is: every class with an example. */}
      <EventClassGuide testId="measure-events-class-guide" />
      <PillSelect
        label={t('me_filter_mine')}
        options={mineOptions(t)}
        value={mine}
        onChange={(value) =>
          update({ mine: value === ALL ? 'all' : null, page: null })
        }
        testId="measure-events-mine"
      />
      <PillSelect
        label={t('me_filter_complete')}
        options={completeOptions(t)}
        value={orAll(complete)}
        onChange={(value) => update({ complete: unlessAll(value), page: null })}
        testId="measure-events-complete"
      />
      <PillSelect
        label={t('me_filter_origin')}
        options={originOptions(t)}
        value={orAll(origin)}
        onChange={(value) => update({ origin: unlessAll(value), page: null })}
        testId="measure-events-origin"
      />
      <RandomOrderButton
        ordering={ordering}
        update={update}
        onRandom={onRandom}
      />
    </>
  );
};

type DeleteButtonsProps = {
  /** The ticked rows. */
  selectedCount: number;
  /** All events of the filters. */
  total: number;
  onDeleteSelected: () => void;
  onDeleteAll: () => void;
};

/** Superusers: delete the ticked rows or all events of the filters. */
const DeleteButtons = ({
  selectedCount,
  total,
  onDeleteSelected,
  onDeleteAll,
}: DeleteButtonsProps) => {
  const { t } = useTranslation();
  return (
    <>
      <PillButton
        label={t('me_delete_selected', { count: selectedCount })}
        icon={<Trash size={12} />}
        variant="ghost"
        className="me-delete"
        disabled={!selectedCount}
        onClick={onDeleteSelected}
        testId="measure-events-delete-selected"
      />
      <PillButton
        label={t('me_delete_all', { count: total })}
        icon={<Trash size={12} />}
        variant="ghost"
        className="me-delete"
        disabled={!total}
        onClick={onDeleteAll}
        testId="measure-events-delete-all"
      />
    </>
  );
};

type MeasureEventsToolbarProps = {
  params: ListParams;
  update: UpdateParams;
  /** The search box: its text before it reaches the URL. */
  search: { value: string; onChange: (value: string) => void };
  projectLabel: string | null | undefined;
  /** Another page or filter loads behind the rows shown. */
  busy: boolean;
  onRandom: () => void;
  /** Superusers only. */
  deleteButtons: DeleteButtonsProps | null;
};

/** The server search, the filters, the random order and the superusers' deletes. */
export const MeasureEventsToolbar = ({
  params,
  update,
  search,
  projectLabel,
  busy,
  onRandom,
  deleteButtons,
}: MeasureEventsToolbarProps) => {
  const { t } = useTranslation();
  return (
    <span className="me-filters">
      {busy && (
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
        value={search.value}
        placeholder={t('me_search')}
        aria-label={t('me_search')}
        onChange={(event) => search.onChange(event.target.value)}
        data-testid="measure-events-server-search"
      />
      <ProjectFilter
        project={params.project}
        q={params.q}
        projectLabel={projectLabel}
        update={update}
      />
      <FilterSelects params={params} update={update} onRandom={onRandom} />
      {deleteButtons && <DeleteButtons {...deleteButtons} />}
    </span>
  );
};

/** No events: the active filters by name, with a reset - or plainly none. */
export const MeasureEventsEmpty = ({
  activeFilters,
  onReset,
}: {
  activeFilters: string[];
  onReset: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="progeo-table-empty" data-testid="measure-events-empty">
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
            onClick={onReset}
            testId="measure-events-reset"
          />
        </>
      ) : (
        t('me_none')
      )}
    </div>
  );
};

/** What a delete takes: how many events, how many of them rated. */
const DeleteMessage = ({ pending }: { pending: PendingDelete }) => {
  const { t } = useTranslation();
  return (
    <>
      <div data-testid="measure-events-delete-count">
        <BoldTrans
          i18nKey={pending.ids ? 'me_delete_message' : 'me_delete_all_message'}
          values={{ count: pending.count }}
        />
      </div>
      {pending.reviewed > 0 ? (
        <div
          className="me-delete-warning"
          data-testid="measure-events-delete-reviewed"
        >
          <BoldTrans
            i18nKey="me_delete_reviewed"
            values={{ reviewed: pending.reviewed }}
          />
        </div>
      ) : (
        <div className="text-muted">{t('me_delete_none_reviewed')}</div>
      )}
    </>
  );
};

/** Superusers: the delete waiting for its confirmation. */
export const MeasureEventsDeleteDialog = ({
  pending,
  deleting,
  onConfirm,
  onCancel,
}: {
  pending: PendingDelete | null;
  deleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      show={pending !== null}
      title={t('me_delete_title')}
      message={pending && <DeleteMessage pending={pending} />}
      confirmLabel={t('me_delete_confirm', { count: pending?.count ?? 0 })}
      cancelLabel={t('me_cancel')}
      onConfirm={onConfirm}
      onCancel={onCancel}
      confirming={deleting}
      testId="measure-events-delete-dialog"
    />
  );
};
