import { ChevronRight } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import StateBadge from '../components/ui/kit/StateBadge';
import {
  segmentNamesOf,
  type ComputedSuspicionPoint,
} from './computedSuspicion';
import { formatDate } from './dateFormat';
import { repeatedTestId } from '../testIds';
import {
  formatRatio,
  formatReading,
  type ReadingUnit,
} from '../components/device/readingUnit';
import useReadingUnit from '../components/device/useReadingUnit';

/** "Bereich um 3 Sensoren", or the sensor of a single-sensor point - a
 * point with segments (smartex® mx-va / mx-al) by them: "Segment mx 04". */
export const usePointLabel = (sensorLabel: (sensorId: number) => string) => {
  const { t } = useTranslation();
  return (point: ComputedSuspicionPoint) => {
    const segments = segmentNamesOf(point, sensorLabel);
    if (segments) {
      return t('suspicion_segment_label', {
        count: point.segments?.length ?? 1,
        names: segments,
      });
    }
    return point.sensor_ids.length === 1
      ? sensorLabel(point.sensor_ids[0])
      : t('suspicion_computed_point', { count: point.sensor_ids.length });
  };
};

/** The point's peak in the shown unit: its ratio to the threshold (staff: mV / Ω). */
export const peakValue = (point: ComputedSuspicionPoint, unit: ReadingUnit) =>
  unit === 'ratio'
    ? formatRatio(point.max_exceedance)
    : formatReading(point.max_value, { unit, pulldown: point.pulldown });

/** The point's letter - the same as its ring on the plan. */
export const PointLetter = ({
  point,
  letter,
}: {
  point: ComputedSuspicionPoint;
  letter: string;
}) => (
  <span
    className={`computed-suspicion-letter computed-suspicion-letter--${point.state}`}
  >
    {letter}
  </span>
);

type ComputedSuspicionItemProps = {
  point: ComputedSuspicionPoint;
  letter: string;
  /** A tile (wide panel) instead of a list row. */
  tile: boolean;
  selected: boolean;
  /** Pointed out (its lane or marker hovered): a highlight border. */
  highlighted: boolean;
  onHover?: (id: string | null) => void;
  sensorLabel: (sensorId: number) => string;
  onSelect: () => void;
};

/** A point in the list (a row) or the grid (a tile) - tapping opens its details. */
export const ComputedSuspicionItem = ({
  point,
  letter,
  tile,
  selected,
  highlighted,
  onHover,
  sensorLabel,
  onSelect,
}: ComputedSuspicionItemProps) => {
  const Content = tile ? ItemTileContent : ItemRowContent;
  return (
    <div
      {...repeatedTestId('computed-suspicion-row', point.id)}
      onMouseEnter={() => onHover?.(point.id)}
      onMouseLeave={() => onHover?.(null)}
    >
      <button
        type="button"
        onClick={onSelect}
        onFocus={() => onHover?.(point.id)}
        onBlur={() => onHover?.(null)}
        aria-expanded={selected}
        className={`${tile ? 'computed-suspicion-tile' : 'computed-suspicion-item'}${selected ? ' is-selected' : ''}${highlighted ? ' is-highlighted' : ''}`}
        {...repeatedTestId('computed-suspicion-toggle', point.id)}
      >
        <Content point={point} letter={letter} sensorLabel={sensorLabel} />
      </button>
    </div>
  );
};

type ItemContentProps = {
  point: ComputedSuspicionPoint;
  letter: string;
  sensorLabel: (sensorId: number) => string;
};

/** What an item shows: its label, severity · last seen and peak. */
const useItemTexts = (
  point: ComputedSuspicionPoint,
  sensorLabel: (sensorId: number) => string,
) => {
  const { t } = useTranslation();
  const label = usePointLabel(sensorLabel)(point);
  const summary = [
    point.severity && t(`ui_severity_${point.severity}`),
    point.last_seen && formatDate(point.last_seen, 'date'),
  ]
    .filter(Boolean)
    .join(' · ');
  return { label, summary };
};

const ItemPeak = ({ point }: { point: ComputedSuspicionPoint }) => {
  const { unit } = useReadingUnit();
  return (
    <span
      className="computed-suspicion-peak"
      {...repeatedTestId('computed-suspicion-peak', point.id)}
    >
      {peakValue(point, unit)}
    </span>
  );
};

const ItemTileContent = ({ point, letter, sensorLabel }: ItemContentProps) => {
  const { t } = useTranslation();
  const { label, summary } = useItemTexts(point, sensorLabel);
  return (
    <>
      <span className="computed-suspicion-tile-top">
        <PointLetter point={point} letter={letter} />
        <StateBadge state={point.state} label={t(`ui_${point.state}`)} />
      </span>
      <ItemPeak point={point} />
      <span className="computed-suspicion-label">{label}</span>
      <span className="computed-suspicion-meta">{summary}</span>
    </>
  );
};

const ItemRowContent = ({ point, letter, sensorLabel }: ItemContentProps) => {
  const { t } = useTranslation();
  const { label, summary } = useItemTexts(point, sensorLabel);
  return (
    <>
      <PointLetter point={point} letter={letter} />
      <span className="computed-suspicion-item-main">
        <span className="computed-suspicion-label">{label}</span>
        <span className="computed-suspicion-meta">
          <span
            className={`computed-suspicion-dot computed-suspicion-dot--${point.state}`}
          />
          {[t(`ui_${point.state}`), summary].filter(Boolean).join(' · ')}
        </span>
      </span>
      <ItemPeak point={point} />
      <ChevronRight className="computed-suspicion-chevron" />
    </>
  );
};
