import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Button, ButtonGroup } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { getBackendUrl } from '../../backendUrl';
import { useLageplanImageState } from '../device/useLageplanImage';
import { WheelZoomHint, useWheelHint, useZoomWheel } from '../ui/wheelZoom';
import type { Peak, View } from './potentialInterpolation';
import { localDelta, pixelToMeters, type ColorSettings, type Row } from './heatmapV2Model';
import type { V2Plan } from './heatmapV2Types';
import type { MapTrack } from './heatmapV2PeakHistory';
import { MarkerLayer, MarkerMenu, type MarkerTarget, type MenuState } from './HeatmapV2MarkerLayer';
import {
  angleTowards,
  moveReference,
  moveSuspect,
  referenceLabel,
  updateReference,
  type Markers,
  type Point,
} from './heatmapV2Markers';
import { drawCircles, drawPlan, drawSurface, type MapLayers } from './heatmapV2MapCanvas';
import { PeakLayer, PointLayer, TrackLayer } from './HeatmapV2MapLayers';
import './HeatmapV2.css';

const MAX_ZOOM = 32;

type HeatmapV2MapProps = {
  plan: V2Plan;
  drawing: 'surface' | 'circles';
  rows: Row[];
  settings: ColorSettings;
  range: { min: number; max: number } | null;
  layers: MapLayers;
  view: View;
  onViewChange: (view: View) => void;
  showPoints: boolean;
  selected: ReadonlySet<number>;
  onPointClick: (nr: number) => void;
  peaks: Peak[] | null;
  /** The course of the stored maxima (staff) - null: not shown. */
  tracks?: MapTrack[] | null;
  onTrackClick?: (track: number) => void;
  /** The value under the pointer (metres) - null outside the field. */
  valueAt: (x: number, y: number) => number | null;
  unit: string;
  /** Reference points and suspected spots (spec 9), kept by the viewer. */
  markers: Markers;
  onMarkersChange: (update: (markers: Markers) => Markers) => void;
};

type Drag = {
  x: number;
  y: number;
  view: View;
  shift: boolean;
  moved: boolean;
  /** A grabbed marker, handle or label - otherwise the plan moves. */
  target?: MarkerTarget;
  /** Marker position minus pointer (metres), or the label's offset at the start. */
  grab?: Point;
  /** The markers before the drag - Escape puts them back. */
  origin?: Markers;
};

export const fullView = (plan: V2Plan): View => ({ x: 0, y: 0, w: plan.width, h: plan.height });

/** A view zoomed by `factor` around (cx, cy) (image pixels), kept inside the plan, 1×-32×. */
const zoomed = (plan: V2Plan, view: View, factor: number, cx: number, cy: number): View => {
  const w = Math.min(plan.width, Math.max(plan.width / MAX_ZOOM, view.w / factor));
  const h = (w * plan.height) / plan.width;
  return clampView(plan, { x: cx - ((cx - view.x) * w) / view.w, y: cy - ((cy - view.y) * h) / view.h, w, h });
};

const clampView = (plan: V2Plan, view: View): View => ({
  ...view,
  x: Math.min(Math.max(0, view.x), plan.width - view.w),
  y: Math.min(Math.max(0, view.y), plan.height - view.h),
});

/** The drag's start view moved along with the pointer, kept inside the plan. */
const panned = (plan: V2Plan, start: Drag, view: View, px: number, py: number): View => {
  const dx = ((px - start.x) * start.view.w) / view.w;
  const dy = ((py - start.y) * start.view.h) / view.h;
  return clampView(plan, { ...start.view, x: start.view.x - dx, y: start.view.y - dy });
};

/** The view a Shift + drag rectangle zooms to - null below 5 units a side (spec 4, in the reference's 602 × 402 plan). */
const rectZoom = (plan: V2Plan, rect: View): View | null => {
  const bigEnough = rect.w >= (5 * plan.width) / 602 && rect.h >= (5 * plan.height) / 402;
  if (!bigEnough) return null;
  // Centred on the rectangle, the plan's aspect kept, 1×-32×.
  const aspect = plan.height / plan.width;
  const w = Math.min(plan.width, Math.max(plan.width / MAX_ZOOM, rect.w, rect.h / aspect));
  const h = w * aspect;
  return clampView(plan, { x: rect.x + rect.w / 2 - w / 2, y: rect.y + rect.h / 2 - h / 2, w, h });
};

/** What a grab keeps: a cross' position minus the pointer `at`, a label's offset - nothing for an X handle. */
const grabOffset = (target: MarkerTarget, markers: Markers, at: Point): Point | undefined => {
  if (target.kind === 'label') {
    const offset = markers.offsets[target.key];
    return { x: offset?.dx ?? 0, y: offset?.dy ?? 0 };
  }
  if (target.kind === 'handle') return undefined;
  const crosses: (Point & { id: number })[] = target.kind === 'ref' ? markers.refs : markers.suspects;
  const marker = crosses.find((m) => m.id === target.id);
  return marker && { x: marker.x - at.x, y: marker.y - at.y };
};

/** The zoom buttons: in, out (at the view's centre) and the whole plan. */
const ZoomBar = ({ plan, view, onViewChange }: Pick<HeatmapV2MapProps, 'plan' | 'view' | 'onViewChange'>) => {
  const { t } = useTranslation();
  const zoomCentre = (factor: number) => onViewChange(zoomed(plan, view, factor, view.x + view.w / 2, view.y + view.h / 2));
  return (
    <div className="heatmap-v2-zoombar">
      <ButtonGroup size="sm">
        <Button variant="outline-secondary" onClick={() => zoomCentre(1.5)} aria-label={t('heatmap_v2_zoom_in')}>
          +
        </Button>
        <Button variant="outline-secondary" onClick={() => zoomCentre(1 / 1.5)} aria-label={t('heatmap_v2_zoom_out')}>
          −
        </Button>
        <Button variant="outline-secondary" onClick={() => onViewChange(fullView(plan))} data-testid="heatmap-v2-full-view">
          {t('heatmap_v2_full_view')}
        </Button>
      </ButtonGroup>
      <span className="small text-muted">
        {t('heatmap_v2_zoom_hint')} · {t('heatmap_v2_marker_hint')}
      </span>
    </div>
  );
};

/**
 * The plan with the heat (canvas) and the measure points, maxima and the
 * selection on top (SVG in image pixels, the same view). Ctrl + wheel zooms
 * at the pointer, dragging moves, Shift + drag zooms to a rectangle.
 */
const HeatmapV2Map = ({
  plan,
  drawing,
  rows,
  settings,
  range,
  layers,
  view,
  onViewChange,
  showPoints,
  selected,
  onPointClick,
  peaks,
  tracks = null,
  onTrackClick,
  valueAt,
  unit,
  markers,
  onMarkersChange,
}: HeatmapV2MapProps) => {
  const { t } = useTranslation();
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [cssWidth, setCssWidth] = useState(800);
  const [hover, setHover] = useState<{ left: number; top: number; text: string[] } | null>(null);
  const [rect, setRect] = useState<View | null>(null);
  const drag = useRef<Drag | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  /** The reference whose X axis turns towards the next clicked point. */
  const [aligning, setAligning] = useState<number | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const changeMarkers = useRef(onMarkersChange);
  changeMarkers.current = onMarkersChange;

  // Escape stops aligning and undoes a running marker drag (the menu closes itself).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setAligning(null);
      const origin = drag.current?.origin;
      if (origin) {
        drag.current = null;
        changeMarkers.current(() => origin);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [wheelHint, showWheelHint] = useWheelHint();
  const { image } = useLageplanImageState(plan.url ? getBackendUrl(plan.url) : null);

  useEffect(() => {
    const element = frameRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setCssWidth(Math.max(200, Math.round(entry.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const cssHeight = Math.round((cssWidth * view.h) / view.w);
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

  // Image pixel of a pointer position.
  const pointerPixel = (clientX: number, clientY: number) => {
    const box = canvasRef.current!.getBoundingClientRect();
    return {
      px: view.x + ((clientX - box.left) / box.width) * view.w,
      py: view.y + ((clientY - box.top) / box.height) * view.h,
      left: clientX - box.left,
      top: clientY - box.top,
    };
  };

  useZoomWheel(
    frameRef,
    (event) => {
      const { px, py } = pointerPixel(event.clientX, event.clientY);
      onViewChange(zoomed(plan, view, event.deltaY < 0 ? 1.25 : 1 / 1.25, px, py));
    },
    showWheelHint,
  );

  // Plan, heat, isolines - the circles of the single-point products.
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const size = { width: Math.round(cssWidth * dpr), height: Math.round(cssHeight * dpr), dpr, view };
    canvas.width = size.width;
    canvas.height = size.height;
    drawPlan(context, image, size);
    const colors = range && { settings, range };
    if (drawing === 'surface') drawSurface(context, layers, colors, size);
    else if (colors) drawCircles(context, rows, layers.threshold, colors, size);
  }, [image, view, cssWidth, cssHeight, dpr, layers, settings, range, drawing, rows]);

  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    const { px, py } = pointerPixel(event.clientX, event.clientY);
    drag.current = { x: px, y: py, view, shift: event.shiftKey, moved: false };
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };

  // A cross, an X handle or a label was grabbed: it follows the pointer, the plan stays.
  const onGrab = (target: MarkerTarget, event: ReactPointerEvent) => {
    const { px, py } = pointerPixel(event.clientX, event.clientY);
    const grab = grabOffset(target, markers, pixelToMeters(plan, px, py));
    drag.current = { x: px, y: py, view, shift: false, moved: false, target, grab, origin: markers };
    frameRef.current?.setPointerCapture?.(event.pointerId);
  };

  const dragMarker = (start: Drag, px: number, py: number, shift: boolean) => {
    const target = start.target!;
    const at = pixelToMeters(plan, px, py);
    const grab = start.grab ?? { x: 0, y: 0 };
    if (target.kind === 'ref') onMarkersChange((m) => moveReference(m, target.id, { x: at.x + grab.x, y: at.y + grab.y }));
    else if (target.kind === 'suspect') onMarkersChange((m) => moveSuspect(m, target.id, { x: at.x + grab.x, y: at.y + grab.y }));
    else if (target.kind === 'handle') {
      onMarkersChange((m) => {
        const ref = m.refs.find((r) => r.id === target.id);
        return ref && !ref.locked ? updateReference(m, ref.id, { angle: angleTowards(ref, at, shift) }) : m;
      });
    } else {
      onMarkersChange((m) => ({
        ...m,
        offsets: { ...m.offsets, [target.key]: { dx: grab.x + px - start.x, dy: grab.y + py - start.y } },
      }));
    }
  };

  // A drag (once moved) moves its marker or the plan; Shift + drag spans the zoom rectangle.
  const dragTo = (start: Drag, px: number, py: number, shift: boolean) => {
    if (start.target) {
      if (start.moved) dragMarker(start, px, py, shift);
    } else if (start.shift) {
      setRect({ x: Math.min(start.x, px), y: Math.min(start.y, py), w: Math.abs(px - start.x), h: Math.abs(py - start.y) });
    } else if (start.moved) {
      onViewChange(panned(plan, start, view, px, py));
    }
  };

  const openMenu = (target: MarkerTarget | null, event: ReactMouseEvent) => {
    event.preventDefault();
    setAligning(null);
    setHover(null);
    const { px, py } = pointerPixel(event.clientX, event.clientY);
    setMenu({
      clientX: event.clientX,
      clientY: event.clientY,
      at: pixelToMeters(plan, px, py),
      target: target && (target.kind === 'ref' || target.kind === 'suspect') ? { kind: target.kind, id: target.id } : null,
    });
  };
  // The handle opens the menu of its reference.
  const openMarkerMenu = (target: MarkerTarget | null, event: ReactMouseEvent) =>
    openMenu(target?.kind === 'handle' ? { kind: 'ref', id: target.id } : target, event);

  /** The tooltip at `meters`: the place, the value there and the signed local coordinates to the active reference (spec 9). */
  const hoverText = (meters: Point) => {
    const value = valueAt(meters.x, meters.y);
    const active = markers.refs.find((r) => r.id === markers.active);
    const local = active ? localDelta(active, meters, active.angle) : null;
    return [
      `x ${meters.x.toFixed(2)} m · y ${meters.y.toFixed(2)} m`,
      value == null ? t('heatmap_v2_outside') : `≈ ${value.toFixed(2)} ${unit}`,
      ...(active && local
        ? [t('heatmap_v2_marker_local', { label: referenceLabel(active), x: local.x.toFixed(2), y: local.y.toFixed(2) })]
        : []),
    ];
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const { px, py, left, top } = pointerPixel(event.clientX, event.clientY);
    const start = drag.current;
    if (start) {
      // A marker follows smaller moves than the plan.
      const tolerance = view.w / (start.target ? 400 : 200);
      start.moved = start.moved || Math.hypot(px - start.x, py - start.y) > tolerance;
      dragTo(start, px, py, event.shiftKey);
      return;
    }
    if (menu) return;
    setHover({ left, top, text: hoverText(pixelToMeters(plan, px, py)) });
  };

  // Aligning: a click turns the reference's X axis towards the clicked point.
  const alignAt = (id: number, event: ReactPointerEvent) => {
    const { px, py } = pointerPixel(event.clientX, event.clientY);
    const at = pixelToMeters(plan, px, py);
    setAligning(null);
    onMarkersChange((m) => {
      const ref = m.refs.find((r) => r.id === id);
      return ref ? updateReference(m, id, { angle: angleTowards(ref, at, event.shiftKey) }) : m;
    });
  };

  const onPointerUp = (event: ReactPointerEvent) => {
    const start = drag.current;
    drag.current = null;
    if (!start || start.target) return;
    if (aligning != null && !start.moved) {
      alignAt(aligning, event);
      return;
    }
    if (start.shift && rect) {
      setRect(null);
      const zoom = rectZoom(plan, rect);
      if (zoom) onViewChange(zoom);
    }
  };

  const unitPx = view.w / cssWidth; // one CSS pixel in image pixels
  const visibleRows = useMemo(
    () => rows.filter((row) => row.px >= view.x && row.px <= view.x + view.w && row.py >= view.y && row.py <= view.y + view.h),
    [rows, view],
  );

  return (
    <div className="heatmap-v2-map">
      <ZoomBar plan={plan} view={view} onViewChange={onViewChange} />
      {aligning != null && (
        <div className="heatmap-v2-aligning small" data-testid="heatmap-v2-aligning">
          {t('heatmap_v2_marker_align_hint')}
          <Button size="sm" variant="link" onClick={() => setAligning(null)}>
            {t('heatmap_v2_marker_cancel')}
          </Button>
        </div>
      )}
      <div
        ref={frameRef}
        className={aligning != null ? 'heatmap-v2-frame heatmap-v2-frame--aligning' : 'heatmap-v2-frame'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHover(null)}
        onContextMenu={(event) => openMenu(null, event)}
        data-testid="heatmap-v2-map"
      >
        <canvas ref={canvasRef} className="heatmap-v2-canvas" style={{ height: cssHeight }} />
        <svg className="heatmap-v2-overlay" viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} style={{ height: cssHeight }}>
          <PointLayer rows={visibleRows} showPoints={showPoints} selected={selected} unitPx={unitPx} onPointClick={onPointClick} />
          <TrackLayer plan={plan} tracks={tracks ?? []} unitPx={unitPx} onTrackClick={onTrackClick} />
          <PeakLayer plan={plan} peaks={peaks ?? []} unitPx={unitPx} />
          <MarkerLayer plan={plan} view={view} markers={markers} unitPx={unitPx} onGrab={onGrab} onMenu={openMarkerMenu} />
          {rect && (
            <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} className="heatmap-v2-rect" strokeWidth={unitPx} strokeDasharray={`${4 * unitPx} ${3 * unitPx}`} />
          )}
        </svg>
        {menu &&
          createPortal(
            <MarkerMenu state={menu} markers={markers} onChange={onMarkersChange} onAlign={setAligning} onClose={closeMenu} />,
            document.body,
          )}
        {hover && (
          <div className="heatmap-v2-tooltip" style={{ left: hover.left + 12, top: hover.top + 12 }}>
            {hover.text.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        )}
        <WheelZoomHint visible={wheelHint} testId="heatmap-v2-wheel-hint" />
      </div>
    </div>
  );
};

export default HeatmapV2Map;
