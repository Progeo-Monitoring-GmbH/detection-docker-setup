import { useCallback, useEffect, useState } from 'react';
import { Button, ButtonGroup, Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { repeatedTestId } from '../testIds';
import { FLOW_URL, type FlowAnswer } from './alarmFlow';
import StaffNotificationFeed from './StaffNotificationFeed';
import StaffNotificationGantt from './StaffNotificationGantt';
import StaffNotificationLoadPlot from './StaffNotificationLoadPlot';
import {
  ACTIVITY_URL,
  filterByKind,
  plannedEntries,
  type ActivityAnswer,
  type CaseKindFilter,
  type GanttRange,
} from './staffTimeline';
import './StaffNotificationTimeline.css';

/** The open cases with their stages (timeline) and the protocol + load (activity) - again with every `reload`. */
const useTimelineData = (reload: number) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [flow, setFlow] = useState<FlowAnswer | null>(null);
  const [activity, setActivity] = useState<ActivityAnswer | null>(null);
  const [failed, setFailed] = useState(false);

  const fetchAll = useCallback(() => {
    const fail = (error: unknown) => {
      setFailed(true);
      showRequestError(enqueueSnackbar, t('staff_timeline_load_error'), error);
    };
    void axiosConfig.perform_get(auth, FLOW_URL, (result) => setFlow(result?.data as FlowAnswer), fail);
    void axiosConfig.perform_get(auth, ACTIVITY_URL, (result) => setActivity(result?.data as ActivityAnswer), fail);
  }, [auth, enqueueSnackbar, t]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll, reload]);

  return { flow, activity, failed };
};

/**
 * The "Zeitstrahl" view of the staff notifications: on top how many cases
 * were open over the last days (load plot), then every open case as a
 * Gantt row with its sent and planned stages, then the protocol of all
 * cases by day with the next send runs. Offline / alarm filters the Gantt
 * and the protocol. `onOpenCase` opens a case like a click in the list.
 */
const StaffNotificationTimeline = ({ reload, onOpenCase }: { reload: number; onOpenCase: (id: number) => void }) => {
  const { t } = useTranslation();
  const { flow, activity, failed } = useTimelineData(reload);
  const [kind, setKind] = useState<CaseKindFilter>('');
  const [range, setRange] = useState<GanttRange>('3d');

  if (!flow || !activity) {
    return failed ? (
      <div className="text-danger py-3">{t('staff_timeline_load_error')}</div>
    ) : (
      <div className="d-flex align-items-center gap-2 text-muted py-4" data-testid="staff-timeline-loading">
        <Spinner size="sm" animation="border" />
        {t('staff_timeline_loading')}
      </div>
    );
  }

  // The server's clock: the time both answers were made for.
  const now = Date.parse(activity.now);
  const cases = filterByKind(flow.cases, kind);
  return (
    <div className="staff-timeline" data-testid="staff-timeline">
      <StaffNotificationLoadPlot activity={activity} />

      <div className="staff-timeline-kinds">
        <ButtonGroup size="sm" aria-label={t('staff_notifications_col_kind')}>
          {(['', 'offline', 'alarm'] as CaseKindFilter[]).map((key) => (
            <Button
              key={key || 'all'}
              variant="outline-secondary"
              active={key === kind}
              onClick={() => setKind(key)}
              {...repeatedTestId('staff-timeline-kind', key || 'all')}
            >
              {key ? t(`notification_kind_${key}`) : t('staff_notifications_kind_all')}
            </Button>
          ))}
        </ButtonGroup>
        {flow.total != null && flow.total > flow.cases.length && (
          <span className="staff-timeline-note">
            {t('flow_truncated', {
              shown: flow.cases.length,
              total: flow.total,
            })}
          </span>
        )}
      </div>

      <StaffNotificationGantt
        cases={cases}
        activity={activity}
        now={now}
        range={range}
        onRange={setRange}
        onOpenCase={onOpenCase}
      />
      <StaffNotificationFeed
        events={filterByKind(activity.events, kind)}
        planned={plannedEntries(cases)}
        activity={activity}
        now={now}
        onOpenCase={onOpenCase}
      />
    </div>
  );
};

export default StaffNotificationTimeline;
