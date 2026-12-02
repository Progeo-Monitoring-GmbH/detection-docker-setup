import { Spinner } from 'react-bootstrap';
import { CheckLg, ChevronLeft, SkipBackwardFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { formatMeters } from '../components/device/planMeters';
import SeverityBadge from '../components/ui/kit/SeverityBadge';
import StateBadge from '../components/ui/kit/StateBadge';
import { sensorList, type ComputedSuspicionPoint } from './computedSuspicion';
import { formatDate } from './dateFormat';
import AlarmHistoryTable from './AlarmHistoryTable';
import { repeatedTestId } from '../testIds';
import useReadingUnit from '../components/device/useReadingUnit';
import {
  PointLetter,
  peakValue,
  usePointLabel,
} from './ComputedSuspicionPanelParts';

type ComputedSuspicionDetailsProps = {
  point: ComputedSuspicionPoint;
  letter: string;
  /** Narrow panel: back to the list (the details replace it). */
  onBack?: () => void;
  /** The alarm history's phone layout (a narrow panel). */
  compactTable: boolean;
  onAcknowledge: () => void;
  acknowledging: boolean;
  readOnly: boolean;
  sensorLabel: (sensorId: number) => string;
  pinnedSensor: number | null;
  /** Hovered (or left: null) - mouse and keyboard. */
  onSensorHover?: (sensorId: number | null) => void;
  /** Tapped - marks the sensor on the plan until the next tap. */
  onSensorPin?: (sensorId: number) => void;
  onShowMoment?: (at: string, plan?: number | null) => void;
};

/** The line under the header: sensors, last seen, position on the plan. */
const pointMeta = (
  point: ComputedSuspicionPoint,
  sensorLabel: (sensorId: number) => string,
  t: TFunction,
) => {
  const meters: [number, number] | null =
    point.x_m != null && point.y_m != null ? [point.x_m, point.y_m] : null;
  return [
    sensorList(point.sensor_ids, sensorLabel),
    point.last_seen &&
      t('suspicion_last_seen', { date: formatDate(point.last_seen, 'date') }),
    meters && formatMeters(meters),
    point.x == null && t('suspicion_unplaced'),
  ]
    .filter(Boolean)
    .join(' · ');
};

/** The key figures: strength, exceedance, first seen, readings. */
const pointFacts = (
  point: ComputedSuspicionPoint,
  t: TFunction,
  language: string,
): [string, string][] => [
  [t('suspicion_fact_strength'), `${Math.round(point.strength * 100)} %`],
  ...(point.max_exceedance != null
    ? [
        [
          t('suspicion_fact_exceedance'),
          t('suspicion_fact_exceedance_value', {
            // 47,0 in German, 47.0 in English.
            value: point.max_exceedance.toLocaleString(language, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }),
          }),
        ] as [string, string],
      ]
    : []),
  ...(point.first_seen
    ? [
        [t('suspicion_fact_first_seen'), formatDate(point.first_seen)] as [
          string,
          string,
        ],
      ]
    : []),
  [t('suspicion_fact_readings'), String(point.readings)],
];

/** A point's details: header, actions, key figures, sensors, alarm history. */
const ComputedSuspicionDetails = (props: ComputedSuspicionDetailsProps) => {
  const { point, onBack, compactTable, sensorLabel } = props;
  const { t, i18n } = useTranslation();

  return (
    <div
      className="computed-suspicion-details"
      {...repeatedTestId('computed-suspicion-details', point.id)}
    >
      {onBack && (
        <button
          type="button"
          className="computed-suspicion-back"
          onClick={onBack}
          data-testid="computed-suspicion-back"
        >
          <ChevronLeft />
          {t('suspicion_back_to_list')}
        </button>
      )}
      <DetailsHead {...props} />
      <div className="computed-suspicion-meta">
        {pointMeta(point, sensorLabel, t)}
      </div>

      <DetailsActions {...props} />

      <div className="computed-suspicion-caption">{t('suspicion_facts')}</div>
      <div className="computed-suspicion-facts">
        {pointFacts(point, t, i18n.language).map(([name, value]) => (
          <div key={name} className="computed-suspicion-fact">
            <span>{name}</span>
            <b>{value}</b>
          </div>
        ))}
      </div>

      <DetailsSensors {...props} />

      <div className="computed-suspicion-caption">
        {t('status_alarm_history')}
      </div>
      <AlarmHistoryTable
        entries={point.alarms ?? []}
        pulldown={point.pulldown}
        sensorLabel={point.sensor_ids.length > 1 ? sensorLabel : undefined}
        testId={`computed-suspicion-history-${point.id}`}
        rowTestId="computed-suspicion-history-row"
        compact={compactTable}
      />
    </div>
  );
};

/** Letter, label, state and severity, and the peak. */
const DetailsHead = ({
  point,
  letter,
  sensorLabel,
}: ComputedSuspicionDetailsProps) => {
  const { t } = useTranslation();
  const { unit } = useReadingUnit();
  const label = usePointLabel(sensorLabel)(point);
  return (
    <div className="computed-suspicion-details-head">
      <PointLetter point={point} letter={letter} />
      <span className="computed-suspicion-details-title">
        <span className="computed-suspicion-label">{label}</span>
        <span className="computed-suspicion-badges">
          <StateBadge state={point.state} label={t(`ui_${point.state}`)} />
          {point.severity && (
            <SeverityBadge
              severity={point.severity}
              label={t(`ui_severity_${point.severity}`)}
            />
          )}
        </span>
      </span>
      <span className="computed-suspicion-details-peak">
        <b>{peakValue(point, unit)}</b>
        <small>{t('suspicion_peak_unit')}</small>
      </span>
    </div>
  );
};

/** "Jump to Event" and the acknowledgement. */
const DetailsActions = ({
  point,
  onShowMoment,
  readOnly,
  onAcknowledge,
  acknowledging,
}: ComputedSuspicionDetailsProps) => {
  const { t } = useTranslation();
  const hasPendingAck = point.pending_ack_alarm_ids.length > 0;
  return (
    <div className="computed-suspicion-actions">
      {onShowMoment && point.first_seen && (
        <EventJumpButton
          at={point.first_seen}
          onShow={(at) => onShowMoment(at, point.lageplan)}
          testKey={point.id}
        />
      )}
      <button
        type="button"
        hidden={readOnly}
        onClick={onAcknowledge}
        {...repeatedTestId('computed-suspicion-acknowledge', point.id)}
        disabled={!hasPendingAck || acknowledging}
        className={`verdachtsstellen-ack computed-suspicion-ack${hasPendingAck ? ' verdachtsstellen-ack--pending' : ''}`}
      >
        {acknowledging ? (
          <Spinner size="sm" animation="border" />
        ) : (
          <CheckLg size={15} />
        )}
        <span>
          {t('ui_quittieren')}
          {hasPendingAck && ` (${point.pending_ack_alarm_ids.length})`}
        </span>
      </button>
    </div>
  );
};

/** The member sensors - hover points one out on the plan, a tap pins it. */
const DetailsSensors = ({
  point,
  sensorLabel,
  pinnedSensor,
  onSensorHover,
  onSensorPin,
}: ComputedSuspicionDetailsProps) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="computed-suspicion-caption">
        {t('suspicion_member_sensors')}
      </div>
      <div className="computed-suspicion-sensors">
        {point.sensor_ids.map((sensorId) => (
          <button
            type="button"
            key={sensorId}
            className={`computed-suspicion-sensor${pinnedSensor === sensorId ? ' is-pinned' : ''}`}
            aria-pressed={pinnedSensor === sensorId}
            // Points the sensor out on the plan while hovered (or focused);
            // a tap keeps it marked.
            onMouseEnter={() => onSensorHover?.(sensorId)}
            onMouseLeave={() => onSensorHover?.(null)}
            onFocus={() => onSensorHover?.(sensorId)}
            onBlur={() => onSensorHover?.(null)}
            onClick={() => onSensorPin?.(sensorId)}
            {...repeatedTestId('computed-suspicion-sensor', sensorId)}
          >
            {sensorLabel(sensorId)}
          </button>
        ))}
      </div>
      {onSensorPin && (
        <div className="computed-suspicion-note">
          {pinnedSensor != null && point.sensor_ids.includes(pinnedSensor)
            ? t('suspicion_sensor_pinned', {
                sensor: sensorLabel(pinnedSensor),
              })
            : t('suspicion_sensor_pin_hint')}
        </div>
      )}
    </>
  );
};

/** "Ereignis" in a point's details: the plan's frame picker to its
 * detection - the frame its ring shows on (suspicionsAtFrame) - on its
 * plan. */
const EventJumpButton = ({
  at,
  onShow,
  testKey,
}: {
  at: string;
  onShow: (at: string) => void;
  testKey: string;
}) => {
  const { t } = useTranslation();
  const hint = t('suspicion_jump_to_event_hint', { date: formatDate(at) });
  return (
    <button
      type="button"
      className="verdachtsstellen-jump computed-suspicion-jump"
      title={hint}
      aria-label={hint}
      onClick={() => onShow(at)}
      {...repeatedTestId('computed-suspicion-jump', testKey)}
    >
      <SkipBackwardFill size={12} />
      <span>{t('suspicion_jump_to_event')}</span>
    </button>
  );
};

export default ComputedSuspicionDetails;
