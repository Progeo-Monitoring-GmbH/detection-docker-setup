import {
  plotToWorld,
  toScreen,
  type View,
  type WorldSize,
} from './heatmapCanvas';
import { plotTransform } from './heatmapChart';
import type { SensorHeatmapLocation } from './sensorHeatmapTypes';
import { repeatedTestId } from '../../testIds';
import './SuspicionMarkers.css';

/**
 * The computed suspicion points (main/computedSuspicion.ts)
 * as lettered rings over the heatmap - an HTML layer above the canvas,
 * placed with the heatmap's view, so it follows zoom and pan. It takes no
 * pointer input: the plan stays draggable under it.
 */
export type SuspicionPlanMarker = {
  id: string;
  /** Normalized position - the coordinates of the heatmap's sensor_points. */
  x: number;
  y: number;
  /** The Lageplan (view) it lies on. */
  lageplan: number | null;
  /** "A", "B", ... - the same as in the list. */
  label: string;
  state: 'neu' | 'quittiert' | 'geloest';
  /** 0..1 of the strongest point: the ring's size. */
  strength: number;
  /** When it was detected (ms): its first and last reading over the
   * threshold - the heatmap shows it only on these frames
   * (suspicionsAtFrame). Unknown (null/left out): on every frame. */
  seenFrom?: number | null;
  seenUntil?: number | null;
  /** smartex® mx-va / mx-al: the segments over the threshold (outlines as
   * fractions of the plan image, strongest first) - outlined instead of
   * the ring, the letter at `badge` (the strongest one's middle, a
   * fraction of the plan image too). */
  segments?: Array<Array<[number, number]>>;
  badge?: [number, number];
};

export type PlacedSuspicionMarker = SuspicionPlanMarker & {
  /** World position of the ring - of the letter on a segment marker. */
  wx: number;
  wy: number;
  /** The segments' outlines in world coordinates. */
  segmentsWorld?: Array<Array<[number, number]>>;
};

/** A fraction of the plan image -> world (image pixel) coordinates, as the
 * heat limitations are drawn (heatLimitations.toWorldPoint). */
const fractionToWorld = ([fx, fy]: [number, number], world: WorldSize): [number, number] => [
  fx * world.width,
  fy * world.height,
];

/** World (plan image pixel) positions of the markers - with the same
 * alignment SensorHeatmap2D places its sensors with (plotSensors +
 * chartLayout): y mirrored unless the plan is flipped. */
export const placeSuspicionMarkers = (
  markers: SuspicionPlanMarker[] | undefined,
  location: SensorHeatmapLocation | null,
  imageSize: { width: number; height: number } | null,
  flipY: boolean,
  world: WorldSize,
): PlacedSuspicionMarker[] => {
  if (!markers?.length) {
    return [];
  }
  const { toPlotX, toPlotY } = plotTransform(location, imageSize);
  return markers
    .filter((marker) => Number.isFinite(marker.x) && Number.isFinite(marker.y))
    .map((marker) => {
      if (marker.segments?.length && marker.badge) {
        const [wx, wy] = fractionToWorld(marker.badge, world);
        return {
          ...marker,
          wx,
          wy,
          segmentsWorld: marker.segments.map((outline) =>
            outline.map((corner) => fractionToWorld(corner, world)),
          ),
        };
      }
      const [wx, wy] = plotToWorld(
        toPlotX(marker.x),
        toPlotY(flipY ? marker.y : 1 - marker.y),
        world,
      );
      return { ...marker, wx, wy };
    });
};

/** Ring diameter in screen pixels: 22 for the weakest, 40 for the strongest. */
export const markerSize = (strength: number) =>
  Math.round(22 + 18 * Math.max(0, Math.min(1, strength)));

type SuspicionMarkersOverlayProps = {
  markers: PlacedSuspicionMarker[];
  /** The marker pointed out (its id, e.g. its lane on the slider hovered) -
   * a highlight border, on top of the others. */
  highlighted?: string | null;
  view: View;
  width: number;
  height: number;
};

/** The segments of the segment markers (mx-va / mx-al), outlined in the
 * marker's colour - under the letters. */
const SuspicionSegmentOutlines = ({
  markers,
  highlighted,
  view,
  width,
  height,
}: Omit<SuspicionMarkersOverlayProps, 'highlighted'> & { highlighted: string | null }) => {
  const outlined = markers.filter((marker) => marker.segmentsWorld?.length);
  if (!outlined.length) {
    return null;
  }
  return (
    <svg className="suspicion-segments" width={width} height={height}>
      {outlined.map((marker) =>
        marker.segmentsWorld?.map((outline, index) => (
          <polygon
            key={`${marker.id}-${index}`}
            points={outline
              .map(([wx, wy]) => toScreen(view, wx, wy).join(','))
              .join(' ')}
            className={`suspicion-segment suspicion-segment--${marker.state}${
              marker.id === highlighted ? ' is-highlighted' : ''
            }`}
            {...repeatedTestId('suspicion-segment', marker.id)}
          />
        )),
      )}
    </svg>
  );
};

const SuspicionMarkersOverlay = ({
  markers,
  highlighted = null,
  view,
  width,
  height,
}: SuspicionMarkersOverlayProps) => (
  <div className="suspicion-markers" aria-hidden="true">
    <SuspicionSegmentOutlines
      markers={markers}
      highlighted={highlighted}
      view={view}
      width={width}
      height={height}
    />
    {markers.map((marker) => {
      const [sx, sy] = toScreen(view, marker.wx, marker.wy);
      if (sx < -40 || sy < -40 || sx > width + 40 || sy > height + 40) {
        return null;
      }
      if (marker.segmentsWorld?.length) {
        // A segment marker: only its letter, in the segment's middle.
        return (
          <div
            key={marker.id}
            className={`suspicion-badge suspicion-marker--${marker.state}${
              marker.id === highlighted ? ' is-highlighted' : ''
            }`}
            style={{ left: sx, top: sy }}
            {...repeatedTestId('suspicion-marker', marker.id)}
          >
            <span className="suspicion-marker-label">{marker.label}</span>
          </div>
        );
      }
      const size = markerSize(marker.strength);
      return (
        <div
          key={marker.id}
          className={`suspicion-marker suspicion-marker--${marker.state}${
            marker.id === highlighted ? ' is-highlighted' : ''
          }`}
          // Position and size follow the view - the only inline values.
          style={{ left: sx, top: sy, width: size, height: size }}
          {...repeatedTestId('suspicion-marker', marker.id)}
        >
          <span className="suspicion-marker-label">{marker.label}</span>
        </div>
      );
    })}
  </div>
);

export default SuspicionMarkersOverlay;
