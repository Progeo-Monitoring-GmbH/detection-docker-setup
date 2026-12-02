import React from 'react';
import { Button, Card, Spinner } from 'react-bootstrap';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import { XLg } from 'react-bootstrap-icons';
import { parseTimestamp } from '../../main/alarmUtils';
import { formatDate } from '../../main/dateFormat';
import {
  usePlotlyTouchScroll,
  usePlotlyWheelZoom,
  useWheelHint,
  WheelZoomHint,
} from '../ui/wheelZoom';
import {
  nearestRow,
  sensorChanges,
  wpChangeBands,
} from './measurementBands';
import SensorChangesPanel from './SensorChangesPanel';
import PlotHelp from '../ui/PlotHelp';
import PlotResetButton, { PLOT_CONFIG_NO_MODEBAR } from '../ui/PlotResetButton';

/** No mode bar - only PlotResetButton; Ctrl + wheel zooms (wheelZoom). */
const PLOT_CONFIG = { ...PLOT_CONFIG_NO_MODEBAR, scrollZoom: true };
import type { MeasurementCompareRow } from './MeasurementSamplesCompareChart';
import { childTestId } from '../../testIds';
import { ratioFactorOf, scaledRow } from './ratioScale';
import useReadingUnit from './useReadingUnit';
import {
  compareLayout,
  compareTraces,
  currentRow,
  EP_CHANGE_COLOR,
  WP_CHANGE_COLOR,
} from './MeasurementCompareTraces';
import './MeasurementComparePlot.css';

type MeasurementComparePlotProps = {
  /** The shown period's measurements (as the measurements chart has them). */
  rows: MeasurementCompareRow[];
  /** The same period `offsetMs` earlier. */
  pastRows: MeasurementCompareRow[];
  /** The frame slider's time (ms); null: the newest measurement. */
  time: number | null;
  offsetMs: number;
  /** The offset, e.g. "vor 7 Tagen". */
  label: string;
  loading: boolean;
  /** Ends the comparison. */
  onClose: () => void;
  /** Sensors (index) of the measurements' second plot - marked in the list. */
  selectedSensors?: number[];
  /** A sensor clicked in the list of changes. */
  onSensorSelect?: (sensor: number) => void;
  /** The location's threshold and the sensors' own (pair index): the plot
   * reads in multiples of them (ratioScale.ts) - staff may pick mV. */
  threshold?: number | null;
  sensorThresholds?: ReadonlyMap<number, number> | null;
  /** data-testid of the card; its parts are "<testId>-close", "-plot", "-changes", ... */
  testId?: string;
};

const PLOT_HEIGHT = 420;

type CompareInput = Pick<
  MeasurementComparePlotProps,
  'rows' | 'pastRows' | 'time' | 'offsetMs' | 'threshold' | 'sensorThresholds'
>;

/**
 * The rows in the reading unit (multiples of the thresholds, or mV), the
 * slider's measurement and the one an offset earlier, the WP change bands
 * and the per-sensor changes.
 */
const useCompareData = (input: CompareInput) => {
  const { rows: rawRows, pastRows: rawPastRows, time, offsetMs, threshold, sensorThresholds } = input;
  const { unit } = useReadingUnit();
  const ratioFactor = React.useMemo(
    () => (unit === 'ratio' ? ratioFactorOf(threshold ?? null, sensorThresholds ?? null) : null),
    [unit, threshold, sensorThresholds],
  );
  const rows = React.useMemo(
    () => (ratioFactor ? rawRows.map((row) => scaledRow(row, ratioFactor)) : rawRows),
    [rawRows, ratioFactor],
  );
  const pastRows = React.useMemo(
    () => (ratioFactor ? rawPastRows.map((row) => scaledRow(row, ratioFactor)) : rawPastRows),
    [rawPastRows, ratioFactor],
  );
  // The slider's measurement - picked like the measurements chart does.
  const current = React.useMemo(() => currentRow(rows, time), [rows, time]);
  const currentMs = parseTimestamp(current?.last_fetched ?? null);
  const past = React.useMemo(
    () =>
      currentMs == null ? null : nearestRow(pastRows, currentMs - offsetMs),
    [pastRows, currentMs, offsetMs],
  );
  // Mean, Abweichung and Spannweite of the WP change over the period.
  const bands = React.useMemo(() => wpChangeBands(rows, pastRows, offsetMs), [rows, pastRows, offsetMs]);
  const changes = React.useMemo(
    () => (past && current ? sensorChanges(current.samples, past.samples) : []),
    [current, past],
  );
  return { ratioFactor, pastRows, current, past, bands, changes };
};

/** Ctrl (or ⌘) + wheel zooms, the plain wheel scrolls the page (wheelZoom); one finger scrolls it too. */
const usePlotGestures = () => {
  const [graphDiv, setGraphDiv] = React.useState<HTMLElement | null>(null);
  const [wheelHint, showWheelHint] = useWheelHint();
  usePlotlyWheelZoom(graphDiv, showWheelHint);
  usePlotlyTouchScroll(graphDiv);
  return { graphDiv, setGraphDiv, wheelHint };
};

type HeaderProps = {
  label: string;
  loading: boolean;
  onClose: () => void;
  graphDiv: HTMLElement | null;
  testId: string;
};

/** Title, help, reset, loading spinner and the button that ends the comparison. */
const CompareHeader = ({ label, loading, onClose, graphDiv, testId }: HeaderProps) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap align-items-center gap-3 mb-1">
      <h5 className="mb-0">{t('analyse_compare_title', { label })}</h5>
      <PlotHelp topic="compare" testId={childTestId(testId, 'help')} />
      <PlotResetButton graphDiv={graphDiv} testId={childTestId(testId, 'reset-scale')} />
      {loading && (
        <Spinner size="sm" animation="border" className="text-muted" data-testid={childTestId(testId, 'loading')} />
      )}
      <Button
        size="sm"
        variant="outline-secondary"
        className="ms-auto d-inline-flex align-items-center gap-1"
        onClick={onClose}
        data-testid={childTestId(testId, 'close')}
      >
        <XLg size={12} />
        {t('analyse_compare_end')}
      </Button>
    </div>
  );
};

/** The times of the two compared measurements. */
type MeasurementsProps = { now: MeasurementCompareRow; then: MeasurementCompareRow; testId: string };

const CompareMeasurements = ({ now, then, testId }: MeasurementsProps) => {
  const { t } = useTranslation();
  return (
    <div className="text-muted small mb-2" data-testid={childTestId(testId, 'measurements')}>
      {t('analyse_compare_measurements', {
        now: formatDate(now.last_fetched, 'dateTime'),
        then: formatDate(then.last_fetched, 'dateTime'),
      })}
    </div>
  );
};

/**
 * The comparison with the past, by sensor like the measurements' first plot:
 * the mean, Abweichung and Spannweite of the WP change over the period (each
 * measurement minus the one an offset earlier), EP and WP of the earlier
 * measurement matching the slider's (its time minus the offset), and its
 * change since then - WP (green) and EP (yellow), now minus then.
 */
const MeasurementComparePlot = (props: MeasurementComparePlotProps) => {
  const { offsetMs, label, loading, onClose, selectedSensors, onSensorSelect, testId = 'analyse-compare' } = props;
  const { t } = useTranslation();
  const { ratioFactor, pastRows, current, past, bands, changes } = useCompareData(props);
  // The sensor hovered in the list of changes - marked in the plot.
  const [hoveredSensor, setHoveredSensor] = React.useState<number | null>(null);
  const data = React.useMemo(() => compareTraces(past, current, bands, t), [bands, current, past, t]);

  const { graphDiv, setGraphDiv, wheelHint } = usePlotGestures();
  const yTitle = ratioFactor
    ? `${t('measurement_compare_absolute_delta_axis')} (${t('measurement_axis_ratio')})`
    : t('measurement_compare_absolute_delta_axis');

  return (
    <Card className="border-0 shadow-sm p-2" data-testid={testId}>
      <Card.Body>
        <CompareHeader label={label} loading={loading} onClose={onClose} graphDiv={graphDiv} testId={testId} />
        {past && current && <CompareMeasurements now={current} then={past} testId={testId} />}
        {!past ? (
          <div className="text-muted py-4 text-center" data-testid={childTestId(testId, 'empty')}>
            {loading ? t('ui_loading') : t('analyse_compare_no_data')}
          </div>
        ) : (
          // The plot, and beside it (below on narrow screens) the biggest changes.
          <div className="d-flex flex-wrap gap-3 align-items-start">
            <div className="measurement-compare-plot" data-testid={childTestId(testId, 'plot')}>
              <WheelZoomHint visible={wheelHint} radius={0} testId={childTestId(testId, 'wheel-hint')} />
              <Plot
                data={data}
                onInitialized={(_, div) => setGraphDiv(div as HTMLElement)}
                useResizeHandler
                style={{ width: '100%', height: `${PLOT_HEIGHT}px` }}
                config={PLOT_CONFIG}
                layout={compareLayout(`${offsetMs}:${pastRows.length}`, hoveredSensor, yTitle)}
              />
            </div>
            <div className="measurement-compare-changes">
              <SensorChangesPanel
                changes={changes}
                wpColor={WP_CHANGE_COLOR}
                epColor={EP_CHANGE_COLOR}
                selectedSensors={selectedSensors}
                onSensorSelect={onSensorSelect}
                onSensorHover={setHoveredSensor}
                testId={childTestId(testId, 'changes')}
              />
            </div>
          </div>
        )}
      </Card.Body>
    </Card>
  );
};

export default MeasurementComparePlot;
