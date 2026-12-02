import { useState, type ReactNode } from 'react';
import { Spinner } from 'react-bootstrap';
import { Trash } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import { staffFlags } from '../access';
import MeasureEventDetail from './MeasureEventDetail';
import MeasureEventsPie from './MeasureEventsPie';
import { MeasureEventsTable } from './MeasureEventsTable';
import {
  MeasureEventsDeleteDialog,
  MeasureEventsEmpty,
  MeasureEventsToolbar,
} from './MeasureEventsViewParts';
import { EVENT_CLASSES, type EventClass } from './measureEvents';
import { activeFilterLabels, projectLabelOf } from './measureEventsViewState';
import type { useEventNavigation } from './useMeasureEventsList';
import { useMeasureEventsPage } from './useMeasureEventsPage';
import './StaffInsights.css';
import './MeasureEventsView.css';
import { MeasureEventsTraining } from './MeasureEventsTraining';

/** The opened event (?event=<id>) for rating - superusers may delete it. */
const DetailPanel = ({
  eventId,
  navigation,
  onDelete,
}: {
  eventId: number;
  navigation: ReturnType<typeof useEventNavigation>;
  onDelete: ((id: number) => void) | null;
}) => {
  const { t } = useTranslation();
  return (
    <PanelCard
      title={t('me_detail_title')}
      testId="measure-events-detail"
      foldable={false}
      actions={
        onDelete && (
          <PillButton
            label={t('me_delete_one')}
            icon={<Trash size={12} />}
            variant="ghost"
            className="me-delete"
            onClick={() => onDelete(eventId)}
            testId="measure-events-delete-one"
          />
        )
      }
    >
      <MeasureEventDetail
        key={eventId}
        id={eventId}
        onReviewed={navigation.handleReviewed}
        onNext={navigation.handleNext}
        onMarked={navigation.handleMarked}
      />
    </PanelCard>
  );
};

type ListPanelProps = {
  state: ReturnType<typeof useMeasureEventsPage>;
  /** The class the list is filtered to - its pie slice pulled out. */
  pieClass: EventClass | null;
  projectLabel: string | null | undefined;
  /** "Random" resets the table's sort indicator (a new key mounts it afresh). */
  randomEpoch: number;
  toolbar: ReactNode;
};

/** The pie of the filtered events by class and the list, page by page. */
const ListPanel = ({
  state,
  pieClass,
  projectLabel,
  randomEpoch,
  toolbar,
}: ListPanelProps) => {
  const { t } = useTranslation();
  const { params, update, list } = state;
  return (
    <PanelCard
      title={t('me_list_title')}
      testId="measure-events-panel"
      foldable={false}
    >
      <MeasureEventsPie
        summary={state.figures.summary}
        selected={pieClass}
        onSelect={(cls: EventClass | null) =>
          update({ predicted: cls, page: null })
        }
      />
      {list.loading && list.data === null ? (
        <Spinner size="sm" />
      ) : (
        <MeasureEventsTable
          key={randomEpoch}
          rows={list.rows}
          total={list.total}
          params={params}
          update={update}
          selection={state.selection}
          toolbar={toolbar}
          empty={
            <MeasureEventsEmpty
              activeFilters={activeFilterLabels(
                t,
                params,
                projectLabel,
                pieClass,
              )}
              onReset={state.resetFilters}
            />
          }
        />
      )}
    </PanelCard>
  );
};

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
  // "Random" resets the table's sort indicator (it is only set when the table mounts).
  const [randomEpoch, setRandomEpoch] = useState(0);
  const state = useMeasureEventsPage(isSuperuser);
  const { params, update, list, navigation, deletion } = state;
  const { project, predicted, eventId } = params;

  const pieClass = EVENT_CLASSES.find((cls) => cls === predicted) ?? null;
  // Active filters the toolbar's controls do not show (the project comes from a link).
  const projectLabel = projectLabelOf(project, list.rows);

  const toolbar = (
    <MeasureEventsToolbar
      params={params}
      update={update}
      search={{ value: state.searchInput, onChange: state.setSearchInput }}
      projectLabel={projectLabel}
      busy={list.loading && list.data !== null}
      onRandom={() => setRandomEpoch((epoch) => epoch + 1)}
      deleteButtons={state.deleteButtons}
    />
  );

  return (
    <div className="staff-insights me-page" data-testid="page-measure-events">
      <PanelCard title={t('me_title')} testId="measure-events-header">
        <div className="staff-insights-subtitle">{t('me_subtitle')}</div>
        <MeasureEventsTraining stats={state.figures.training} />
      </PanelCard>
      <div
        className={`me-layout${eventId !== null ? ' me-layout--detail' : ''}`}
      >
        <ListPanel
          state={state}
          pieClass={pieClass}
          projectLabel={projectLabel}
          randomEpoch={randomEpoch}
          toolbar={toolbar}
        />
        {eventId !== null && (
          <DetailPanel
            eventId={eventId}
            navigation={navigation}
            onDelete={isSuperuser ? deletion.askDeleteOne : null}
          />
        )}
      </div>
      <MeasureEventsDeleteDialog
        pending={deletion.pendingDelete}
        deleting={deletion.deleting}
        onConfirm={deletion.confirmDelete}
        onCancel={deletion.cancelDelete}
      />
    </div>
  );
};

export default MeasureEventsView;
