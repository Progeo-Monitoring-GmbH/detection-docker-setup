import { type RefObject, useRef, useState, type MouseEvent } from 'react';
import { getBackendUrl } from '../../backendUrl';
import { fittedPlanHeight, fullBox } from './planViewBox';
import { usePlanViewBox } from './usePlanViewBox';
import type { SuspicionPlanMarker } from './SuspicionMarkers';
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
import { type ZoneDraw, ZoneHoverTooltip } from './LageplanZoneMarks';
import { ZonePlanControls, ZonePlanSvg } from './LageplanZoneOverlayParts';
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
  const onImageSize = (size: [number, number] | null) => {
    image.setImageSize(size);
    // A newly loaded image is shown whole.
    view.reset();
  };
  return { svgRef, image, view, viewWidth, viewHeight, onImageSize };
};

/**
 * The state of the overlay: the hover, what the plan shows (dots, labels),
 * the plan with its view and how the marks are drawn on it - markers, lines
 * and labels relative to the shown part: same size on screen at any zoom.
 */
const useZoneOverlay = (
  containerRef: RefObject<HTMLDivElement | null>,
  {
    imageUrl,
    mode,
    alignment,
    onPointClick,
    testId,
  }: Required<Pick<LageplanZoneOverlayProps, 'mode' | 'alignment' | 'testId'>> &
    Pick<LageplanZoneOverlayProps, 'imageUrl' | 'onPointClick'>,
) => {
  const zoneHover = useZoneHover(containerRef);
  // What the plan shows (HeatmapDisplayControls, as on the heatmap): the
  // sensor dots and the labels (zone / line names, the points view's names).
  const [showDots, setShowDots] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  // A drag ends the tooltips.
  const plan = useZonePlan(imageUrl, zoneHover.clear);
  const { view, viewWidth, viewHeight } = plan;
  // Plan geometry relative to the image's shorter side ...
  const planUnit = Math.min(viewWidth, viewHeight);
  // ... markers, lines and labels to the shown part's: same size on screen at any zoom.
  const unit = Math.min(view.box.w, view.box.h);
  const draw: ZoneDraw = {
    mode,
    unit,
    markerRadius: MARKER_RADIUS[mode] * unit,
    showDots,
    showLabels,
    ...planProjection(viewWidth, viewHeight, alignment, plan.image.imageSize),
    zoneId: (part: string) => zoneTestId(testId, part),
    hoverAt: (event, target) => zoneHover.hoverAt(event, target, view.dragging),
    clearHover: zoneHover.clear,
    clickProps: pointClickProps(onPointClick, view.wasDragged),
  };
  return { zoneHover, display: { showDots, setShowDots, showLabels, setShowLabels }, plan, draw, planUnit };
};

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
  const containerRef = useRef<HTMLDivElement>(null);
  const { zoneHover, display, plan, draw, planUnit } = useZoneOverlay(containerRef, {
    imageUrl,
    mode,
    alignment,
    onPointClick,
    testId,
  });
  const { image, view } = plan;
  // fitWidth: the card's width, for the height that fills it.
  const containerWidth = useElementWidth(containerRef, fitWidth);
  const height = overlayHeight(fitWidth, image.imageSize, containerWidth, maxHeight);

  return (
    <div
      ref={containerRef}
      className="lageplan-zone"
      data-testid={testId}
      style={{ height }}
      onMouseLeave={zoneHover.clear}
    >
      <PlanMeasure src={image.imageSrc} height={height} testId={testId} onSize={plan.onImageSize} />
      <ZonePlanSvg
        svgRef={plan.svgRef}
        view={view}
        image={image}
        groups={groupPoints(points, mode)}
        points={points}
        planUnit={planUnit}
        draw={draw}
        selected={pointAt(points, selectedPosition)}
        highlighted={pointAt(points, highlightedPosition)}
        suspicions={suspicions}
        highlightedSuspicion={highlightedSuspicion}
        testId={testId}
      />
      <ZonePlanControls view={view} display={display} testId={testId} />

      <ZoneHoverTooltip hover={zoneHover.hover} mode={mode} testId={testId} />
    </div>
  );
};

export default LageplanZoneOverlay;
