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
import { formatDate } from '../../main/dateFormat';
import { useLageplanImageState } from '../device/useLageplanImage';
import { WheelZoomHint, useWheelHint, useZoomWheel } from '../ui/wheelZoom';
import { color, type Grid, type Peak, type View } from './potentialInterpolation';
import {
  colorPosition,
  localDelta,
  metersToPixel,
  paintGrid,
  pixelToMeters,
  type ColorSettings,
  type Row,
  type Segment,
} from './heatmapV2Model';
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
import './HeatmapV2.css';

const MAX_ZOOM = 32;

export type MapLayers = {
  grid: Grid | null;
  /** |∇v| per grid cell (gradient view). */
  gradient: Float64Array | null;
  gradientLimit: number;
  contours: Segment[];
  contourColor: 'auto' | 'black' | 'white';
  contourWidth: number;
  showSurface: boolean;
  transparency: number;
  fade: boolean;
  threshold: number | null;
};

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

/** The hue of a selected point: (MP × 137.508°) mod 360 - independent of order and time (spec 8). */
const selectionHue = (nr: number) => (nr * 137.508) % 360;

const drawContours = (
  context: CanvasRenderingContext2D,
  segments: Segment[],
  grid: Grid,
  width: number,
  height: number,
  layers: MapLayers,
) => {
  const sx = width / grid.width;
  const sy = height / grid.height;
  const stroke = (main: boolean, colour: string, extra: number) => {
    context.beginPath();
    for (const s of segments) {
      if ((s.index % 5 === 0) !== main) continue;
      context.moveTo(s.x1 * sx, s.y1 * sy);
      context.lineTo(s.x2 * sx, s.y2 * sy);
    }
    context.strokeStyle = colour;
    context.lineWidth = layers.contourWidth * (main ? 1.9 : 1) + extra;
    context.stroke();
  };
  for (const main of [false, true]) {
    if (layers.contourColor === 'auto') {
      stroke(main, 'rgba(0,0,0,0.55)', 1.2); // contrast outline
      stroke(main, '#ffffff', 0);
    } else {
      stroke(main, layers.contourColor === 'black' ? '#000000' : '#ffffff', 0);
    }
  }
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
    const width = Math.round(cssWidth * dpr);
    const height = Math.round(cssHeight * dpr);
    canvas.width = width;
    canvas.height = height;
    context.clearRect(0, 0, width, height);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    if (image) context.drawImage(image, view.x, view.y, view.w, view.h, 0, 0, width, height);
    const grid = layers.grid;
    if (drawing === 'surface' && grid && range && layers.showSurface) {
      const pixels = paintGrid(grid, settings, range, {
        transparency: layers.transparency,
        fade: layers.fade,
        threshold: layers.threshold,
        gradient: layers.gradient,
        gradientLimit: layers.gradientLimit,
      });
      const off = document.createElement('canvas');
      off.width = grid.width;
      off.height = grid.height;
      const offContext = off.getContext('2d');
      if (offContext) {
        offContext.putImageData(new ImageData(pixels, grid.width, grid.height), 0, 0);
        context.imageSmoothingEnabled = true;
        context.drawImage(off, 0, 0, width, height);
      }
    }
    if (drawing === 'surface' && grid && layers.contours.length) {
      drawContours(context, layers.contours, grid, width, height, layers);
    }
    if (drawing === 'circles' && range) {
      const scale = width / view.w;
      for (const row of rows) {
        if (row.excluded || row.metric == null) continue;
        if (layers.threshold != null && row.metric < layers.threshold) continue;
        const [r, g, b] = color(colorPosition(row.metric, settings, range));
        context.beginPath();
        context.arc((row.px - view.x) * scale, (row.py - view.y) * scale, 10 * dpr, 0, 2 * Math.PI);
        context.fillStyle = `rgba(${r},${g},${b},0.88)`;
        context.fill();
        context.lineWidth = dpr;
        context.strokeStyle = '#8a8a8a';
        context.stroke();
      }
    }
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
    const at = pixelToMeters(plan, px, py);
    let grab: Point | undefined;
    if (target.kind === 'ref' || target.kind === 'suspect') {
      const marker =
        target.kind === 'ref' ? markers.refs.find((r) => r.id === target.id) : markers.suspects.find((s) => s.id === target.id);
      if (marker) grab = { x: marker.x - at.x, y: marker.y - at.y };
    } else if (target.kind === 'label') {
      const offset = markers.offsets[target.key];
      grab = { x: offset?.dx ?? 0, y: offset?.dy ?? 0 };
    }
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

  const onPointerMove = (event: ReactPointerEvent) => {
    const { px, py, left, top } = pointerPixel(event.clientX, event.clientY);
    const start = drag.current;
    if (start?.target) {
      start.moved = start.moved || Math.hypot(px - start.x, py - start.y) > view.w / 400;
      if (start.moved) dragMarker(start, px, py, event.shiftKey);
      return;
    }
    if (start) {
      start.moved = start.moved || Math.hypot(px - start.x, py - start.y) > view.w / 200;
      if (start.shift) {
        setRect({ x: Math.min(start.x, px), y: Math.min(start.y, py), w: Math.abs(px - start.x), h: Math.abs(py - start.y) });
      } else if (start.moved) {
        const dx = ((px - start.x) * start.view.w) / view.w;
        const dy = ((py - start.y) * start.view.h) / view.h;
        onViewChange(clampView(plan, { ...start.view, x: start.view.x - dx, y: start.view.y - dy }));
      }
      return;
    }
    if (menu) return;
    const meters = pixelToMeters(plan, px, py);
    const value = valueAt(meters.x, meters.y);
    // Signed local coordinates to the active reference (spec 9).
    const active = markers.refs.find((r) => r.id === markers.active);
    const local = active ? localDelta(active, meters, active.angle) : null;
    setHover({
      left,
      top,
      text: [
        `x ${meters.x.toFixed(2)} m · y ${meters.y.toFixed(2)} m`,
        value == null ? t('heatmap_v2_outside') : `≈ ${value.toFixed(2)} ${unit}`,
        ...(active && local
          ? [t('heatmap_v2_marker_local', { label: referenceLabel(active), x: local.x.toFixed(2), y: local.y.toFixed(2) })]
          : []),
      ],
    });
  };
  const onPointerUp = (event: ReactPointerEvent) => {
    const start = drag.current;
    drag.current = null;
    if (start?.target) return;
    // Aligning: a click (no drag) turns the reference's X axis towards it.
    if (aligning != null && start && !start.moved) {
      const { px, py } = pointerPixel(event.clientX, event.clientY);
      const at = pixelToMeters(plan, px, py);
      const id = aligning;
      setAligning(null);
      onMarkersChange((m) => {
        const ref = m.refs.find((r) => r.id === id);
        return ref ? updateReference(m, id, { angle: angleTowards(ref, at, event.shiftKey) }) : m;
      });
      return;
    }
    if (start?.shift && rect) {
      setRect(null);
      // At least 5 units a side (spec 4), in the reference's 602-wide plan.
      if (rect.w >= (5 * plan.width) / 602 && rect.h >= (5 * plan.height) / 402) {
        // Centred on the rectangle, the plan's aspect kept, 1×-32×.
        const aspect = plan.height / plan.width;
        const w = Math.min(plan.width, Math.max(plan.width / MAX_ZOOM, rect.w, rect.h / aspect));
        const h = w * aspect;
        onViewChange(clampView(plan, { x: rect.x + rect.w / 2 - w / 2, y: rect.y + rect.h / 2 - h / 2, w, h }));
      }
    }
  };

  const unitPx = view.w / cssWidth; // one CSS pixel in image pixels
  const visibleRows = useMemo(
    () => rows.filter((row) => row.px >= view.x && row.px <= view.x + view.w && row.py >= view.y && row.py <= view.y + view.h),
    [rows, view],
  );

  return (
    <div className="heatmap-v2-map">
      <div className="heatmap-v2-zoombar">
        <ButtonGroup size="sm">
          <Button variant="outline-secondary" onClick={() => onViewChange(zoomed(plan, view, 1.5, view.x + view.w / 2, view.y + view.h / 2))} aria-label={t('heatmap_v2_zoom_in')}>
            +
          </Button>
          <Button variant="outline-secondary" onClick={() => onViewChange(zoomed(plan, view, 1 / 1.5, view.x + view.w / 2, view.y + view.h / 2))} aria-label={t('heatmap_v2_zoom_out')}>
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
          {visibleRows.map((row) => {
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
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => onPointClick(row.nr)}
              >
                <title>
                  {`MP ${row.nr}${row.name ? ` (${row.name})` : ''}: ${row.value == null ? '—' : row.value.toFixed(2)} · x ${row.x_m.toFixed(2)} m, y ${row.y_m.toFixed(2)} m${row.excluded ? ` · ${t('heatmap_v2_excluded')}` : ''}`}
                </title>
              </circle>
            );
          })}
          {(tracks ?? []).map((track) => {
            const pixels = track.path.map((at) => metersToPixel(plan, at.x, at.y));
            const line = pixels.map(({ px, py }) => `${px},${py}`).join(' ');
            const last = pixels[pixels.length - 1];
            const first = track.path[0];
            const end = track.path[track.path.length - 1];
            const className = [
              'heatmap-v2-track',
              track.conspicuous && 'heatmap-v2-track--conspicuous',
              track.selected && 'heatmap-v2-track--selected',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <g
                key={`t${track.track}`}
                className={className}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => onTrackClick?.(track.track)}
                data-testid="heatmap-v2-track"
              >
                <title>{`T${track.track} · ${track.path.length} × · ${formatDate(first.at)} – ${formatDate(end.at)}`}</title>
                <polyline className="heatmap-v2-track-halo" points={line} strokeWidth={(track.selected ? 7 : 5) * unitPx} />
                <polyline className="heatmap-v2-track-line" points={line} strokeWidth={(track.selected ? 3.5 : 2) * unitPx} />
                {pixels.map(({ px, py }, index) => (
                  <circle key={index} className="heatmap-v2-track-dot" cx={px} cy={py} r={(index === pixels.length - 1 ? 4 : 2) * unitPx} />
                ))}
                <text x={last.px + 8 * unitPx} y={last.py + 4 * unitPx} fontSize={12 * unitPx}>{`T${track.track}`}</text>
              </g>
            );
          })}
          {(peaks ?? []).map((peak, index) => {
            const { px, py } = metersToPixel(plan, peak.x, peak.y);
            return (
              <g key={`m${index}`} className="heatmap-v2-peak">
                <circle cx={px} cy={py} r={9 * unitPx} strokeWidth={2.5 * unitPx} />
                <text x={px + 11 * unitPx} y={py - 9 * unitPx} fontSize={13 * unitPx}>{`M${index + 1}`}</text>
              </g>
            );
          })}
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
