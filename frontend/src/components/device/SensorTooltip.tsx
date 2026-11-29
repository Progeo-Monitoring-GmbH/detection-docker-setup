import CursorTooltip, { TooltipRow } from '../ui/CursorTooltip';
import { alarmHeatColor } from '../../main/alarmUtils';
import { DISABLED_SENSOR_FILL } from './disabledSensors';
import { formatMeters } from './planMeters';
import { formatNumber } from '../../main/numberFormat';
import { formatReading, formatThreshold } from './readingUnit';
import useReadingUnit from './useReadingUnit';

type SensorTooltipProps = {
  /** 1-based sensor position on the lageplan. */
  sensorPos: number;
  /** Optional name of the sensor (ProgeoMeasurePoint.name), shown in the title. */
  name?: string | null;
  /** Position in meters on the lageplan; null when it isn't calibrated. */
  meters: [number, number] | null;
  /** Current weight/value of the sensor (depends on the aggregation mode). */
  value: number;
  threshold?: number | null;
  /** The device's pulldown code - staff's readings in Ω. */
  pulldown?: number | null;
  /** Unit of the value (field heatmaps: "%", "°C"); none for heat. */
  unit?: string;
  /** Decimals of the value (default: up to 2). */
  decimals?: number;
  /** Colour of the title dot; default: the value's alarm heat colour. */
  dotColor?: string;
  /** Switched off: a gray dot and "disabled" - it raises no alarm. */
  disabled?: boolean;
  /** Cursor position relative to the heatmap container (px). */
  cursorX: number;
  cursorY: number;
  containerWidth: number;
  containerHeight: number;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  /** data-testid of the tooltip (see CursorTooltip). */
  testId?: string;
};

const SensorTooltip = ({
  sensorPos,
  name,
  meters,
  value,
  threshold,
  pulldown = null,
  unit,
  decimals,
  dotColor,
  disabled = false,
  testId = 'sensor-tooltip',
  ...rest
}: SensorTooltipProps) => {
  const { unit: readingUnit } = useReadingUnit();
  // A field heatmap's reading has its own unit; a sensor's reading is shown
  // against its threshold (customers: the ratio, staff may pick mV / Ω).
  const shown = !Number.isFinite(value)
    ? '-'
    : unit
      ? `${formatNumber(value, decimals ?? 2)} ${unit}`
      : decimals != null
        ? formatNumber(value, decimals)
        : formatReading(value, { unit: readingUnit, threshold, pulldown });
  return (
  <CursorTooltip
    width={200}
    dotColor={
      disabled ? DISABLED_SENSOR_FILL : (dotColor ?? alarmHeatColor({ threshold, max_value: value, max_values: [] }))
    }
    title={name ? `${name} (#${sensorPos})` : `Sensor #${sensorPos}`}
    testId={testId}
    {...rest}
  >
    <TooltipRow label="Value">{shown}</TooltipRow>
    {meters && <TooltipRow label="Position">{formatMeters(meters)}</TooltipRow>}
    {/* As a ratio the threshold is 1,00x - only staff's mV / Ω show it. */}
    {threshold != null && !unit && readingUnit !== 'ratio' && (
      <TooltipRow label="Threshold">{formatThreshold(threshold, { unit: readingUnit, pulldown })}</TooltipRow>
    )}
    {disabled && <TooltipRow label="Alarm">disabled</TooltipRow>}
  </CursorTooltip>
  );
};

export default SensorTooltip;
