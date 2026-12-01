import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { getBackendUrl } from '../../backendUrl';
import { alarmHeatColor } from '../../main/alarmUtils';
import CursorTooltip, { TooltipRow } from '../ui/CursorTooltip';
import HeatmapDisplayControls from './HeatmapDisplayControls';
import { alignmentBaseScale } from '../ui/ImageCanvasStage';
import {
  isZoomWheel,
  TWO_FINGER_TOUCH_ACTION,
  useTwoFingerTouch,
  useWheelHint,
  WheelZoomHint,
} from '../ui/wheelZoom';
import {
  fittedPlanHeight,
  fullBox,
  isFull,
  panBox,
  type ViewBox,
  viewBoxAttribute,
  zoomBox,
} from './planViewBox';
import SensorTooltip from './SensorTooltip';
import type { SuspicionPlanMarker } from './SuspicionMarkers';
import ZoomControls from './ZoomControls';
import { DISABLED_SENSOR_FILL } from './disabledSensors';
import { childTestId, repeatedTestId } from '../../testIds';
import { useLatestRef } from '../ui/useLatestRef';
import './LageplanZoneOverlay.css';

export type LageplanZonePoint = {
  pos: number;
  /** Normalized position on the plan image (0..1, y downwards). */
  x: number;
  y: number;
  /** Sensor or zone name (ProgeoMeasurePoint.name). */
  name: string | null;
  /** Joins points into one line/segment; defaults to `name`. */
  group?: string | null;
  /** Label of that line/segment; defaults to `name`. */
  groupLabel?: string | null;
  value: number | null;
  threshold: number | null;
  /** Switched off: gray, never over its threshold (disabledSensors.ts). */
  disabled?: boolean;
  /** Position in meters; null while the plan isn't calibrated. */
  meters?: [number, number] | null;
  /** smartex® dm: the end of the sensor's band line (normalized like x/y) -
   * the sensor is drawn as that line from x/y. */
  end?: [number, number] | null;
  /** segments: the sensor's measuring field (smartex® mx-va, mxFields.ts) -
   * fractions of the plan image (y down), not moved by the alignment. Its
   * segment is drawn as this outline instead of the area around its sensors. */
  shape?: Array<[number, number]> | null;
};

/** The Lageplan's alignment of its measure points (set in the Lageplan
 * wizard, ImageCanvasStage): offsets in wizard canvas pixels, scales, flip. */
export type PlanPointAlignment = {
  offset_x?: number | null;
  offset_y?: number | null;
  scale_x?: number | null;
  scale_y?: number | null;
  flip_y?: boolean | null;
};

/**
 * - lines: the points of a group, in sensor order, joined by a line (one
 *   physical run of sensors) - smartex® dm.
 * - segments: one filled area per group around its sensors - smartex® mx-va,
 *   mx-al; a group whose points carry a `shape` (an mx-va measuring field
 *   read from the plan PDF) is drawn as that outline.
 * - points: every sensor a dot with its name - smartex® vt.
 */
export type LageplanOverlayMode = 'lines' | 'segments' | 'points';

type LageplanZoneOverlayProps = {
  imageUrl: string | null;
  points: LageplanZonePoint[];
  /** The overlay's height - with `fitWidth` its upper bound. */
  height?: number;
  /**
   * As tall as the plan needs to fill the card's width (fittedPlanHeight),
   * at most `height` - no empty bands beside a wide plan.
   */
  fitWidth?: boolean;
  mode?: LageplanOverlayMode;
  /** Where the points lie on the plan image (the shown Lageplan's alignment). */
  alignment?: PlanPointAlignment | null;
  /** A click (not a drag) on a sensor or dm band, with its pos. */
  onPointClick?: (pos: number) => void;
  /** A sensor (pos) to point out - an orange ring (a dm band: its line),
   * e.g. the one hovered in a Verdachtsstelle's sensor list. */
  highlightedPosition?: number | null;
  /** The sensor (pos) selected on the plan (the one clicked) - a white ring
   * (a dm band: its line), as on the heatmap. */
  selectedPosition?: number | null;
  /** The computed suspicion points - lettered rings, as on the heatmap
   * (SuspicionMarkers.tsx); their x/y are those of the sensors. */
  suspicions?: SuspicionPlanMarker[];
  /** The suspicion point pointed out (its id) - a highlight border. */
  highlightedSuspicion?: string | null;
  /**
   * data-testid of the overlay; its parts are "<testId>-plan", "-zoom",
   * "-tooltip", ... With the default the sensors keep their own ids
   * ("zone-point", "zone-line", "zone-band", "zone-segment"; key: pos or
   * group); with another one they are scoped under it too.
   */
  testId?: string;
};

const DEFAULT_TEST_ID = 'lageplan-zone';

/**
 * Normalized point -> fraction of the plan image (y downwards), as the
 * alignment wizard draws it: offset (canvas pixels at alignmentBaseScale)
 * plus the coordinate scaled, y mirrored with flip_y. Offsets need the
 * image size; without it they are left out.
 */
export const alignedFraction = (
  [x, y]: [number, number],
  alignment: PlanPointAlignment | null | undefined,
  imageSize: [number, number] | null,
): [number, number] => {
  const scaleX = alignment?.scale_x || 1;
  const scaleY = alignment?.scale_y || 1;
  const base = imageSize ? alignmentBaseScale(imageSize[0], imageSize[1]) : 0;
  const offsetX =
    imageSize && base ? (alignment?.offset_x ?? 0) / (imageSize[0] * base) : 0;
  const offsetY =
    imageSize && base ? (alignment?.offset_y ?? 0) / (imageSize[1] * base) : 0;
  return [
    offsetX + x * scaleX,
    offsetY + (alignment?.flip_y ? 1 - y : y) * scaleY,
  ];
};

/** A group drawn as one sensor's band line. */
const isBand = (group: ZoneGroup, mode: LageplanOverlayMode) =>
  mode === 'lines' && group.points.length === 1 && group.points[0].end != null;

type ZoneGroup = {
  key: string;
  label: string | null;
  points: LageplanZonePoint[];
  isOver: boolean;
  /** Highest current value of the group's sensors, with its threshold. */
  color: string;
};

type Hover = {
  cursorX: number;
  cursorY: number;
  width: number;
  height: number;
} & (
  | { kind: 'point'; point: LageplanZonePoint }
  | { kind: 'zone'; group: ZoneGroup }
);

/** Marker outline of a sensor (or segment) reading above its threshold - as on the heatmap. */
const OVER_THRESHOLD_COLOR = '#dc2626';
const SEGMENT_OPACITY = 0.55;
/** Zoom per button click; Ctrl + wheel zooms continuously. */
const ZOOM_STEP = 1.5;
/** Pointer movement (px) after which a press is a drag, not a click. */
const DRAG_THRESHOLD = 3;

/**
 * Lageplan visualization of the Status tab for the products that don't show
 * the continuous Gaussian heat field of SensorHeatmap2D (see
 * planVisualization in main/projectType.ts). Every sensor, line and segment
 * is coloured on the heatmap's scale (alarmHeatColor); readings above the
 * threshold get a red outline. Hovering a sensor shows its values, hovering
 * a line or segment the group's. A smartex® dm sensor with its band line
 * (`end`) is drawn as that line; hovering it shows the sensor's values.
 * Like the heatmap it marks the selected sensor (a click reports one), the
 * one pointed out from outside and the computed suspicion points.
 * Points lie on the plan by its alignment (alignedFraction), as in the
 * Lageplan wizard and the heatmap.
 *
 * The plan image lies in the SVG with its own size (image pixels) as
 * coordinate system, so the points land exactly on it (a square viewBox
 * would squeeze them towards the middle of a wide plan). Zoom (Ctrl + wheel
 * over the plan, pinch, buttons) and drag change the viewBox - markers and lines
 * keep their size on screen. Double click resets.
 */
const LageplanZoneOverlay = ({
  imageUrl,
  points,
  height: maxHeight = 480,
  fitWidth = false,
  mode = 'lines',
  alignment = null,
  onPointClick,
  highlightedPosition = null,
  selectedPosition = null,
  suspicions,
  highlightedSuspicion = null,
  testId = DEFAULT_TEST_ID,
}: LageplanZoneOverlayProps) => {
  const { t } = useTranslation();
  // The sensors keep their own ids while the overlay has the default id.
  const zoneId = (part: string) =>
    testId === DEFAULT_TEST_ID ? `zone-${part}` : childTestId(testId, part);
  const groups = groupPoints(points, mode);

  const resolvedUrl = imageUrl ? getBackendUrl(imageUrl) : null;

  // Media files need the Authorization header, which a plain <img> can't send.
  const auth = useAuth();
  const authRef = useLatestRef(auth);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  // Natural size of the plan image - the overlay's coordinate system.
  const [imageSize, setImageSize] = useState<[number, number] | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  // What the plan shows (HeatmapDisplayControls, as on the heatmap): the
  // sensor dots and the labels (zone / line names, the points view's names).
  const [showDots, setShowDots] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  // The shown part of the plan; null: all of it.
  const [userBox, setUserBox] = useState<ViewBox | null>(null);
  // Pointers pressed on the plan (drag: one, pinch: two).
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const [dragging, setDragging] = useState(false);
  // Whether the current press became a drag - its click then isn't one.
  const dragged = useRef(false);
  const clickProps = (point: LageplanZonePoint) =>
    onPointClick
      ? {
          onClick: () => {
            if (!dragged.current) {
              onPointClick(point.pos);
            }
          },
        }
      : {};

  // Another plan: no image until it is loaded, shown whole - reset while
  // rendering, not in an effect (no render with the old plan's image).
  const [planUrl, setPlanUrl] = useState(resolvedUrl);
  if (planUrl !== resolvedUrl) {
    setPlanUrl(resolvedUrl);
    setImageSrc(null);
    setImageSize(null);
    setUserBox(null);
  }

  useEffect(() => {
    if (!resolvedUrl) {
      return undefined;
    }
    let cancelled = false;
    void axiosConfig.perform_get(
      authRef.current,
      resolvedUrl,
      (response) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (!cancelled && typeof reader.result === 'string') {
            setImageSrc(reader.result);
          }
        };
        reader.readAsDataURL(response.data as Blob);
      },
      () => {
        // No plan image - the zones are still drawn without it.
      },
      { responseType: 'blob' },
    );
    return () => {
      cancelled = true;
    };
  }, [resolvedUrl, authRef]);

  // fitWidth: the card's width, for the height that fills it.
  const [containerWidth, setContainerWidth] = useState(0);
  useEffect(() => {
    const container = containerRef.current;
    if (!fitWidth || !container || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const measure = () => setContainerWidth(container.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [fitWidth]);

  // Without the image (yet) the points span a square, as before.
  const [viewWidth, viewHeight] = imageSize ?? [1, 1];
  const full = fullBox(viewWidth, viewHeight);
  const height =
    fitWidth && imageSize
      ? fittedPlanHeight(containerWidth, full, maxHeight)
      : maxHeight;
  const box = userBox ?? full;
  // Plan geometry relative to the image's shorter side ...
  const planUnit = Math.min(viewWidth, viewHeight);
  // ... markers, lines and labels to the shown part's: same size on screen at any zoom.
  const unit = Math.min(box.w, box.h);
  const fractionToView = ([fx, fy]: [number, number]): [number, number] => [
    fx * viewWidth,
    fy * viewHeight,
  ];
  const toView = (point: LageplanZonePoint): [number, number] =>
    fractionToView(alignedFraction([point.x, point.y], alignment, imageSize));
  const endToView = (point: LageplanZonePoint): [number, number] | null =>
    point.end
      ? fractionToView(alignedFraction(point.end, alignment, imageSize))
      : null;

  // Screen -> plan coordinates (null where the browser can't tell, e.g. jsdom).
  const toPlan = (clientX: number, clientY: number) => {
    const matrix = svgRef.current?.getScreenCTM?.();
    if (!matrix) {
      return null;
    }
    const inverse = matrix.inverse();
    return {
      x: inverse.a * clientX + inverse.c * clientY + inverse.e,
      y: inverse.b * clientX + inverse.d * clientY + inverse.f,
      pixelsPerUnit: matrix.a,
    };
  };
  const onPlan = (x: number, y: number) =>
    x >= 0 && y >= 0 && x <= viewWidth && y <= viewHeight;

  const zoomBy = (factor: number, clientX?: number, clientY?: number) => {
    const at =
      clientX != null && clientY != null ? toPlan(clientX, clientY) : null;
    setUserBox((current) => {
      const shown = current ?? full;
      const next = zoomBox(
        shown,
        factor,
        at?.x ?? shown.x + shown.w / 2,
        at?.y ?? shown.y + shown.h / 2,
        full,
      );
      return isFull(next, full) ? null : next;
    });
  };
  // The latest handlers for the native listeners below (registered once).
  const zoomByRef = useLatestRef(zoomBy);
  const toPlanRef = useLatestRef(toPlan);
  const onPlanRef = useLatestRef(onPlan);

  // Ctrl (or ⌘) + wheel zooms over the plan image (isZoomWheel) - the plain
  // wheel scrolls the page and shows how to zoom, elsewhere it just scrolls.
  const [wheelHint, showWheelHint] = useWheelHint();
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) {
      return undefined;
    }
    const onWheel = (event: WheelEvent) => {
      const at = toPlanRef.current(event.clientX, event.clientY);
      if (!at || !onPlanRef.current(at.x, at.y)) {
        return;
      }
      if (!isZoomWheel(event)) {
        showWheelHint();
        return;
      }
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      zoomByRef.current(
        Math.exp(-delta * 0.0015),
        event.clientX,
        event.clientY,
      );
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [showWheelHint, onPlanRef, toPlanRef, zoomByRef]);

  // Two fingers never scroll the page over the plan; one does (and shows the hint).
  useTwoFingerTouch(svgRef, () => showWheelHint('touch'));

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    dragged.current = false;
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) {
      return;
    }
    const others = [...pointers.current.entries()].filter(
      ([id]) => id !== event.pointerId,
    );
    if (event.pointerType === 'touch' && others.length === 0) {
      // One finger scrolls the page (touch-action); two move and zoom the plan.
      return;
    }
    if (
      !dragging &&
      others.length === 0 &&
      Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <
        DRAG_THRESHOLD
    ) {
      return; // still a click - hovering keeps working
    }
    if (!dragging) {
      // Only now: a captured pointer would end the hover tooltips at once.
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setDragging(true);
      setHover(null);
    }
    dragged.current = true;
    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    if (others.length === 0) {
      const scale = toPlan(event.clientX, event.clientY)?.pixelsPerUnit;
      if (scale) {
        const dx = (event.clientX - previous.x) / scale;
        const dy = (event.clientY - previous.y) / scale;
        setUserBox((current) =>
          current ? panBox(current, dx, dy, full) : current,
        );
      }
      return;
    }
    // Two fingers: move with their middle (half of this finger's step), zoom
    // by the change of their distance, around their middle.
    const [, other] = others[0];
    const scale = toPlan(event.clientX, event.clientY)?.pixelsPerUnit;
    if (scale) {
      const dx = (event.clientX - previous.x) / 2 / scale;
      const dy = (event.clientY - previous.y) / 2 / scale;
      setUserBox((current) =>
        current ? panBox(current, dx, dy, full) : current,
      );
    }
    const before = Math.hypot(previous.x - other.x, previous.y - other.y);
    const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
    if (before > 0 && after > 0) {
      zoomBy(
        after / before,
        (event.clientX + other.x) / 2,
        (event.clientY + other.y) / 2,
      );
    }
  };

  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (pointers.current.size === 0) {
      setDragging(false);
    }
  };

  const hoverAt = (
    event: MouseEvent,
    target: { point: LageplanZonePoint } | { group: ZoneGroup },
  ) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || dragging) {
      return;
    }
    const position = {
      cursorX: event.clientX - rect.left,
      cursorY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    };
    setHover(
      'point' in target
        ? { ...position, kind: 'point', point: target.point }
        : { ...position, kind: 'zone', group: target.group },
    );
  };

  const groupHover = (group: ZoneGroup) => ({
    style: { cursor: 'pointer' },
    onMouseMove: (event: MouseEvent) => hoverAt(event, { group }),
    onMouseLeave: () => setHover(null),
  });

  // Half the typical sensor spacing: how far a segment reaches beyond its
  // outermost sensors, so neighbouring sensors' areas meet.
  const segmentPad =
    mode === 'segments' ? segmentPadding(points.map(toView), planUnit) : 0;

  const markerRadius = (mode === 'points' ? 0.016 : 0.01) * unit;
  const pointAt = (pos: number | null) =>
    pos != null ? (points.find((point) => point.pos === pos) ?? null) : null;
  const highlighted = pointAt(highlightedPosition);
  const selected = pointAt(selectedPosition);

  return (
    <div
      ref={containerRef}
      className="lageplan-zone"
      data-testid={testId}
      style={{ height }}
      onMouseLeave={() => setHover(null)}
    >
      {imageSrc ? (
        // Only measures the plan (its natural size is the coordinate
        // system); the SVG draws it, so it zooms with the overlay.
        <img
          src={imageSrc}
          alt=""
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            setImageSize(
              naturalWidth && naturalHeight
                ? [naturalWidth, naturalHeight]
                : null,
            );
            // A newly loaded image is shown whole.
            setUserBox(null);
          }}
          className="lageplan-zone-measure"
        />
      ) : (
        <div
          className="lageplan-zone-empty"
          style={{ height }}
          data-testid={childTestId(testId, 'empty')}
        >
          {'–'}
        </div>
      )}
      <svg
        ref={svgRef}
        role="img"
        aria-label={`Lageplan - ${t('heatmap_canvas_hint')}`}
        viewBox={viewBoxAttribute(box)}
        preserveAspectRatio="xMidYMid meet"
        className={
          dragging
            ? 'lageplan-zone-svg lageplan-zone-svg--grabbing'
            : userBox
              ? 'lageplan-zone-svg lageplan-zone-svg--grab'
              : 'lageplan-zone-svg'
        }
        style={{ touchAction: TWO_FINGER_TOUCH_ACTION }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => setUserBox(null)}
        data-testid={childTestId(testId, 'plan')}
      >
        {imageSrc && imageSize && (
          <image
            href={imageSrc}
            x={0}
            y={0}
            width={viewWidth}
            height={viewHeight}
            preserveAspectRatio="none"
          />
        )}
        {mode === 'segments' &&
          groups.map((group) => {
            const shape = group.points.find((point) => point.shape?.length)?.shape;
            if (shape) {
              // A measuring field read from the plan (mx-va): its own outline.
              const outline = `M ${shape.map((corner) => fractionToView(corner).join(' ')).join(' L ')} Z`;
              return (
                <g
                  key={group.key}
                  opacity={SEGMENT_OPACITY}
                  data-testid={zoneId('segment')}
                  data-test-key={group.key}
                  data-field="true"
                  {...groupHover(group)}
                >
                  <path
                    d={outline}
                    fill={group.color}
                    stroke={group.isOver ? OVER_THRESHOLD_COLOR : group.color}
                    strokeWidth={(group.isOver ? 0.008 : 0.003) * unit}
                    strokeLinejoin="round"
                  />
                </g>
              );
            }
            const hull = convexHull(group.points.map(toView));
            const path = `M ${hull.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`;
            const width = 2 * segmentPad;
            return (
              // The hull, stroked as wide as the padding with round joins: the
              // group's area grown evenly around its outermost sensors.
              <g
                key={group.key}
                opacity={SEGMENT_OPACITY}
                data-testid={zoneId('segment')}
                data-test-key={group.key}
                {...groupHover(group)}
              >
                {group.isOver && (
                  <path
                    d={path}
                    fill={OVER_THRESHOLD_COLOR}
                    stroke={OVER_THRESHOLD_COLOR}
                    strokeWidth={width + 0.012 * unit}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                <path
                  d={path}
                  fill={group.color}
                  stroke={group.color}
                  strokeWidth={width}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              </g>
            );
          })}

        {groups.map((group) => {
          const coords = group.points
            .map((point) => toView(point).join(','))
            .join(' ');
          const color = group.color;
          if (isBand(group, mode)) {
            // A smartex® dm sensor: its band line, coloured by its value, red-rimmed above the threshold.
            const point = group.points[0];
            const [x1, y1] = toView(point);
            const [x2, y2] = endToView(point) as [number, number];
            const over = isOverThreshold(point);
            return (
              <g key={group.key}>
                {over && (
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={OVER_THRESHOLD_COLOR}
                    strokeWidth={0.013 * unit}
                    strokeLinecap="round"
                  />
                )}
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={color}
                  strokeWidth={0.007 * unit}
                  strokeLinecap="round"
                />
                {/* Wider invisible hit area for hovering the band. */}
                <line
                  data-testid={zoneId('band')}
                  data-test-key={point.pos}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="transparent"
                  strokeWidth={0.025 * unit}
                  className="lageplan-zone-hit"
                  onMouseMove={(event) => hoverAt(event, { point })}
                  onMouseLeave={() => setHover(null)}
                  {...clickProps(point)}
                />
              </g>
            );
          }
          return (
            <g key={group.key}>
              {mode === 'lines' && group.points.length > 1 && (
                <>
                  <polyline
                    points={coords}
                    fill="none"
                    stroke={color}
                    strokeWidth={0.008 * unit}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* Wider invisible hit area for hovering the line. */}
                  <polyline
                    data-testid={zoneId('line')}
                    data-test-key={group.key}
                    points={coords}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={0.03 * unit}
                    className="lageplan-zone-hit"
                    onMouseMove={(event) => hoverAt(event, { group })}
                    onMouseLeave={() => setHover(null)}
                  />
                </>
              )}
              {group.points.map((point) => {
                const [cx, cy] = toView(point);
                // A line is one sensor run: its strongest reading colours
                // every dot, and all of them turn red with it.
                const asLine = mode === 'lines' && group.points.length > 1;
                const over = asLine ? group.isOver : isOverThreshold(point);
                const fill = asLine ? group.color : pointColor(point);
                return (
                  <g key={point.pos}>
                    {showDots && (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={markerRadius}
                        fill={fill}
                        stroke={over ? OVER_THRESHOLD_COLOR : '#ffffff'}
                        strokeWidth={(over ? 0.005 : 0.003) * unit}
                        className="lageplan-zone-dot"
                      />
                    )}
                    {showLabels && mode === 'points' && point.name && (
                      <text
                        x={cx + markerRadius * 1.6}
                        y={cy + 0.008 * unit}
                        fontSize={0.022 * unit}
                        fill="var(--progeo-blue)"
                        className="lageplan-zone-label"
                        style={{ strokeWidth: 0.005 * unit }}
                      >
                        {point.name}
                      </text>
                    )}
                    {/* The hit area stays with the dots hidden: hover and click still work. */}
                    <circle
                      data-testid={zoneId('point')}
                      data-test-key={point.pos}
                      cx={cx}
                      cy={cy}
                      r={Math.max(0.022 * unit, markerRadius * 1.5)}
                      fill="transparent"
                      className="lageplan-zone-point"
                      onMouseMove={(event) =>
                        hoverAt(event, asLine ? { group } : { point })
                      }
                      onMouseLeave={() => setHover(null)}
                      {...clickProps(point)}
                    />
                  </g>
                );
              })}
              {showLabels && mode !== 'points' && group.label && (
                <GroupLabel
                  group={group}
                  mode={mode}
                  toView={toView}
                  unit={unit}
                />
              )}
            </g>
          );
        })}
        {selected && (
          <ZoneHighlight
            point={selected}
            from={toView(selected)}
            to={endToView(selected)}
            radius={markerRadius * 1.9}
            unit={unit}
            className="lageplan-zone-selected"
            testId={zoneId('selected')}
          />
        )}
        {highlighted && (
          <ZoneHighlight
            point={highlighted}
            from={toView(highlighted)}
            to={endToView(highlighted)}
            radius={markerRadius * 2.2}
            unit={unit}
            testId={zoneId('highlight')}
          />
        )}
        {suspicions?.map((marker) =>
          Number.isFinite(marker.x) && Number.isFinite(marker.y) ? (
            <ZoneSuspicion
              key={marker.id}
              marker={marker}
              highlighted={marker.id === highlightedSuspicion}
              at={fractionToView(
                alignedFraction([marker.x, marker.y], alignment, imageSize),
              )}
              unit={unit}
            />
          ) : null,
        )}
      </svg>

      <WheelZoomHint
        visible={wheelHint}
        radius={14}
        testId={childTestId(testId, 'wheel-hint')}
      />
      <HeatmapDisplayControls
        dots={{ value: showDots, onChange: setShowDots }}
        labels={{
          value: showLabels,
          onChange: setShowLabels,
          // Here the labels are the names of the fields, zones and lines.
          hint: 'heatmap_show_zone_labels_hint',
        }}
        testId={childTestId(testId, 'display')}
      />
      <ZoomControls
        onZoomIn={() => zoomBy(ZOOM_STEP)}
        onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
        onReset={() => setUserBox(null)}
        zoomOutDisabled={userBox == null}
        resetDisabled={userBox == null}
        testId={childTestId(testId, 'zoom')}
      />

      {hover?.kind === 'point' && (
        <SensorTooltip
          sensorPos={hover.point.pos}
          // Zone names are the zone's - only the points view and dm bands name sensors.
          name={
            mode === 'points'
              ? hover.point.name
              : hover.point.end
                ? hover.point.groupLabel || `dm ${hover.point.pos}`
                : null
          }
          meters={hover.point.meters ?? null}
          value={hover.point.value ?? Number.NaN}
          threshold={hover.point.threshold}
          disabled={Boolean(hover.point.disabled)}
          cursorX={hover.cursorX}
          cursorY={hover.cursorY}
          containerWidth={hover.width}
          containerHeight={hover.height}
          testId={childTestId(testId, 'sensor-tooltip')}
        />
      )}
      {hover?.kind === 'zone' && (
        <ZoneTooltip
          hover={hover}
          group={hover.group}
          testId={childTestId(testId, 'zone-tooltip')}
        />
      )}
    </div>
  );
};

/** A line's label above its first sensor, a segment's in its middle. */
const GroupLabel = ({
  group,
  mode,
  toView,
  unit,
}: {
  group: ZoneGroup;
  mode: LageplanOverlayMode;
  toView: (point: LageplanZonePoint) => [number, number];
  unit: number;
}) => {
  const positions = group.points.map(toView);
  const [x, y] =
    mode === 'segments'
      ? [
          positions.reduce((sum, [px]) => sum + px, 0) / positions.length,
          positions.reduce((sum, [, py]) => sum + py, 0) / positions.length -
            0.025 * unit,
        ]
      : [positions[0][0], positions[0][1] - 0.02 * unit];
  return (
    <text
      x={x}
      y={y}
      fontSize={0.028 * unit}
      fill="var(--progeo-blue)"
      textAnchor="middle"
      className="lageplan-zone-label"
      style={{ strokeWidth: 0.006 * unit }}
    >
      {group.label}
    </text>
  );
};

/** A computed suspicion point: a lettered ring, coloured by its state - its
 * size (like the markers and labels) stays the same on screen at any zoom. */
const ZoneSuspicion = ({
  marker,
  highlighted = false,
  at: [cx, cy],
  unit,
}: {
  marker: SuspicionPlanMarker;
  /** Pointed out (its lane or panel entry hovered): a highlight border. */
  highlighted?: boolean;
  at: [number, number];
  unit: number;
}) => {
  // 0.022 .. 0.038 of the shown part's shorter side: weakest .. strongest.
  const radius = (0.022 + 0.016 * Math.max(0, Math.min(1, marker.strength))) * unit;
  return (
    <g
      className={`lageplan-zone-suspicion lageplan-zone-suspicion--${marker.state}`}
      aria-hidden="true"
      {...repeatedTestId('suspicion-marker', marker.id)}
    >
      {highlighted && (
        <circle
          className="lageplan-zone-suspicion-highlight"
          cx={cx}
          cy={cy}
          r={radius + 0.009 * unit}
          strokeWidth={0.006 * unit}
        />
      )}
      <circle cx={cx} cy={cy} r={radius} strokeWidth={0.006 * unit} />
      <text
        x={cx}
        y={cy}
        fontSize={0.022 * unit}
        textAnchor="middle"
        dominantBaseline="central"
        className="lageplan-zone-suspicion-label"
        style={{ strokeWidth: 0.004 * unit }}
      >
        {marker.label}
      </text>
    </g>
  );
};

/** The sensor pointed out from outside (or the selected one, by its
 * class): a ring around it, or along its dm band. */
const ZoneHighlight = ({
  point,
  from,
  to,
  radius,
  unit,
  className = 'lageplan-zone-highlight',
  testId,
}: {
  point: LageplanZonePoint;
  from: [number, number];
  to: [number, number] | null;
  radius: number;
  unit: number;
  className?: string;
  testId?: string;
}) =>
  to ? (
    <line
      className={className}
      data-testid={testId}
      data-test-key={point.pos}
      x1={from[0]}
      y1={from[1]}
      x2={to[0]}
      y2={to[1]}
      strokeWidth={0.02 * unit}
      strokeLinecap="round"
    />
  ) : (
    <circle
      className={className}
      data-testid={testId}
      data-test-key={point.pos}
      cx={from[0]}
      cy={from[1]}
      r={radius}
      strokeWidth={0.006 * unit}
    />
  );

/** The zone of a hovered line or segment: its sensors and the highest current value. */
const ZoneTooltip = ({
  hover,
  group,
  testId,
}: {
  hover: Hover;
  group: ZoneGroup;
  testId?: string;
}) => {
  // Judged by its enabled sensors; a zone of disabled ones only is gray.
  const enabled = group.points.filter((point) => !point.disabled);
  const highest = highestPoint(enabled);
  const threshold = highest?.threshold ?? enabled[0]?.threshold ?? null;
  return (
    <CursorTooltip
      width={210}
      dotColor={
        enabled.length
          ? alarmHeatColor({
              threshold,
              max_value: highest?.value ?? 0,
              max_values: [],
            })
          : DISABLED_SENSOR_FILL
      }
      title={group.label ?? `Sensor #${group.points[0].pos}`}
      cursorX={hover.cursorX}
      cursorY={hover.cursorY}
      containerWidth={hover.width}
      containerHeight={hover.height}
      testId={testId}
    >
      <TooltipRow label="Sensors">
        {group.points.map((point) => `#${point.pos}`).join(', ')}
      </TooltipRow>
      {highest && (
        <TooltipRow label="Highest">
          {Math.round((highest.value as number) * 100) / 100} (#{highest.pos})
        </TooltipRow>
      )}
      {threshold != null && (
        <TooltipRow label="Threshold">{threshold}</TooltipRow>
      )}
    </CursorTooltip>
  );
};

/**
 * Points sharing a group key (`group`, else `name`) form one line/segment, in
 * sensor order; points without one stand alone (drawn first). The points
 * view keeps every sensor on its own.
 */
const groupPoints = (
  points: LageplanZonePoint[],
  mode: LageplanOverlayMode,
): ZoneGroup[] => {
  const groups: ZoneGroup[] = [];
  const byKey = new Map<string, LageplanZonePoint[]>();
  const single = (point: LageplanZonePoint) =>
    groups.push(
      makeGroup(`single-${point.pos}`, mode === 'points' ? null : point.name, [
        point,
      ]),
    );

  points.forEach((point) => {
    const key = point.group !== undefined ? point.group : point.name;
    if (!key || mode === 'points') {
      single(point);
      return;
    }
    const list = byKey.get(key) ?? [];
    list.push(point);
    byKey.set(key, list);
  });

  byKey.forEach((list, key) => {
    const sorted = [...list].sort((a, b) => a.pos - b.pos);
    const label =
      sorted[0].groupLabel !== undefined
        ? sorted[0].groupLabel
        : sorted[0].name;
    groups.push(makeGroup(key, label ?? null, sorted));
  });
  return groups;
};

/** A group's colour comes from its highest enabled point - gray only when all are disabled. */
const makeGroup = (
  key: string,
  label: string | null,
  points: LageplanZonePoint[],
): ZoneGroup => {
  const enabled = points.filter((point) => !point.disabled);
  const highest = highestPoint(enabled);
  return {
    key,
    label,
    points,
    isOver: points.some(isOverThreshold),
    color: highest ? pointColor(highest) : pointColor(enabled[0] ?? points[0]),
  };
};

const highestPoint = (points: LageplanZonePoint[]) =>
  points.reduce<LageplanZonePoint | null>(
    (best, point) =>
      point.value != null && (best?.value == null || point.value > best.value)
        ? point
        : best,
    null,
  );

/** The heatmap's colour of a sensor's current value - gray when disabled. */
const pointColor = (point: LageplanZonePoint) =>
  point.disabled
    ? DISABLED_SENSOR_FILL
    : alarmHeatColor({
        threshold: point.threshold,
        max_value: point.value ?? 0,
        max_values: [],
      });

/** Above its threshold - a disabled sensor never is (it raises no alarm). */
const isOverThreshold = (point: LageplanZonePoint) =>
  !point.disabled &&
  point.value != null &&
  point.threshold != null &&
  point.value > point.threshold;

/** Half the median nearest-neighbour distance (view units), within sane bounds. */
export const segmentPadding = (
  positions: Array<[number, number]>,
  unit: number,
) => {
  const nearest = positions
    .map(([x, y], index) =>
      positions.reduce(
        (best, [ox, oy], otherIndex) =>
          otherIndex === index
            ? best
            : Math.min(best, Math.hypot(x - ox, y - oy)),
        Number.POSITIVE_INFINITY,
      ),
    )
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const median = nearest.length
    ? nearest[Math.floor(nearest.length / 2)]
    : 0.08 * unit;
  return Math.min(Math.max(median / 2, 0.02 * unit), 0.12 * unit);
};

/** Convex hull (Andrew's monotone chain), counter-clockwise; fewer than 3 points come back as they are. */
export const convexHull = (
  positions: Array<[number, number]>,
): Array<[number, number]> => {
  const sorted = [...positions].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) {
    return sorted;
  }
  const cross = (
    o: [number, number],
    a: [number, number],
    b: [number, number],
  ) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Array<[number, number]>) => {
    const hull: Array<[number, number]> = [];
    list.forEach((point) => {
      while (
        hull.length >= 2 &&
        cross(hull[hull.length - 2], hull[hull.length - 1], point) <= 0
      ) {
        hull.pop();
      }
      hull.push(point);
    });
    hull.pop();
    return hull;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
};

export default LageplanZoneOverlay;
