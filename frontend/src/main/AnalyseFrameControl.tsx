import { type ReactNode } from 'react';
import { Button, Spinner } from 'react-bootstrap';
import { XLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import FrameSlider, { type EventLanes } from '../components/device/FrameSlider';
import type { KeyHint } from '../components/ui/KeyHints';
import UsageHelp from '../components/ui/UsageHelp';
import PillSelect from '../components/ui/kit/PillSelect';
import { MEAN_WINDOWS } from './analyseSmoothing';
import type { CompareOffset } from './analyseCompare';
import type { ProfileRange } from './NoiseProfilePanel';
import type { TimeRange } from './timeRanges';
import TimeRangeSelect from './TimeRangeSelect';

const RESOLUTIONS = [300, 600, 1000, 2000] as const;
const STICKY_TOP = 0;
const STICKY_TOP_MOBILE = 60;

type AnalyseFrameControlProps = {
  mobile: boolean;
  isSmartexIo: boolean;
  rangeOptions: TimeRange[];
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  resolution: number;
  onResolutionChange: (resolution: number) => void;
  meanWindow: number;
  onMeanWindowChange: (window: number) => void;
  compareOptions: readonly CompareOffset[];
  compare: CompareOffset | null;
  onCompareChange: (days: number | null) => void;
  loading: boolean;
  hasLoadedData: boolean;
  noiseBadge: ReactNode;
  frameSeconds: number[];
  frameIndex: number;
  onTimeChange: (time: number | null) => void;
  /** Staff: the measure events found in the period - lanes on the slider. */
  events?: EventLanes | null;
  chartZoom: { from: number; to: number } | null;
  /** Spans a device sent nothing for over 24 h - gray on the slider. */
  offlineSpans?: { from: number; to: number }[];
  selection: ProfileRange | null;
  onSelectionChange?: (selection: ProfileRange | null) => void;
  keyHints: KeyHint[];
  tips: string[];
  /** Staff: the slider's moment as a measure event (MarkPointEvent). */
  markPoint?: ReactNode;
};

/** The leak data's settings: the heatmap resolution, the moving mean and the comparison. */
const LeakSettings = ({
  resolution,
  onResolutionChange,
  meanWindow,
  onMeanWindowChange,
  compareOptions,
  compare,
  onCompareChange,
}: AnalyseFrameControlProps) => {
  const { t } = useTranslation();
  return (
    <>
      <PillSelect
        testId="analyse-resolution"
        label={t('analyse_resolution')}
        title={t('analyse_resolution_hint')}
        options={RESOLUTIONS.map((value) => ({
          value: String(value),
          label: t('analyse_resolution_option', { count: value }),
        }))}
        value={String(resolution)}
        onChange={(value) => onResolutionChange(Number(value))}
      />
      <PillSelect
        testId="analyse-mean"
        label={t('analyse_mean')}
        title={t('analyse_mean_hint')}
        options={MEAN_WINDOWS.map((value) => ({
          value: String(value),
          label:
            value === 1
              ? t('analyse_mean_off')
              : t('analyse_mean_option', { count: value }),
        }))}
        value={String(meanWindow)}
        onChange={(value) => onMeanWindowChange(Number(value))}
      />
      <CompareSelect
        compareOptions={compareOptions}
        compare={compare}
        onCompareChange={onCompareChange}
      />
    </>
  );
};

/** The period to compare with - and ending the comparison. */
const CompareSelect = ({
  compareOptions,
  compare,
  onCompareChange,
}: Pick<
  AnalyseFrameControlProps,
  'compareOptions' | 'compare' | 'onCompareChange'
>) => {
  const { t } = useTranslation();
  return (
    <>
      <PillSelect
        testId="analyse-compare-select"
        label={t('analyse_compare')}
        title={
          compareOptions.length
            ? t('analyse_compare_hint')
            : t('analyse_compare_unavailable')
        }
        options={[
          { value: '', label: t('analyse_compare_none') },
          ...compareOptions.map((offset) => ({
            value: String(offset.days),
            label: t(`analyse_compare_${offset.key}`),
          })),
        ]}
        value={compare ? String(compare.days) : ''}
        onChange={(value) => onCompareChange(value ? Number(value) : null)}
      />
      {compare && (
        <Button
          size="sm"
          variant="outline-secondary"
          className="d-inline-flex align-items-center gap-1 py-0 analyse-compare-end"
          onClick={() => onCompareChange(null)}
          data-testid="analyse-compare-end"
        >
          <XLg size={11} />
          {t('analyse_compare_end')}
        </Button>
      )}
    </>
  );
};

/** The period and its settings, the loading spinner, the noise badge and the usage help. */
const RangeToolbar = (props: AnalyseFrameControlProps) => {
  const { isSmartexIo, loading, hasLoadedData, frameSeconds } = props;
  return (
    <div className="d-flex flex-wrap align-items-center gap-2">
      <TimeRangeSelect
        testId="analyse-range"
        ranges={props.rangeOptions}
        value={props.range}
        onChange={props.onRangeChange}
      />
      {!isSmartexIo && <LeakSettings {...props} />}
      {!isSmartexIo && loading && hasLoadedData && (
        <Spinner
          size="sm"
          animation="border"
          className="text-muted"
          data-testid="analyse-range-loading"
        />
      )}
      {props.noiseBadge}
      {frameSeconds.length > 0 && props.markPoint}
      {frameSeconds.length > 0 && (
        <span className="ms-auto">
          <UsageHelp
            id="analyse-usage-help"
            hints={props.keyHints}
            tips={props.tips}
            testId="analyse-usage-help"
          />
        </span>
      )}
    </div>
  );
};

const AnalyseFrameControl = (props: AnalyseFrameControlProps) => {
  const { t } = useTranslation();
  const { mobile, isSmartexIo, frameSeconds, selection, onSelectionChange } =
    props;
  const rangeToolbar = <RangeToolbar {...props} />;
  return (
    <div
      data-testid="analyse-frame-slider"
      className="px-3 analyse-frame-slider"
      style={{ top: mobile ? STICKY_TOP_MOBILE : STICKY_TOP }}
    >
      {frameSeconds.length > 0 ? (
        <FrameSlider
          id="analyse-frame"
          timestamps={frameSeconds}
          index={props.frameIndex}
          onChange={(index) => props.onTimeChange(frameSeconds[index] * 1000)}
          events={props.events ?? null}
          visibleRange={isSmartexIo ? null : props.chartZoom}
          toolbar={rangeToolbar}
          selection={selection}
          onSelectionChange={
            selection != null || onSelectionChange
              ? (value) => onSelectionChange?.(value)
              : undefined
          }
          selectionLabel={t('noise_profile_range_band')}
          offlineSpans={props.offlineSpans}
          offlineLabel={t('analyse_offline_span')}
        />
      ) : (
        <div
          className="d-flex flex-wrap align-items-center gap-2 py-3"
          data-testid="analyse-range-toolbar"
        >
          {rangeToolbar}
        </div>
      )}
    </div>
  );
};

export default AnalyseFrameControl;
