import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PanelCard from '../components/ui/kit/PanelCard';
import {
  splitResolved,
  toggledSet,
  type VerdachtsstelleCluster,
} from './locationStatusData';
import './VerdachtsstellenPanel.css';
import VerdachtsstelleRow from './VerdachtsstellenPanelRow';

type VerdachtsstellenPanelProps = {
  clusters: VerdachtsstelleCluster[];
  /** No permission to see the location's alarms. */
  denied: boolean;
  sensorLabel: (sensorId: number) => string;
  /** Position of a sensor in meters (calibrated Lageplan only). */
  metersOf: (sensorId: number) => [number, number] | null;
  /** The sensor is switched off (disabledSensors.ts): its row is gray. */
  disabledOf?: (sensorId: number) => boolean;
  acknowledging: Set<string>;
  onAcknowledge: (cluster: VerdachtsstelleCluster) => void;
  /** Demo view: no write actions. */
  readOnly: boolean;
  /** Resolved ones stay in the list, no "Resolved (n)" section (mx systems -
   * a dry spell resolves an alarm, not the leak). */
  keepResolved?: boolean;
  /** Right of the title (the staff's Berechnet / Je Sensor switch). */
  headerActions?: ReactNode;
  /** Sets the plan's time slider to a moment (ISO-8601) - the first detection. */
  onShowMoment?: (at: string) => void;
  /** The Verdachtsstelle pointed out (its id - its lane on the frame slider
   * hovered) - a highlight border; hovering a row reports its id. */
  highlightedId?: string | null;
  onClusterHover?: (id: string | null) => void;
};

/** The Verdachtsstellen (suspected leaks) of the location, each expandable
 * to its alarm history and acknowledgement. Resolved ones are not in the
 * default view: they wait in a collapsed "Resolved (n)" section - except
 * with keepResolved (mx systems). */
const VerdachtsstellenPanel = (props: VerdachtsstellenPanelProps) => {
  const { sensorLabel, onAcknowledge, headerActions } = props;
  const { t } = useTranslation();
  // The cluster whose pending alarms wait for the confirmation to be acknowledged.
  const [ackTarget, setAckTarget] = useState<VerdachtsstelleCluster | null>(
    null,
  );

  return (
    <PanelCard
      testId="verdachtsstellen"
      title={t('status_verdachtsstellen_title')}
      actions={headerActions}
    >
      <VerdachtsstellenBody {...props} onAskAcknowledge={setAckTarget} />
      <ConfirmDialog
        testId="verdachtsstelle-acknowledge-dialog"
        show={ackTarget !== null}
        title={t('acknowledge_alarms_title')}
        message={t('acknowledge_alarms_verdachtsstelle_message', {
          count: ackTarget?.pending_ack_alarm_ids.length ?? 0,
          sensor: ackTarget ? sensorLabel(ackTarget.sensor_id) : '',
        })}
        confirmLabel={t('ui_quittieren')}
        cancelLabel={t('acknowledge_alarms_cancel')}
        danger={false}
        onCancel={() => setAckTarget(null)}
        onConfirm={() => {
          if (ackTarget) {
            onAcknowledge(ackTarget);
          }
          setAckTarget(null);
        }}
      />
    </PanelCard>
  );
};

type BodyProps = VerdachtsstellenPanelProps & {
  onAskAcknowledge: (cluster: VerdachtsstelleCluster) => void;
};

/** Denied, or the open Verdachtsstellen (or "none") and the resolved section. */
const VerdachtsstellenBody = (props: BodyProps) => {
  const { clusters, denied, keepResolved = false } = props;
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showResolved, setShowResolved] = useState(false);
  const { open, resolved } = splitResolved(clusters, keepResolved);

  const list = (clusterList: VerdachtsstelleCluster[], testId: string) => (
    <ClusterList
      {...props}
      list={clusterList}
      testId={testId}
      expanded={expanded}
      onToggle={(id) => setExpanded((prev) => toggledSet(prev, id))}
    />
  );

  if (denied) {
    return (
      <div
        className="verdachtsstellen-denied"
        data-testid="verdachtsstellen-denied"
      >
        {t('status_no_measurement_access')}
      </div>
    );
  }
  return (
    <>
      {open.length === 0 ? (
        <div
          className="verdachtsstellen-empty"
          data-testid="verdachtsstellen-empty"
        >
          {t('status_verdachtsstellen_empty')}
        </div>
      ) : (
        list(open, 'verdachtsstellen-list')
      )}
      {resolved.length > 0 && (
        <ResolvedSection
          count={resolved.length}
          shown={showResolved}
          onToggle={() => setShowResolved((shown) => !shown)}
        >
          {list(resolved, 'verdachtsstellen-resolved-list')}
        </ResolvedSection>
      )}
    </>
  );
};

/** A list of Verdachtsstellen rows (the open ones, or the resolved ones). */
const ClusterList = ({
  list,
  testId,
  expanded,
  onToggle,
  onAskAcknowledge,
  sensorLabel,
  metersOf,
  disabledOf,
  acknowledging,
  readOnly,
  onShowMoment,
  highlightedId = null,
  onClusterHover,
}: BodyProps & {
  list: VerdachtsstelleCluster[];
  testId: string;
  expanded: Set<string>;
  onToggle: (id: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="verdachtsstellen-list" data-testid={testId}>
      {list.map((cluster) => (
        <VerdachtsstelleRow
          key={cluster.id}
          cluster={cluster}
          label={sensorLabel(cluster.sensor_id)}
          meters={metersOf(cluster.sensor_id)}
          disabled={disabledOf?.(cluster.sensor_id) ?? false}
          expanded={expanded.has(cluster.id)}
          onToggle={() => onToggle(cluster.id)}
          onAcknowledge={() => onAskAcknowledge(cluster)}
          acknowledging={acknowledging.has(cluster.id)}
          readOnly={readOnly}
          onShowMoment={onShowMoment}
          highlighted={cluster.id === highlightedId}
          onHover={onClusterHover}
          t={t}
        />
      ))}
    </div>
  );
};

/** The collapsed "Resolved (n)" section. */
const ResolvedSection = ({
  count,
  shown,
  onToggle,
  children,
}: {
  count: number;
  shown: boolean;
  onToggle: () => void;
  children: ReactNode;
}) => {
  const { t } = useTranslation();
  return (
    <div
      className="verdachtsstellen-resolved"
      data-testid="verdachtsstellen-resolved"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={shown}
        className="verdachtsstellen-resolved-toggle"
        data-testid="verdachtsstellen-resolved-toggle"
      >
        {shown ? <ChevronDown /> : <ChevronRight />}
        {t('status_verdachtsstellen_resolved', { count })}
      </button>
      {shown && children}
    </div>
  );
};

export default VerdachtsstellenPanel;
