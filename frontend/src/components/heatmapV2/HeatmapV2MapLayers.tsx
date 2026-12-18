/* Heatmap v2: the SVG layers of the map in image pixels - the measure
 * points, the course of the stored maxima and the current maxima. `unitPx`
 * is one CSS pixel in image pixels, so they keep their screen size. */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../../main/dateFormat';
import { metersToPixel, type Row } from './heatmapV2Model';
import type { MapTrack } from './heatmapV2PeakHistory';
import type { V2Plan } from './heatmapV2Types';
import type { Peak } from './potentialInterpolation';

/** A click on a layer's shape is not the start of a drag of the plan. */
const stopDrag = (event: ReactPointerEvent) => event.stopPropagation();

/** The hue of a selected point: (MP × 137.508°) mod 360 - independent of order and time (spec 8). */
const selectionHue = (nr: number) => (nr * 137.508) % 360;

/** A measure point's tooltip: number, name, value and place - and `excludedText` when it is excluded. */
const pointTitle = (row: Row, excludedText: string) =>
  `MP ${row.nr}${row.name ? ` (${row.name})` : ''}: ${row.value == null ? '—' : row.value.toFixed(2)} · x ${row.x_m.toFixed(2)} m, y ${row.y_m.toFixed(2)} m${row.excluded ? ` · ${excludedText}` : ''}`;

type PointLayerProps = {
  rows: Row[];
  showPoints: boolean;
  selected: ReadonlySet<number>;
  unitPx: number;
  onPointClick: (nr: number) => void;
};

/** The measure points - without `showPoints` only the selected and the excluded ones. */
export const PointLayer = ({ rows, showPoints, selected, unitPx, onPointClick }: PointLayerProps) => {
  const { t } = useTranslation();
  const points = rows.map((row) => {
    const isSelected = selected.has(row.nr);
    if (!showPoints && !isSelected && !row.excluded) return null;
    return (
      <circle
        key={row.nr}
        cx={row.px}
        cy={row.py}
        r={(isSelected ? 6 : 4) * unitPx}
        className={row.excluded ? 'heatmap-v2-point heatmap-v2-point--excluded' : 'heatmap-v2-point'}
        stroke={isSelected ? `hsl(${selectionHue(row.nr)}, 70%, 42%)` : undefined}
        strokeWidth={(isSelected ? 3 : 1) * unitPx}
        onPointerDown={stopDrag}
        onClick={() => onPointClick(row.nr)}
      >
        <title>{pointTitle(row, t('heatmap_v2_excluded'))}</title>
      </circle>
    );
  });
  return <>{points}</>;
};

type TrackLayerProps = {
  plan: V2Plan;
  tracks: MapTrack[];
  unitPx: number;
  onTrackClick?: (track: number) => void;
};

/** One track: a haloed line, a dot per snapshot (the last one larger), its name at the end. */
const TrackPath = ({ plan, track, unitPx, onTrackClick }: Omit<TrackLayerProps, 'tracks'> & { track: MapTrack }) => {
  const pixels = track.path.map((at) => metersToPixel(plan, at.x, at.y));
  const line = pixels.map(({ px, py }) => `${px},${py}`).join(' ');
  const last = pixels[pixels.length - 1];
  const first = track.path[0];
  const end = track.path[track.path.length - 1];
  const className = ['heatmap-v2-track', track.conspicuous && 'heatmap-v2-track--conspicuous', track.selected && 'heatmap-v2-track--selected']
    .filter(Boolean)
    .join(' ');
  return (
    <g className={className} onPointerDown={stopDrag} onClick={() => onTrackClick?.(track.track)} data-testid="heatmap-v2-track">
      <title>{`T${track.track} · ${track.path.length} × · ${formatDate(first.at)} – ${formatDate(end.at)}`}</title>
      <polyline className="heatmap-v2-track-halo" points={line} strokeWidth={(track.selected ? 7 : 5) * unitPx} />
      <polyline className="heatmap-v2-track-line" points={line} strokeWidth={(track.selected ? 3.5 : 2) * unitPx} />
      {pixels.map(({ px, py }, index) => (
        <circle key={index} className="heatmap-v2-track-dot" cx={px} cy={py} r={(index === pixels.length - 1 ? 4 : 2) * unitPx} />
      ))}
      <text x={last.px + 8 * unitPx} y={last.py + 4 * unitPx} fontSize={12 * unitPx}>{`T${track.track}`}</text>
    </g>
  );
};

/** The course of the stored maxima, one path per track. */
export const TrackLayer = ({ tracks, ...rest }: TrackLayerProps) => (
  <>
    {tracks.map((track) => (
      <TrackPath key={`t${track.track}`} track={track} {...rest} />
    ))}
  </>
);

/** The current maxima M1, M2, ... as rings. */
export const PeakLayer = ({ plan, peaks, unitPx }: { plan: V2Plan; peaks: Peak[]; unitPx: number }) => (
  <>
    {peaks.map((peak, index) => {
      const { px, py } = metersToPixel(plan, peak.x, peak.y);
      return (
        <g key={`m${index}`} className="heatmap-v2-peak">
          <circle cx={px} cy={py} r={9 * unitPx} strokeWidth={2.5 * unitPx} />
          <text x={px + 11 * unitPx} y={py - 9 * unitPx} fontSize={13 * unitPx}>{`M${index + 1}`}</text>
        </g>
      );
    })}
  </>
);
