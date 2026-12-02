import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../main/numberFormat';
import { formatDate } from '../../main/dateFormat';
import PlotResetButton from '../ui/PlotResetButton';
import { childTestId } from '../../testIds';
import type { ClimateBaseTrace } from './ClimateChartTraces';

type LegendProps = {
  baseTraces: ClimateBaseTrace[];
  overallMean: number | null;
  rainCount: number;
  decimals: number;
  unit: string;
  hoveredDeviceId: number | null;
  onHoverDevice?: (deviceId: number | null) => void;
  referenceTime: number | null;
  /** Averaged into whole days: the reference shows without time of day. */
  dailyBuckets: boolean;
  onClearReference: () => void;
  graphDiv: HTMLElement | null;
  testId: string;
};

const deviceClass = (hoveredDeviceId: number | null, deviceId: number) =>
  hoveredDeviceId == null
    ? 'climate-chart-device'
    : hoveredDeviceId === deviceId
      ? 'climate-chart-device climate-chart-device--hovered'
      : 'climate-chart-device climate-chart-device--faded';

type DeviceEntryProps = Pick<LegendProps, 'decimals' | 'unit' | 'hoveredDeviceId' | 'onHoverDevice' | 'testId'> & {
  trace: ClimateBaseTrace;
};

/** A device's legend entry; its mean shows while it is hovered. */
const DeviceEntry = ({ trace, decimals, unit, hoveredDeviceId, onHoverDevice, testId }: DeviceEntryProps) => (
  <span
    onMouseEnter={() => onHoverDevice?.(trace.deviceId)}
    data-testid={childTestId(testId, 'device')}
    data-test-key={trace.deviceId}
    className={deviceClass(hoveredDeviceId, trace.deviceId)}
  >
    <span className="climate-chart-swatch" style={{ background: trace.line.color }} />
    {trace.label}
    {trace.mean != null && hoveredDeviceId === trace.deviceId && (
      <span className="climate-chart-device-mean" data-testid={childTestId(testId, 'device-mean')}>
        Ø {formatNumber(trace.mean, decimals)} {unit}
      </span>
    )}
  </span>
);

type ReferenceNoteProps = Pick<LegendProps, 'referenceTime' | 'dailyBuckets' | 'onClearReference' | 'testId'>;

/** The reference time with a button to clear it, or the hint how to set one. */
const ReferenceNote = ({ referenceTime, dailyBuckets, onClearReference, testId }: ReferenceNoteProps) => {
  const { t } = useTranslation();
  return (
    <span className="climate-chart-reference" data-testid={childTestId(testId, 'reference')}>
      {referenceTime != null ? (
        <>
          {t('climate_reference_set', {
            time: formatDate(referenceTime, dailyBuckets ? 'date' : 'dateTime'),
          })}{' '}
          <button
            type="button"
            onClick={onClearReference}
            className="climate-chart-reference-clear"
            data-testid={childTestId(testId, 'reference-clear')}
          >
            {t('climate_reference_clear')}
          </button>
        </>
      ) : (
        t('climate_reference_hint')
      )}
    </span>
  );
};

/** The chart's own legend: devices (hover highlights), overall mean, rain count, reference and reset. */
const ClimateChartLegend = (props: LegendProps) => {
  const { baseTraces, overallMean, rainCount, decimals, unit, onHoverDevice, graphDiv, testId } = props;
  const { t } = useTranslation();
  return (
    <div
      className="climate-chart-legend"
      onMouseLeave={() => onHoverDevice?.(null)}
      data-testid={childTestId(testId, 'legend')}
    >
      {baseTraces.map((trace) => (
        <DeviceEntry key={trace.deviceId} trace={trace} {...props} />
      ))}
      {overallMean != null && (
        <span className="climate-chart-legend-note" data-testid={childTestId(testId, 'mean')}>
          <span className="climate-chart-swatch-mean" />
          {t('climate_mean_all')} Ø {overallMean.toFixed(decimals)} {unit}
        </span>
      )}
      {rainCount > 0 && (
        <span
          className="climate-chart-legend-note"
          title={t('climate_rain_legend_hint')}
          data-testid={childTestId(testId, 'rain')}
        >
          <span className="climate-chart-swatch-rain" />
          {t('climate_rain_count', { count: rainCount })}
        </span>
      )}
      <ReferenceNote {...props} />
      <PlotResetButton graphDiv={graphDiv} testId={childTestId(testId, 'reset-scale')} />
    </div>
  );
};

export default ClimateChartLegend;
