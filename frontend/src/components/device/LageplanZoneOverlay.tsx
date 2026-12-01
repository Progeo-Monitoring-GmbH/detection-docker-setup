import { type RefObject, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { getBackendUrl } from '../../backendUrl';
import HeatmapDisplayControls from './HeatmapDisplayControls';
import { WheelZoomHint } from '../ui/wheelZoom';
import { fittedPlanHeight, fullBox, viewBoxAttribute } from './planViewBox';
import { usePlanViewBox, ZOOM_STEP } from './usePlanViewBox';
import type { SuspicionPlanMarker } from './SuspicionMarkers';
import ZoomControls from './ZoomControls';
import { childTestId } from '../../testIds';
import {
  groupPoints,
  type Hover,
  type HoverTarget,
  hoverIn,
  type LageplanOverlayMode,
  type LageplanZonePoint,
  planProjection,
  type PlanPointAlignment,
} from './lageplanZoneModel';
import {
  type ZoneDraw,
  ZoneGroupMarks,
  ZoneHighlight,
  ZoneHoverTooltip,
  ZoneSegments,
  ZoneSuspicions,
} from './LageplanZoneMarks';
import { useElementWidth, usePlanImage } from './useLageplanZoneImage';
import './LageplanZoneOverlay.css';

// The model lives in lageplanZoneModel.ts; its public parts stay importable from here.
export {
  alignedFraction,
  convexHull,
  segmentPadding,
  type LageplanOverlayMode,
  type LageplanZonePoint,
} from './lageplanZoneModel';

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

/** Pointer movement (px) after which a press is a drag, not a click. */
const DRAG_THRESHOLD = 3;

/** A sensor dot's radius (of the shown part's shorter side) - larger where
 * the dots are all there is. */
const MARKER_RADIUS: Record<LageplanOverlayMode, number> = {
  points: 0.016,
  lines: 0.01,
  segments: 0.01,
};

/** The plan's cursor: grabbing while dragged, grab while zoomed in. */
const planSvgClass = (dragging: boolean, zoomed: boolean) => {
  if (dragging) {
    return 'lageplan-zone-svg lageplan-zone-svg--grabbing';
  }
  return zoomed ? 'lageplan-zone-svg lageplan-zone-svg--grab' : 'lageplan-zone-svg';
};

/** The id of a sensor part - the sensors keep their own ids while the
 * overlay has the default id. */
const zoneTestId = (testId: string, part: string) =>
  testId === DEFAULT_TEST_ID ? `zone-${part}` : childTestId(testId, part);

/** fitWidth: as tall as the plan needs to fill the card's width (once the
 * image is known), else `maxHeight`. */
const overlayHeight = (
  fitWidth: boolean,
  imageSize: [number, number] | null,
  containerWidth: number,
  maxHeight: number,
) =>
  fitWidth && imageSize
    ? fittedPlanHeight(containerWidth, fullBox(imageSize[0], imageSize[1]), maxHeight)
    : maxHeight;

const pointAt = (points: LageplanZonePoint[], pos: number | null) =>
  pos != null ? (points.find((point) => point.pos === pos) ?? null) : null;

/** The click handler of a sensor: reports its pos - unless the press became a drag. */
const pointClickProps =
  (onPointClick: ((pos: number) => void) | undefined, wasDragged: () => boolean) =>
  (point: LageplanZonePoint) => {
    if (!onPointClick) {
      return {};
    }
    return {
      onClick: () => {
        if (!wasDragged()) {
          onPointClick(point.pos);
        }
      },
    };
  };

/** The hovered sensor or zone (its tooltip), at the cursor in the overlay. */
const useZoneHover = (containerRef: RefObject<HTMLDivElement | null>) => {
  const [hover, setHover] = useState<Hover | null>(null);
  /** Nothing is hovered while the plan is dragged. */
  const hoverAt = (event: MouseEvent, target: HoverTarget, dragging: boolean) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect && !dragging) {
      setHover(hoverIn(event, rect, target));
    }
  };
  return { hover, hoverAt, clear: () => setHover(null) };
};

/**
 * The plan image and the part of it shown (usePlanViewBox): Ctrl (or ⌘) +
 * wheel zooms over the plan image only - elsewhere the wheel just scrolls;
 * two fingers also move the plan. Another plan: no image until it is loaded,
 * shown whole - reset while rendering, not in an effect (no render with the
 * old plan's image).
 */
const useZonePlan = (imageUrl: string | null, onDragStart: () => void) => {
  const resolvedUrl = imageUrl ? getBackendUrl(imageUrl) : null;
  const image = usePlanImage(resolvedUrl);
  const svgRef = useRef<SVGSVGElement>(null);
  // Without the image (yet) the points span a square, as before.
  const [viewWidth, viewHeight] = image.imageSize ?? [1, 1];
  const view = usePlanViewBox(svgRef, viewWidth, viewHeight, true, {
    dragThreshold: DRAG_THRESHOLD,
    wheelOnPlanOnly: true,
    pinchPans: true,
    onDragStart,
  });
  const [planUrl, setPlanUrl] = useState(resolvedUrl);
  if (planUrl !== resolvedUrl) {
    setPlanUrl(resolvedUrl);
    image.clear();
    view.reset();
  }
  return { svgRef, image, view, viewWidth, viewHeight };
};

/** The plan image in the SVG, in its own size (the coordinate system). */
const PlanImage = ({ src, size }: { src: string | null; size: [number, number] | null }) =>
  src && size ? (
    <image
      href={src}
      x={0}
      y={0}
      width={size[0]}
      height={size[1]}
      preserveAspectRatio="none"
    />
  ) : null;

/** Only measures the plan (its natural size is the coordinate system; the
 * SVG draws it, so it zooms with the overlay) - a dash while there is none. */
const PlanMeasure = ({
  src,
  height,
  testId,
  onSize,
}: {
  src: string | null;
  height: number;
  testId: string;
  onSize: (size: [number, number] | null) => void;
}) =>
  src ? (
    <img
      src={src}
      alt=""
      onLoad={(event) => {
        const { naturalWidth, naturalHeight } = event.currentTarget;
        onSize(naturalWidth && naturalHeight ? [naturalWidth, naturalHeight] : null);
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
  );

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
  const groups = groupPoints(points, mode);
  const containerRef = useRef<HTMLDivElement>(null);
  const zoneHover = useZoneHover(containerRef);
  // What the plan shows (HeatmapDisplayControls, as on the heatmap): the
  // sensor dots and the labels (zone / line names, the points view's names).
  const [showDots, setShowDots] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  // A drag ends the tooltips.
  const { svgRef, image, view, viewWidth, viewHeight } = useZonePlan(imageUrl, zoneHover.clear);
  const { imageSrc, imageSize } = image;
  const { box, dragging } = view;

  // fitWidth: the card's width, for the height that fills it.
  const containerWidth = useElementWidth(containerRef, fitWidth);
  const height = overlayHeight(fitWidth, imageSize, containerWidth, maxHeight);
  // Plan geometry relative to the image's shorter side ...
  const planUnit = Math.min(viewWidth, viewHeight);
  // ... markers, lines and labels to the shown part's: same size on screen at any zoom.
  const unit = Math.min(box.w, box.h);
  const markerRadius = MARKER_RADIUS[mode] * unit;
  const zoneId = (part: string) => zoneTestId(testId, part);
  const draw: ZoneDraw = {
    mode,
    unit,
    markerRadius,
    showDots,
    showLabels,
    ...planProjection(viewWidth, viewHeight, alignment, imageSize),
    zoneId,
    hoverAt: (event, target) => zoneHover.hoverAt(event, target, dragging),
    clearHover: zoneHover.clear,
    clickProps: pointClickProps(onPointClick, view.wasDragged),
  };

  const highlighted = pointAt(points, highlightedPosition);
  const selected = pointAt(points, selectedPosition);

  return (
    <div
      ref={containerRef}
      className="lageplan-zone"
      data-testid={testId}
      style={{ height }}
      onMouseLeave={zoneHover.clear}
    >
      <PlanMeasure
        src={imageSrc}
        height={height}
        testId={testId}
        onSize={(size) => {
          image.setImageSize(size);
          // A newly loaded image is shown whole.
          view.reset();
        }}
      />
      <svg
        ref={svgRef}
        role="img"
        aria-label={`Lageplan - ${t('heatmap_canvas_hint')}`}
        viewBox={viewBoxAttribute(box)}
        preserveAspectRatio="xMidYMid meet"
        className={planSvgClass(dragging, view.zoomed)}
        style={{ touchAction: view.touchAction }}
        {...view.handlers}
        data-testid={childTestId(testId, 'plan')}
      >
        <PlanImage src={imageSrc} size={imageSize} />
        <ZoneSegments groups={groups} points={points} planUnit={planUnit} draw={draw} />
        {groups.map((group) => (
          <ZoneGroupMarks key={group.key} group={group} draw={draw} />
        ))}
        <ZoneHighlight
          point={selected}
          radius={markerRadius * 1.9}
          draw={draw}
          className="lageplan-zone-selected"
          testId={zoneId('selected')}
        />
        <ZoneHighlight
          point={highlighted}
          radius={markerRadius * 2.2}
          draw={draw}
          testId={zoneId('highlight')}
        />
        <ZoneSuspicions suspicions={suspicions} highlighted={highlightedSuspicion} draw={draw} />
      </svg>

      <WheelZoomHint
        visible={view.wheelHint}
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
        onZoomIn={() => view.zoomBy(ZOOM_STEP)}
        onZoomOut={() => view.zoomBy(1 / ZOOM_STEP)}
        onReset={view.reset}
        zoomOutDisabled={!view.zoomed}
        resetDisabled={!view.zoomed}
        testId={childTestId(testId, 'zoom')}
      />

      <ZoneHoverTooltip hover={zoneHover.hover} mode={mode} testId={testId} />
    </div>
  );
};

export default LageplanZoneOverlay;
