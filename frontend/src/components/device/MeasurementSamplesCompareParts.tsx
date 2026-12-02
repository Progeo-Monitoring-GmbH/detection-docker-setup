/* The controls and overlays of MeasurementSamplesCompareChart: its summary
   line, the second plot's sensor controls and the range selection overlay. */
import type { CSSProperties, Ref } from 'react';
import { Button, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { childTestId } from '../../testIds';
import PlotHelp from '../ui/PlotHelp';
import PlotResetButton from '../ui/PlotResetButton';
import {
  ACTIVE_SENSOR_COUNT,
  type CompareBands,
  meanOf,
  sensorNumber,
} from './measurementSamplesCompareData';
import { formatNumber } from '../../main/numberFormat';
import type { SensorStyle } from './sensorPalette';
import type { SensorSelection } from './useMeasurementSamplesCompare';
import type { RangeSelection } from './useMeasurementSamplesCompareFigure';
import './MeasurementSamplesCompareChart.css';

const formatValue = (value: number) => formatNumber(value, 2);

/** A legend swatch of a sensor's line - its colour and its marker. */
const LineSwatch = ({ style }: { style: SensorStyle }) => (
  <svg
    width={18}
    height={10}
    aria-hidden="true"
    className="measurement-samples-swatch"
  >
    <line
      x1={1}
      x2={17}
      y1={5}
      y2={5}
      stroke={style.color}
      strokeWidth={2.5}
      strokeLinecap="round"
    />
    {style.marker === 'circle' && (
      <circle cx={9} cy={5} r={3.5} fill={style.color} />
    )}
    {style.marker === 'square' && (
      <rect x={5.5} y={1.5} width={7} height={7} fill={style.color} />
    )}
    {style.marker === 'diamond' && (
      <polygon points="9,0.5 13.5,5 9,9.5 4.5,5" fill={style.color} />
    )}
  </svg>
);

/** The line above the plots: how many measurements, the reset button and
 * the mean / average sigma over the sensors. */
export const CompareSummary = ({
  count,
  bands,
  graphDiv,
  testId,
}: {
  count: number;
  bands: CompareBands;
  graphDiv: HTMLElement | null;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap justify-content-between align-items-center mb-2">
      <div className="d-flex flex-wrap align-items-center gap-2">
        <small
          className="text-muted"
          data-testid={childTestId(testId, 'count')}
        >
          {t('measurement_compare_measurements_included')}: {count}
        </small>
        <PlotResetButton
          graphDiv={graphDiv}
          testId={childTestId(testId, 'reset-scale')}
        />
      </div>
      <small
        className="fw-semibold text-dark"
        data-testid={childTestId(testId, 'summary')}
      >
        {t('measurement_compare_mean_avg_sigma_summary', {
          mean: formatValue(meanOf(bands.mean)),
          avgSigma: formatValue(meanOf(bands.sigma)),
        })}
      </small>
    </div>
  );
};

const ACTIVE_GROUPS = [
  ['most', 'measurement_compare_add_most_active'],
  ['least', 'measurement_compare_add_least_active'],
] as const;

/** "Most / least active": shown while all of their group is shown. */
const ActiveGroupButtons = ({
  selection,
  testId,
}: {
  selection: SensorSelection;
  testId: string;
}) => {
  const { t } = useTranslation();
  const { activeSensors } = selection;
  if (!activeSensors.most.length) {
    return null;
  }
  return ACTIVE_GROUPS.map(([group, label]) => {
    const shown = selection.groupShown(activeSensors[group]);
    return (
      <Button
        key={group}
        size="sm"
        variant={shown ? 'primary' : 'outline-primary'}
        aria-pressed={shown}
        title={t('measurement_compare_activity_hint')}
        className="measurement-samples-button py-0"
        onClick={() => selection.toggleGroup(activeSensors[group])}
        data-testid={childTestId(testId, 'active-group')}
        data-test-key={group}
      >
        {t(label, { n: ACTIVE_SENSOR_COUNT })}
      </Button>
    );
  });
};

type SensorHistory = {
  /** The history is shown. */
  shown: boolean;
  onToggle: (() => void) | null;
  isLoading: boolean;
};

/** Loads the selected sensors' longer history, or drops it while shown. */
const SensorHistoryButton = ({
  history,
  noSensors,
  testId,
}: {
  history: SensorHistory;
  noSensors: boolean;
  testId: string;
}) => {
  const { t } = useTranslation();
  if (!history.onToggle) {
    return null;
  }
  return (
    <Button
      size="sm"
      variant={history.shown ? 'primary' : 'outline-primary'}
      aria-pressed={history.shown}
      title={t('measurement_compare_sensor_history_hint')}
      className="measurement-samples-button py-0"
      onClick={history.onToggle}
      disabled={history.isLoading || (!history.shown && noSensors)}
      data-testid={childTestId(testId, 'sensor-history')}
    >
      {history.isLoading && (
        <Spinner size="sm" animation="border" className="me-1" />
      )}
      {t('measurement_compare_sensor_history')}
    </Button>
  );
};

/** The buttons that pick the second plot's sensors. */
const SensorPickButtons = ({
  selection,
  history,
  testId,
}: {
  selection: SensorSelection;
  history: SensorHistory;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap align-items-center gap-2">
      <Button
        size="sm"
        variant="outline-secondary"
        className="measurement-samples-button py-0"
        onClick={() => selection.updateSensors([])}
        disabled={selection.selectedSensors.length === 0}
        data-testid={childTestId(testId, 'clear-sensors')}
      >
        {t('measurement_compare_clear_sensors')}
      </Button>
      <Button
        size="sm"
        variant="outline-secondary"
        className="measurement-samples-button py-0"
        onClick={selection.addRandomSensor}
        disabled={!selection.canAddRandom}
        title={t('measurement_compare_add_random_hint')}
        data-testid={childTestId(testId, 'add-random')}
      >
        {t('measurement_compare_add_random')}
      </Button>
      <ActiveGroupButtons selection={selection} testId={testId} />
      <SensorHistoryButton
        history={history}
        noSensors={selection.selectedSensors.length === 0}
        testId={testId}
      />
      <PlotHelp
        topic="sensors_over_time"
        className="ms-auto"
        testId={childTestId(testId, 'help-sensors-over-time')}
      />
    </div>
  );
};

type ChipProps = {
  sensor: number;
  selection: SensorSelection;
  sensorTitle: (sensor: number) => string;
  setHighlighted: (uid: string | null) => void;
  testId: string;
};

/** A shown sensor - hover highlights its line, ✕ removes it. */
const SensorChip = ({
  sensor,
  selection,
  sensorTitle,
  setHighlighted,
  testId,
}: ChipProps) => {
  const { t } = useTranslation();
  const style = selection.styleOf(sensor);
  const removeLabel = t('measurement_compare_sensor_click_remove', {
    sensor: sensorNumber(sensor),
  });
  return (
    <span
      className="measurement-samples-chip d-inline-flex align-items-center gap-1 rounded-pill bg-white"
      data-testid={childTestId(testId, 'sensor-chip')}
      data-test-key={sensor}
      style={{ borderColor: style.color }}
      onMouseEnter={() => setHighlighted(`sensor-${sensor}`)}
      onMouseLeave={() => setHighlighted(null)}
    >
      <LineSwatch style={style} />
      {sensorTitle(sensor)}
      <button
        type="button"
        className="measurement-samples-chip-remove btn btn-link p-0 px-1 text-muted text-decoration-none lh-1"
        title={removeLabel}
        aria-label={removeLabel}
        onClick={() => {
          setHighlighted(null);
          selection.toggleSensor(sensor);
        }}
        data-testid={childTestId(testId, 'sensor-chip-remove')}
        data-test-key={sensor}
      >
        ✕
      </button>
    </span>
  );
};

type ToolbarProps = Omit<ChipProps, 'sensor'> & {
  ref: Ref<HTMLDivElement>;
  /** Its place in the figure (follows the plot's margins). */
  style: CSSProperties;
  history: SensorHistory;
};

/** The second plot's controls, right above it in the figure (the plots
 * make room for their measured height, however many rows they wrap to):
 * the buttons that pick sensors, below them the shown ones. */
export const SensorToolbar = ({
  ref,
  style,
  history,
  ...chip
}: ToolbarProps) => {
  const { t } = useTranslation();
  const { selection, testId } = chip;
  return (
    <div
      ref={ref}
      className="measurement-samples-toolbar d-flex flex-column gap-1 pb-2"
      data-testid={childTestId(testId, 'sensor-toolbar')}
      style={style}
    >
      <SensorPickButtons
        selection={selection}
        history={history}
        testId={testId}
      />
      <div className="d-flex flex-wrap align-items-center gap-2">
        <small
          className="text-muted me-1"
          data-testid={childTestId(testId, 'selected-count')}
        >
          {t('measurement_compare_selected_sensors', {
            count: selection.selectedSensors.length,
          })}
        </small>
        {selection.selectedSensors.map((sensor) => (
          <SensorChip key={sensor} sensor={sensor} {...chip} />
        ))}
      </div>
    </div>
  );
};

/** While `s` is held: takes the drag over the time plots (`style`: their
 * place) and shows the dragged span. */
export const RangeOverlay = ({
  range,
  style,
  testId,
}: {
  range: RangeSelection;
  style: CSSProperties;
  testId: string;
}) => {
  const { t } = useTranslation();
  const { drag } = range;
  return (
    <div
      data-testid={childTestId(testId, 'range-overlay')}
      onPointerDown={range.onPointerDown}
      onPointerMove={range.onPointerMove}
      onPointerUp={range.onPointerUp}
      onPointerCancel={range.onPointerCancel}
      className="measurement-samples-range"
      style={style}
    >
      <span className="measurement-samples-hint measurement-samples-hint--range position-absolute bg-dark text-white rounded px-2 py-1 text-nowrap">
        {t('measurement_compare_range_select_hint')}
      </span>
      {drag && (
        <div
          className="measurement-samples-range-drag"
          data-testid={childTestId(testId, 'range-drag')}
          style={{
            left: Math.min(drag.start, drag.end),
            width: Math.abs(drag.end - drag.start),
          }}
        />
      )}
    </div>
  );
};
