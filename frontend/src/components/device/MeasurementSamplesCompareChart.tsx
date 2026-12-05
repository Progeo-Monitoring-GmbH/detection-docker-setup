import React from 'react';
import { Card } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../../main/dateFormat';
import { childTestId } from '../../testIds';
import FrameSlider from './FrameSlider';
import MeasurementSamplesCompareFigure from './MeasurementSamplesCompareFigure';
import { CompareSummary } from './MeasurementSamplesCompareParts';
import { upperRangesOf } from './measurementSamplesCompareData';
import SensorColumnsPlot from './SensorColumnsPlot';
import {
  type CompareModel,
  type MeasurementSamplesCompareChartProps,
  useCompareModel,
} from './useMeasurementSamplesCompare';
import './MeasurementSamplesCompareChart.css';

// Kept importable from here (the chart's row type and sensor toggle).
export type { MeasurementCompareRow } from './measurementSamplesCompareData';
export { toggledSensor } from './measurementSamplesCompareData';

type SectionProps = {
  chart: MeasurementSamplesCompareChartProps;
  model: CompareModel;
  testId: string;
};

/** The first plot: per sensor the period's spread - and, with the slider,
 * its measurement. A click on a sensor adds it to the second plot. */
const CompareSensorColumns = ({ chart, model, testId }: SectionProps) => {
  const { t } = useTranslation();
  const { bands, scaled, selection } = model;
  const { frames, currentFrame } = model.slider;
  const upperRanges = React.useMemo(
    () => upperRangesOf(frames, bands, scaled.maskLines),
    [frames, bands, scaled.maskLines],
  );
  if (!bands.mean.length && currentFrame == null) {
    return null;
  }
  return (
    <SensorColumnsPlot
      count={bands.mean.length || currentFrame?.ep.length || 0}
      spread={bands}
      current={currentFrame}
      currentLabel={
        currentFrame
          ? `${t('measurement_compare_measurement_datetime_label')}: ${formatDate(currentFrame.ms, 'dateTimeSeconds')}`
          : null
      }
      masks={scaled.maskLines}
      threshold={scaled.threshold}
      sensorThresholds={scaled.sensorThresholds}
      ratioScale={scaled.ratioScale}
      disabledSensors={chart.disabledSensors ?? null}
      selected={selection.selectedSensors}
      highlighted={chart.highlightedSensors ?? null}
      colorOf={(sensor) => selection.styleOf(sensor).color}
      onToggleSensor={selection.toggleSensor}
      yRange={upperRanges.base}
      yRangeWithSum={upperRanges.withSum}
      naming={chart.sensorNaming ?? null}
      testId={childTestId(testId, 'columns')}
    />
  );
};

/** The chart's parts top to bottom: the summary, the time slider, the
 * first plot (per sensor) and the time plots. */
const CompareChartContent = ({
  chart,
  testId,
}: Omit<SectionProps, 'model'>) => {
  const model = useCompareModel(chart);
  const { slider } = model;
  const showSlider =
    chart.frameSlider && !chart.hideFrameSlider && slider.frames.length > 0;
  return (
    <>
      <CompareSummary
        count={model.measurementCount}
        bands={model.bands}
        graphDiv={model.graphDiv}
        testId={testId}
      />
      {showSlider && (
        <FrameSlider
          id="measurement-compare-timestamp"
          timestamps={slider.sliderTimestamps}
          index={slider.frameIndex}
          onChange={slider.selectFrame}
          playKey={chart.sliderPlayKey ?? true}
          visibleRange={model.zoom.visibleRange}
          testId={childTestId(testId, 'frame-slider')}
        />
      )}
      <CompareSensorColumns chart={chart} model={model} testId={testId} />
      <MeasurementSamplesCompareFigure
        chart={chart}
        model={model}
        testId={testId}
      />
    </>
  );
};

const MeasurementSamplesCompareChart = (
  props: MeasurementSamplesCompareChartProps,
) => {
  const { hideChrome = false, testId = 'measurement-compare' } = props;
  const content = <CompareChartContent chart={props} testId={testId} />;
  if (hideChrome) {
    return content;
  }
  return (
    <Card className="border-0 shadow-sm p-3" data-testid={testId}>
      <Card.Body>{content}</Card.Body>
    </Card>
  );
};

export default MeasurementSamplesCompareChart;
