import { Alert, Button, ButtonGroup, Form, Spinner, Table } from 'react-bootstrap';
import { PauseFill, PlayFill, SkipBackwardFill, SkipEndFill, SkipStartFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../../main/dateFormat';
import HeatmapV2Table from './HeatmapV2Table';
import HeatmapV2Tracks from './HeatmapV2Tracks';
import { isPercent, tableFileName, withExclusion } from './heatmapV2Derived';
import { legendTicks, tableRows, type ColorSettings, type Display, type Row } from './heatmapV2Model';
import type { HeatmapTracks } from './heatmapV2PeakHistory';
import type { TimeMode, V2Frame, V2Response } from './heatmapV2Types';
import { color, type Validation } from './potentialInterpolation';
import type { Playback } from './useHeatmapV2Time';

/** A time with seconds, or a dash. */
const timeText = (ms: number | null | undefined) => (ms != null ? formatDate(ms, 'dateTimeSeconds') : '—');

/** The colour scale with five ticks, the unit and what the map is made of. */
export const Legend = ({
  settings,
  range,
  gradientLimit,
  unit,
  lines,
}: {
  settings: ColorSettings;
  range: { min: number; max: number };
  gradientLimit: number;
  unit: string;
  lines: string[];
}) => {
  const stops = [0, 1 / 3, 2 / 3, 1].map((t) => `rgb(${color(t).join(',')}) ${t * 100}%`).join(', ');
  const percent = isPercent(settings.display);
  return (
    <div className="heatmap-v2-legend" data-testid="heatmap-v2-legend">
      <div className="heatmap-v2-legend-bar" style={{ background: `linear-gradient(to right, ${stops})` }} />
      <div className="heatmap-v2-legend-ticks">
        {legendTicks(settings, range, gradientLimit).map(({ t, value }) => (
          <span key={t}>{percent ? `${Math.round(value * 100)} %` : value.toFixed(Math.abs(value) < 10 ? 2 : 1)}</span>
        ))}
      </div>
      <div className="heatmap-v2-legend-unit">{unit}</div>
      {lines.map((line) => (
        <div key={line} className="heatmap-v2-legend-line">
          {line}
        </div>
      ))}
    </div>
  );
};

/** The cross validation: every site left out once, the five methods' errors (spec 7.2). */
export const ValidationResult = ({ validation, percent }: { validation: Validation; percent: boolean }) => {
  const { t } = useTranslation();
  const factor = percent ? 100 : 1;
  const rows = [...validation.rows].sort((a, b) => a.sum - b.sum);
  return (
    <div className="heatmap-v2-validation" data-testid="heatmap-v2-validation">
      <div className="small">
        {t('heatmap_v2_cv_counts', { used: validation.used, outside: validation.outside, failed: validation.failed })}
      </div>
      {validation.used > 0 && (
        <Table size="sm" className="mb-0">
          <thead>
            <tr>
              <th>{t('heatmap_v2_method')}</th>
              <th>MAE</th>
              <th>Max</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.method}>
                <td>{t(`heatmap_v2_method_${row.method}`)}</td>
                <td>
                  <strong>{((row.sum / validation.used) * factor).toFixed(3)}</strong>
                </td>
                <td>{(row.max * factor).toFixed(3)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
};

/** What the frame shows: the quantity, the plan and its time (or T1 and T2 of the difference). */
export const FrameInfo = ({ meta, planName }: { meta: V2Frame['meta']; planName: string | null | undefined }) => {
  const { t } = useTranslation();
  return (
    <div className="heatmap-v2-frameinfo" data-testid="heatmap-v2-frameinfo">
      <div>
        <strong>{meta.value_label}</strong> · {planName}
      </div>
      {meta.mode === 'difference' ? (
        <div>
          {t('heatmap_v2_difference_info', {
            t1: timeText(meta.from),
            t2: timeText(meta.to),
            n1: meta.count_t1 ?? 0,
            n2: meta.count_t2 ?? 0,
          })}{' '}
          <strong>{meta.direction === 'd-' ? 'T1 − T2' : 'T2 − T1'}</strong>
        </div>
      ) : (
        <div>
          <strong>{timeText(meta.to)}</strong>{' '}
          {t('heatmap_v2_window_info', {
            count: meta.available_count ?? 0,
            from: timeText(meta.from),
          })}
        </div>
      )}
    </div>
  );
};

/** The animation's player: first, previous, play/pause, next and the frame list (only with several frames). */
export const Player = ({ mode, playback }: { mode: TimeMode; playback: Playback }) => {
  const { t } = useTranslation();
  const { frames, frameCount, frameIndex, setFrameIndex, playing, setPlaying } = playback;
  if (mode !== 'animation' || frameCount <= 1) return null;
  return (
    <div className="heatmap-v2-player" data-testid="heatmap-v2-player">
      <ButtonGroup size="sm">
        <Button variant="outline-secondary" onClick={() => setFrameIndex(0)} aria-label={t('heatmap_v2_first')}>
          <SkipBackwardFill aria-hidden />
        </Button>
        <Button variant="outline-secondary" onClick={() => setFrameIndex((i) => Math.max(0, i - 1))} aria-label={t('heatmap_v2_previous')}>
          <SkipStartFill aria-hidden />
        </Button>
        <Button
          variant="outline-secondary"
          onClick={() => {
            if (!playing && frameIndex >= frameCount - 1) setFrameIndex(0);
            setPlaying(!playing);
          }}
          aria-label={playing ? t('heatmap_v2_pause') : t('heatmap_v2_play')}
          data-testid="heatmap-v2-play"
        >
          {playing ? <PauseFill aria-hidden /> : <PlayFill aria-hidden />}
        </Button>
        <Button variant="outline-secondary" onClick={() => setFrameIndex((i) => Math.min(frameCount - 1, i + 1))} aria-label={t('heatmap_v2_next')}>
          <SkipEndFill aria-hidden />
        </Button>
      </ButtonGroup>
      <Form.Select
        size="sm"
        className="heatmap-v2-frame-select"
        value={frameIndex}
        onChange={(event) => {
          setPlaying(false);
          setFrameIndex(Number(event.target.value));
        }}
      >
        {frames.map((item, index) => (
          <option key={item.meta.to ?? index} value={index}>
            {`${index + 1}/${frameCount} · ${timeText(item.meta.to)}`}
          </option>
        ))}
      </Form.Select>
    </div>
  );
};

type StatusAlertsProps = {
  /** The server's reason why there is no heatmap. */
  problem: { code: string } | null;
  surface: boolean;
  /** Why the field on the main thread failed ('few': too few points). */
  fitError: string | null;
  gridError: string | null;
  loading: boolean;
  hasData: boolean;
};

/** Why there is no map, why there is no surface, or that the first answer is on its way. */
export const StatusAlerts = ({ problem, surface, fitError, gridError, loading, hasData }: StatusAlertsProps) => {
  const { t } = useTranslation();
  const problemText = problem && t(`heatmap_v2_problem_${problem.code}`, { defaultValue: t('heatmap_v2_problem_failed') });
  const modelError = surface && fitError ? (fitError === 'few' ? t('heatmap_v2_few_points') : fitError) : gridError;
  return (
    <>
      {problemText && (
        <Alert variant={problem?.code === 'no_data' ? 'info' : 'warning'} className="heatmap-v2-alert" data-testid="heatmap-v2-problem">
          {problemText}
        </Alert>
      )}
      {modelError && !problem && (
        <Alert variant="warning" className="heatmap-v2-alert" data-testid="heatmap-v2-model-error">
          {modelError}
        </Alert>
      )}
      {loading && !hasData && !problem && (
        <div className="heatmap-v2-wait">
          <Spinner animation="border" size="sm" /> {t('ui_loading')}
        </div>
      )}
    </>
  );
};

type TableAreaProps = {
  data: V2Response | null;
  meta: V2Frame['meta'] | null;
  rows: Row[];
  threshold: number | null;
  selected: ReadonlySet<number>;
  excluded: ReadonlySet<number>;
  estimates: Map<number, number>;
  display: Display;
  onSelect: (nr: number) => void;
  saveExclusions: (points: number[]) => void;
  /** The permission - excluding needs the exclusions loaded as well. */
  canExclude: boolean;
  exclusionsKnown: boolean;
};

/** The frame's points as a table: values, estimates, exclusions and the CSV. */
export const TableArea = ({ data, meta, rows, threshold, selected, excluded, saveExclusions, canExclude, exclusionsKnown, ...props }: TableAreaProps) => {
  if (!data || !meta) return null;
  return (
    <div className="heatmap-v2-table">
      <HeatmapV2Table
        rows={tableRows(rows, threshold, selected)}
        estimates={props.estimates}
        display={props.display}
        drawing={data.drawing}
        selected={selected}
        onSelect={props.onSelect}
        onExclude={(nr, exclude) => saveExclusions(withExclusion(excluded, nr, exclude))}
        canExclude={canExclude && exclusionsKnown}
        valueLabel={meta.value_label}
        unit={meta.value_unit}
        qualityUnit={meta.quality_unit}
        fileName={tableFileName(data.location_id, props.display, meta)}
      />
    </div>
  );
};

/** The course of the stored maxima below the map (staff, switched on). */
export const TracksArea = ({ tracks }: { tracks: HeatmapTracks }) => {
  if (!tracks.show) return null;
  return (
    <div className="heatmap-v2-tracks-area">
      <HeatmapV2Tracks
        history={tracks.history}
        loading={tracks.loading}
        failed={tracks.failed}
        filter={tracks.trackFilter}
        onFilter={tracks.setTrackFilter}
        selected={tracks.selectedTrack}
        onSelect={tracks.setSelectedTrack}
      />
    </div>
  );
};

/** Saving the exclusions or loading - beside the controls. */
export const LoadStatus = ({ saving, loading }: { saving: boolean; loading: boolean }) => {
  const { t } = useTranslation();
  if (!saving && !loading) return null;
  return (
    <div className="small text-muted">
      <Spinner animation="border" size="sm" /> {saving ? t('heatmap_v2_saving') : t('ui_loading')}
    </div>
  );
};
