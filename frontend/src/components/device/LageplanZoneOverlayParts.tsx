import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { childTestId } from '../../testIds';
import { WheelZoomHint } from '../ui/wheelZoom';
import HeatmapDisplayControls from './HeatmapDisplayControls';
import type { LageplanZonePoint, groupPoints } from './lageplanZoneModel';
import { type ZoneDraw, ZoneGroupMarks, ZoneHighlight, ZoneSegments, ZoneSuspicions } from './LageplanZoneMarks';
import { viewBoxAttribute } from './planViewBox';
import type { SuspicionPlanMarker } from './SuspicionMarkers';
import { type usePlanViewBox, ZOOM_STEP } from './usePlanViewBox';
import ZoomControls from './ZoomControls';

type PlanView = ReturnType<typeof usePlanViewBox>;

/** The plan's cursor: grabbing while dragged, grab while zoomed in. */
const planSvgClass = (dragging: boolean, zoomed: boolean) => {
  if (dragging) {
    return 'lageplan-zone-svg lageplan-zone-svg--grabbing';
  }
  return zoomed ? 'lageplan-zone-svg lageplan-zone-svg--grab' : 'lageplan-zone-svg';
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

/** What lies on the plan: the segments, the groups' marks, the selected and
 * the pointed-out sensor and the suspicion points. */
const ZoneMarks = ({
  groups,
  points,
  planUnit,
  draw,
  selected,
  highlighted,
  suspicions,
  highlightedSuspicion,
}: {
  groups: ReturnType<typeof groupPoints>;
  points: LageplanZonePoint[];
  planUnit: number;
  draw: ZoneDraw;
  selected: LageplanZonePoint | null;
  highlighted: LageplanZonePoint | null;
  suspicions?: SuspicionPlanMarker[];
  highlightedSuspicion: string | null;
}) => (
  <>
    <ZoneSegments groups={groups} points={points} planUnit={planUnit} draw={draw} />
    {groups.map((group) => (
      <ZoneGroupMarks key={group.key} group={group} draw={draw} />
    ))}
    <ZoneHighlight
      point={selected}
      radius={draw.markerRadius * 1.9}
      draw={draw}
      className="lageplan-zone-selected"
      testId={draw.zoneId('selected')}
    />
    <ZoneHighlight
      point={highlighted}
      radius={draw.markerRadius * 2.2}
      draw={draw}
      testId={draw.zoneId('highlight')}
    />
    <ZoneSuspicions suspicions={suspicions} highlighted={highlightedSuspicion} draw={draw} />
  </>
);

/** The plan as an SVG (its viewBox the shown part) with the image and the marks. */
export const ZonePlanSvg = ({
  svgRef,
  view,
  image,
  testId,
  ...marks
}: {
  svgRef: RefObject<SVGSVGElement | null>;
  view: PlanView;
  image: { imageSrc: string | null; imageSize: [number, number] | null };
  testId: string;
} & Parameters<typeof ZoneMarks>[0]) => {
  const { t } = useTranslation();
  return (
    <svg
      ref={svgRef}
      role="img"
      aria-label={`Lageplan - ${t('heatmap_canvas_hint')}`}
      viewBox={viewBoxAttribute(view.box)}
      preserveAspectRatio="xMidYMid meet"
      className={planSvgClass(view.dragging, view.zoomed)}
      style={{ touchAction: view.touchAction }}
      {...view.handlers}
      data-testid={childTestId(testId, 'plan')}
    >
      <PlanImage src={image.imageSrc} size={image.imageSize} />
      <ZoneMarks {...marks} />
    </svg>
  );
};

/** What the plan shows (as on the heatmap): the sensor dots and the labels. */
type ZoneDisplay = {
  showDots: boolean;
  setShowDots: (show: boolean) => void;
  showLabels: boolean;
  setShowLabels: (show: boolean) => void;
};

/** Over the plan: the wheel hint, the display switches and the zoom buttons. */
export const ZonePlanControls = ({
  view,
  display,
  testId,
}: {
  view: PlanView;
  display: ZoneDisplay;
  testId: string;
}) => (
  <>
    <WheelZoomHint
      visible={view.wheelHint}
      radius={14}
      testId={childTestId(testId, 'wheel-hint')}
    />
    <HeatmapDisplayControls
      dots={{ value: display.showDots, onChange: display.setShowDots }}
      labels={{
        value: display.showLabels,
        onChange: display.setShowLabels,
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
  </>
);
