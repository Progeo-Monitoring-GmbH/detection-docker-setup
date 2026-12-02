import { Spinner } from 'react-bootstrap';
import { ChevronDown, ChevronRight, CheckLg } from 'react-bootstrap-icons';
import type { TFunction } from 'i18next';
import { formatMeters } from '../components/device/planMeters';
import SeverityBadge from '../components/ui/kit/SeverityBadge';
import StateBadge from '../components/ui/kit/StateBadge';
import {
  firstDetectedOf,
  type VerdachtsstelleCluster,
} from './locationStatusData';
import { FirstDetectionButton } from './ComputedSuspicionPanel';
import { formatDate } from './dateFormat';
import AlarmHistoryTable from './AlarmHistoryTable';
import { repeatedTestId } from '../testIds';
import { formatReading } from '../components/device/readingUnit';
import useReadingUnit from '../components/device/useReadingUnit';

type VerdachtsstelleRowProps = {
  cluster: VerdachtsstelleCluster;
  label: string;
  /** Position of the leak's sensor in meters (calibrated Lageplan only). */
  meters: [number, number] | null;
  /** The sensor is switched off: the row is gray, with a note. */
  disabled?: boolean;
  expanded: boolean;
  onToggle: () => void;
  onAcknowledge: () => void;
  acknowledging: boolean;
  /** Demo view: no write actions. */
  readOnly?: boolean;
  onShowMoment?: (at: string) => void;
  /** Pointed out (its lane hovered): a highlight border. */
  highlighted?: boolean;
  onHover?: (id: string | null) => void;
  t: TFunction;
};

/** A Verdachtsstelle: its summary as a toggle, expanded its details. */
const VerdachtsstelleRow = (props: VerdachtsstelleRowProps) => {
  const {
    cluster,
    disabled = false,
    expanded,
    onToggle,
    highlighted = false,
    onHover,
  } = props;
  return (
    <div
      className={
        [
          disabled && 'verdachtsstellen-row--disabled',
          highlighted && 'verdachtsstellen-row--highlighted',
        ]
          .filter(Boolean)
          .join(' ') || undefined
      }
      onMouseEnter={() => onHover?.(cluster.id)}
      onMouseLeave={() => onHover?.(null)}
      {...repeatedTestId('verdachtsstelle', cluster.id)}
    >
      <button
        type="button"
        onClick={onToggle}
        className="verdachtsstellen-row-toggle"
        {...repeatedTestId('verdachtsstelle-toggle', cluster.id)}
      >
        {expanded ? <ChevronDown /> : <ChevronRight />}
        <RowSummary {...props} disabled={disabled} />
        <RowPeak {...props} />
      </button>

      {expanded && <RowDetails {...props} />}
    </div>
  );
};

/** Sensor, device, state and severity; since / resolved, position, switched off. */
const RowSummary = ({
  cluster,
  label,
  meters,
  disabled,
  t,
}: VerdachtsstelleRowProps) => (
  <span className="verdachtsstellen-row-main">
    <span className="verdachtsstellen-row-head">
      <span className="verdachtsstellen-row-label">
        {label}
        {cluster.device_label && (
          <span className="verdachtsstellen-row-device">
            {' '}
            · {cluster.device_label}
            {cluster.device_type ? ` (${cluster.device_type})` : ''}
          </span>
        )}
      </span>
      <StateBadge state={cluster.state} label={t(`ui_${cluster.state}`)} />
      <SeverityBadge
        severity={cluster.severity}
        label={t(`ui_severity_${cluster.severity}`)}
      />
    </span>
    <span className="verdachtsstellen-row-meta">
      {cluster.active
        ? cluster.since &&
          t('status_since', { date: formatDate(cluster.since, 'date') })
        : cluster.resolved_at &&
          t('status_resolved_at', {
            date: formatDate(cluster.resolved_at, 'date'),
          })}
      {meters && ` · ${formatMeters(meters)}`}
      {disabled && ` · ${t('status_sensor_table_disabled_hint')}`}
    </span>
  </span>
);

const RowPeak = ({ cluster, t }: VerdachtsstelleRowProps) => {
  const { unit } = useReadingUnit();
  return (
    <span
      className="verdachtsstellen-row-peak"
      {...repeatedTestId('verdachtsstelle-peak', cluster.id)}
    >
      {cluster.max_value != null
        ? t('status_peak_value', {
            value: formatReading(cluster.max_value, {
              unit,
              threshold: cluster.threshold,
              pulldown: cluster.pulldown,
            }),
          })
        : '–'}
    </span>
  );
};

/** The alarm history and the actions. */
const RowDetails = (props: VerdachtsstelleRowProps) => {
  const { cluster, t } = props;
  return (
    <div
      className="verdachtsstellen-details"
      {...repeatedTestId('verdachtsstelle-details', cluster.id)}
    >
      <div className="verdachtsstellen-details-title">
        {t('status_alarm_history')}
      </div>
      <AlarmHistoryTable
        entries={cluster.alarms}
        pulldown={cluster.pulldown}
        testId={`verdachtsstelle-history-${cluster.id}`}
        rowTestId="verdachtsstelle-history-row"
      />
      <RowActions {...props} />
    </div>
  );
};

/** The first detection, the acknowledgement and who gave it. */
const RowActions = ({
  cluster,
  onAcknowledge,
  acknowledging,
  readOnly = false,
  onShowMoment,
  t,
}: VerdachtsstelleRowProps) => {
  const hasPendingAck = cluster.pending_ack_alarm_ids.length > 0;
  const firstDetected = firstDetectedOf(cluster);
  return (
    <div className="verdachtsstellen-actions">
      {onShowMoment && firstDetected && (
        <FirstDetectionButton
          at={firstDetected}
          onShow={onShowMoment}
          testId="verdachtsstelle-first-seen"
          testKey={cluster.id}
        />
      )}
      <button
        type="button"
        hidden={readOnly}
        onClick={onAcknowledge}
        {...repeatedTestId('verdachtsstelle-acknowledge', cluster.id)}
        disabled={!hasPendingAck || acknowledging}
        className={`verdachtsstellen-ack${hasPendingAck ? ' verdachtsstellen-ack--pending' : ''}`}
      >
        {acknowledging ? (
          <Spinner size="sm" animation="border" />
        ) : (
          <CheckLg size={14} />
        )}
        <span>{t('ui_quittieren')}</span>
      </button>
      {cluster.ack_by && (
        <span
          className="verdachtsstellen-ack-by"
          {...repeatedTestId('verdachtsstelle-ack-by', cluster.id)}
        >
          {t('status_acknowledged_by', {
            name: cluster.ack_by,
            time: formatDate(cluster.ack_at),
          })}
        </span>
      )}
    </div>
  );
};

export default VerdachtsstelleRow;
