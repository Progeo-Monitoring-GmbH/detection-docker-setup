import { useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { viewBoxAttribute } from '../components/device/planViewBox';
import { usePlanViewBox, ZOOM_STEP } from '../components/device/usePlanViewBox';
import ZoomControls from '../components/device/ZoomControls';
import { WheelZoomHint } from '../components/ui/wheelZoom';
import { repeatedTestId } from '../testIds';
import { mpleLabel, type ReviewedCable } from './autoRepair';
import { classNames, overviewStatus } from './autoRepairView';
import { usePlanImage } from './DmTransferStep';

/** The natural size of an image (null until it loaded). */
const useImageSize = (src: string | null) => {
  const [size, setSize] = useState<{ src: string; width: number; height: number } | null>(null);
  useEffect(() => {
    if (!src) {
      return undefined;
    }
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (!cancelled && image.naturalWidth > 0) {
        setSize({ src, width: image.naturalWidth, height: image.naturalHeight });
      }
    };
    image.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);
  return size && size.src === src ? size : null;
};

/** What the lines do on the plan: a click selects one (unless the press
 * moved the plan), hovering highlights it. */
type LinePick = {
  onSelect?: (index: number) => void;
  onHighlight?: (index: number | null) => void;
  wasDragged: () => boolean;
};

/** One line: its start as dot with the number - clicked, it is selected (a
 * wide invisible stroke makes it easy to hit). `unit`: dots and numbers keep
 * their size on screen. */
const CableLine = ({
  cable,
  size,
  unit,
  highlighted,
  selected,
  pick,
}: {
  cable: ReviewedCable;
  size: { width: number; height: number };
  unit: number;
  highlighted: boolean;
  selected: boolean;
  pick: LinePick;
}) => {
  const [[x1, y1], [x2, y2]] = cable.line;
  const [hx, hy] = [x1 * size.width, y1 * size.height];
  return (
    <g
      className={classNames(
        'auto-repair-line',
        `auto-repair-line--${overviewStatus(cable)}`,
        highlighted && 'auto-repair-line--highlighted',
        selected && 'auto-repair-line--selected',
        pick.onSelect && 'auto-repair-line--pickable',
      )}
      onClick={() => {
        if (!pick.wasDragged()) {
          pick.onSelect?.(cable.index);
        }
      }}
      onMouseEnter={() => pick.onHighlight?.(cable.index)}
      onMouseLeave={() => pick.onHighlight?.(null)}
      {...repeatedTestId('auto-repair-overview-line', cable.index)}
    >
      <title>{cable.number == null ? 'Line without a number' : mpleLabel(cable.number)}</title>
      <line x1={hx} y1={hy} x2={x2 * size.width} y2={y2 * size.height} vectorEffect="non-scaling-stroke" />
      <line
        className="auto-repair-line-hit"
        x1={hx}
        y1={hy}
        x2={x2 * size.width}
        y2={y2 * size.height}
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={hx} cy={hy} r={5 * unit} />
      <text x={hx + 7 * unit} y={hy - 7 * unit} fontSize={15 * unit} strokeWidth={3 * unit}>
        {cable.number ?? '?'}
      </text>
    </g>
  );
};

/** The plan's cursor: grabbing while dragged, grab while zoomed in. */
const svgClassName = (dragging: boolean, zoomed: boolean) => {
  if (dragging) {
    return 'auto-repair-overview-svg auto-repair-overview-svg--grabbing';
  }
  return zoomed ? 'auto-repair-overview-svg auto-repair-overview-svg--grab' : 'auto-repair-overview-svg';
};

/** The lines over the plan: read ones green, inferred amber, unreadable red,
 * the start as dot with the number - the hovered line stands out, a clicked
 * one is selected (onSelect). Zoomed and
 * moved like the other plans (usePlanViewBox: Ctrl + wheel, drag, two fingers). */
const CableOverview = ({
  imageUrl,
  cables,
  highlighted,
  selected,
  onSelect,
  onHighlight,
}: {
  imageUrl: string | null | undefined;
  cables: ReviewedCable[];
  highlighted: number | null;
  /** The line the next badge numbers. */
  selected: number | null;
  /** A line clicked on the plan. */
  onSelect?: (index: number) => void;
  /** A line hovered on the plan (null: none). */
  onHighlight?: (index: number | null) => void;
}) => {
  const src = usePlanImage(imageUrl);
  const size = useImageSize(src);
  const svgRef = useRef<SVGSVGElement>(null);
  // The SVG exists once the image loaded - its listeners follow then.
  const view = usePlanViewBox(svgRef, size?.width ?? 1, size?.height ?? 1, Boolean(src && size));
  if (!src || !size) {
    return (
      <div className="auto-repair-overview auto-repair-overview--loading">
        <Spinner animation="border" size="sm" />
      </div>
    );
  }
  // Dots and numbers keep their size on screen at every zoom.
  const unit = view.box.w / 1000;
  return (
    <div
      className="auto-repair-overview"
      // The plan's own proportions (only known once it loaded).
      style={{ aspectRatio: `${size.width} / ${size.height}` }}
      data-testid="auto-repair-overview"
    >
      <svg
        ref={svgRef}
        viewBox={viewBoxAttribute(view.box)}
        preserveAspectRatio="xMidYMid meet"
        className={svgClassName(view.dragging, view.zoomed)}
        style={{ touchAction: view.touchAction }}
        role="img"
        aria-label="Lageplan with the MPLE lines"
        data-testid="auto-repair-overview-plan"
        {...view.handlers}
      >
        <image href={src} x={0} y={0} width={size.width} height={size.height} preserveAspectRatio="none" />
        {cables.map((cable) => (
          <CableLine
            key={cable.index}
            cable={cable}
            size={size}
            unit={unit}
            highlighted={highlighted === cable.index}
            selected={selected === cable.index}
            pick={{ onSelect, onHighlight, wasDragged: view.wasDragged }}
          />
        ))}
      </svg>
      <WheelZoomHint visible={view.wheelHint} radius={10} testId="auto-repair-overview-wheel-hint" />
      <ZoomControls
        onZoomIn={() => view.zoomBy(ZOOM_STEP)}
        onZoomOut={() => view.zoomBy(1 / ZOOM_STEP)}
        onReset={view.reset}
        zoomOutDisabled={!view.zoomed}
        resetDisabled={!view.zoomed}
        testId="auto-repair-overview-zoom"
      />
    </div>
  );
};

export default CableOverview;
