import { useRef, type PointerEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { plotTheme } from '../../styles/plotTheme';
import { childTestId } from '../../testIds';
import { toWorld, type View, type WorldSize } from './heatmapCanvas';
import { centroid, isComplete, kindOf, toPlanPoint, type Point } from './heatLimitations';
import type { HeatLimitation } from './sensorHeatmapTypes';
import type { HeatLimitationEditor } from './HeatLimitationEditor';

const DRAFT_COLOR = plotTheme.brandOrange;
const AREA_COLOR = plotTheme.brandBlue;
/** A cut-out: no heat in it. */
const CUTOUT_COLOR = '#b42318';
/** A hard border: the heat stops at it. */
const BARRIER_COLOR = '#212529';
const HANDLE_RADIUS = 7;

/** Plan point -> screen position, and a list of them as SVG "points". */
type Projection = { screen: (point: Point) => [number, number]; path: (points: Point[]) => string };

/** The hatching of the cut-outs. */
export const CutoutHatch = ({ id }: { id: string }) => (
  <defs>
    <pattern id={id} width={8} height={8} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1={0} y1={0} x2={0} y2={8} stroke={CUTOUT_COLOR} strokeWidth={1.5} strokeOpacity={0.45} />
    </pattern>
  </defs>
);

/** A saved limitation: an area outlined (blue), a cut-out red and hatched, a hard border a solid dark line; with its name. */
export const SavedLimitationShape = ({
  area,
  projection: { screen, path },
  hatchId,
  testId,
}: {
  area: HeatLimitation;
  projection: Projection;
  hatchId: string;
  testId: string;
}) => {
  const kind = kindOf(area);
  const [cx, cy] = screen(centroid(area.points));
  const color = kind === 'area' ? AREA_COLOR : kind === 'cutout' ? CUTOUT_COLOR : BARRIER_COLOR;
  return (
    <g data-testid={childTestId(testId, 'area')} data-test-key={area.id} data-kind={kind}>
      {kind === 'barrier' ? (
        <polyline
          points={path(area.points)}
          fill="none"
          stroke={BARRIER_COLOR}
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <polygon
          points={path(area.points)}
          fill={kind === 'cutout' ? `url(#${hatchId})` : 'none'}
          stroke={color}
          strokeWidth={1.5}
          strokeDasharray="6 4"
        />
      )}
      {area.name && (
        <text x={cx} y={cy} textAnchor="middle" fontSize={12} fontWeight={600} fill={color} className="heat-limit-label">
          {area.name}
        </text>
      )}
    </g>
  );
};

/** Dragging a draft point: the pointer handlers of the handles. */
const useHandleDrag = (
  editor: HeatLimitationEditor,
  view: View,
  world: WorldSize,
  svgRef: RefObject<SVGSVGElement | null>,
) => {
  const dragging = useRef<number | null>(null);
  const planPointAt = (event: PointerEvent): Point | null => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) {
      return null;
    }
    return toPlanPoint(toWorld(view, event.clientX - rect.left, event.clientY - rect.top), world);
  };
  return {
    onDown: (index: number) => (event: PointerEvent<SVGCircleElement>) => {
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      dragging.current = index;
    },
    onMove: (event: PointerEvent<SVGCircleElement>) => {
      if (dragging.current == null) {
        return;
      }
      const point = planPointAt(event);
      if (point) {
        editor.movePoint(dragging.current, point);
      }
    },
    onUp: (event: PointerEvent<SVGCircleElement>) => {
      dragging.current = null;
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
  };
};

/** One draggable point of the draft; a double-click removes it (`onRemove`). */
const DraftHandle = ({
  index,
  at: [x, y],
  drag,
  onRemove,
  testId,
}: {
  index: number;
  at: [number, number];
  drag: ReturnType<typeof useHandleDrag>;
  onRemove: () => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <circle
      data-testid={childTestId(testId, 'handle')}
      data-test-key={index}
      cx={x}
      cy={y}
      r={HANDLE_RADIUS}
      fill="#ffffff"
      stroke={DRAFT_COLOR}
      strokeWidth={2}
      className="heat-limit-handle"
      onPointerDown={drag.onDown(index)}
      onPointerMove={drag.onMove}
      onPointerUp={drag.onUp}
      onPointerCancel={drag.onUp}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onRemove();
      }}
    >
      <title>{t('heat_limit_handle_hint')}</title>
    </circle>
  );
};

/** The draft: its shape and its draggable points (double-click removes one). */
export const DraftLimitationShape = ({
  editor,
  draft,
  projection: { screen, path },
  view,
  world,
  svgRef,
  testId,
}: {
  editor: HeatLimitationEditor;
  draft: NonNullable<HeatLimitationEditor['draft']>;
  projection: Projection;
  view: View;
  world: WorldSize;
  svgRef: RefObject<SVGSVGElement | null>;
  testId: string;
}) => {
  const drag = useHandleDrag(editor, view, world, svgRef);
  return (
    <g data-testid={childTestId(testId, 'draft-shape')}>
      {draft.kind !== 'barrier' && isComplete(draft) ? (
        <polygon points={path(draft.points)} fill={DRAFT_COLOR} fillOpacity={0.15} stroke={DRAFT_COLOR} strokeWidth={2} />
      ) : (
        <polyline
          points={path(draft.points)}
          fill="none"
          stroke={DRAFT_COLOR}
          strokeWidth={draft.kind === 'barrier' ? 3 : 2}
          strokeLinecap="round"
        />
      )}
      {draft.points.map((point, index) => (
        <DraftHandle
          key={index}
          index={index}
          at={screen(point)}
          drag={drag}
          onRemove={() => editor.removePoint(index)}
          testId={testId}
        />
      ))}
    </g>
  );
};
