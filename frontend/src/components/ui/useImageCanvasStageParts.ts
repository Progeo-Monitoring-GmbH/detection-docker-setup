/**
 * Parts of the plan canvas (ImageCanvasStage, useImageCanvasStage) that
 * combine its hooks: the view, F fitting it, a dm band end being dragged
 * (E), the points as drawn (moved band end, "Repair order") and the
 * canvas' cursor and badge.
 */
import { useMemo, useRef, useState } from 'react';
import { repairItems, type RepairOverlay } from './drawSensorRepair';
import {
  CANVAS_HEIGHT,
  compactCanvasWidth,
  itemsImageArea,
  stageGeometry,
  viewForImageArea,
  type ImagePoint,
  type MarkerItem,
  type PlanImage,
  type PlanView,
} from './imageCanvasGeometry';
import { canvasBadge, canvasCursor, VIEW_KEYS, type CanvasModes, type HeldKey } from './imageCanvasModes';
import { repairHint } from './SensorRepairPanel';
import { LINE_SNAP, REPAIR_COLOR } from './sensorOrderRepair';
import type { BandEndDrag } from './useCanvasPointer';
import { useCanvasWheelZoom, usePlanView, useScreenScale } from './useImageCanvasView';
import type { SensorOrderRepair } from './useSensorOrderRepair';

type Box = [ImagePoint, ImagePoint];

/** The canvas and its view: its width, sharpness and screen scale
 * (useScreenScale), pan and zoom (usePlanView) and Ctrl + wheel zoom. */
export const useStageView = (image: PlanImage | null) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Compact: left-aligned, at the screen scale and height of the full width,
  // so a tall plan has no empty bands beside it. Its units stay the
  // alignment's (CANVAS_HEIGHT high): the plan's scale depends on the image
  // only, the points' place is relative to the drawn plan.
  const canvasWidth = compactCanvasWidth(image);
  const logical = useMemo(() => ({ width: canvasWidth, height: CANVAS_HEIGHT }), [canvasWidth]);
  const screen = useScreenScale(canvasRef, canvasWidth);
  const planView = usePlanView(logical, image);
  const wheelHint = useCanvasWheelZoom(canvasRef, planView.zoomAround);
  return { canvasRef, canvasWidth, logical, ...screen, ...planView, wheelHint };
};

/** Whether "Repair order" (numbering points again by hand) is offered: with
 * the sliders, the plan shown, not placing sensors, more than one point and
 * the location to store it on (`canStore`: someone takes the answer). */
export const canRepairOrder = (input: {
  withSliders: boolean;
  hasImage: boolean;
  placing: boolean;
  locationId: number | undefined;
  canStore: boolean;
  itemCount: number;
}) =>
  input.withSliders && input.hasImage && !input.placing && input.locationId != null && input.canStore && input.itemCount > 1;

/**
 * F: fits the view - to the selected points (D / O / L), the selected area
 * (C / X), the group being aligned, else the whole plan; F + drag to the
 * dragged area (`fitBox` while dragging). `onRelease` handles F let go: a
 * tap (no drag while held) fits the selection.
 */
export const useFitView = ({
  geometry,
  image,
  logical,
  px,
  glideTo,
  selectedItems,
  area,
  group,
  shownItems,
}: {
  geometry: ReturnType<typeof stageGeometry>;
  image: PlanImage | null;
  logical: { width: number; height: number };
  /** Canvas units per screen pixel. */
  px: number;
  glideTo: (view: PlanView) => void;
  selectedItems: Iterable<MarkerItem>;
  area: { selection: Box | null; editMode: unknown };
  /** The group being aligned (L), its points among `shownItems`. */
  group: { ids: Set<number> } | null;
  shownItems: MarkerItem[];
}) => {
  // F + drag: the area being dragged; fitDragged: F was used with a drag (no fit on its release).
  const [fitBox, setFitBox] = useState<Box | null>(null);
  const fitDragged = useRef(false);

  /** F: the selected points (D / O / L), the selected area (C / X), the
   * group being aligned - else the whole plan - as large as it fits. */
  const fitSelection = () => {
    const { transform } = geometry;
    if (!image || !transform) {
      return;
    }
    const groupItems = group ? shownItems.filter((item) => group.ids.has(Number(item.point.id))) : [];
    const target =
      itemsImageArea(selectedItems, transform, image) ??
      (area.selection && area.editMode ? area.selection : null) ??
      itemsImageArea(groupItems, transform, image);
    glideTo(target ? viewForImageArea(target, logical, image) : { zoom: 1, offsetX: 0, offsetY: 0 });
  };
  /** F + drag let go: zoom to the area - a mere click fits the selection. */
  const fitBoxDone = ([from, to]: Box) => {
    fitDragged.current = true;
    const { layout } = geometry;
    if (!image || !layout) {
      return;
    }
    const minSize = 8 * px;
    if (Math.abs(to[0] - from[0]) < minSize || Math.abs(to[1] - from[1]) < minSize) {
      fitSelection();
      return;
    }
    const toImage = ([x, y]: ImagePoint): ImagePoint => [(x - layout.drawX) / layout.scale, (y - layout.drawY) / layout.scale];
    glideTo(viewForImageArea([toImage(from), toImage(to)], logical, image, 8));
  };
  // F tapped (no drag while held): fit the selection or the plan.
  const onRelease = (key: HeldKey) => {
    if (key === 'f' && !fitDragged.current) {
      fitSelection();
    }
    fitDragged.current = false;
  };
  return { fitBox, setFitBox, fitBoxDone, onRelease };
};

/** E + drag: the dm band end being moved (shown there until it is stored);
 * `drop` stores it (`moveBandEnd`) - for a band, a point has no end. */
export const useBandEndDrag = (
  items: MarkerItem[],
  moveBandEnd: (item: { id: number; start: ImagePoint; end: ImagePoint }) => void,
) => {
  const [drag, setDrag] = useState<BandEndDrag | null>(null);
  const drop = (dropped: BandEndDrag) => {
    const item = items[dropped.index];
    setDrag(null);
    if (item?.end) {
      moveBandEnd({
        id: Number(item.point.id),
        start: dropped.which === 'start' ? dropped.at : item.start,
        end: dropped.which === 'end' ? dropped.at : item.end,
      });
    }
  };
  return { drag, setDrag, drop };
};

/** What "Repair order" draws over the points (drawSensorRepair). */
const repairOverlayOf = (
  shownItems: MarkerItem[],
  repair: Pick<SensorOrderRepair, 'result' | 'areaDrag' | 'lineStart' | 'mouse' | 'verdicts' | 'previewVerdict' | 'swapFirst'>,
): RepairOverlay => {
  const { result, areaDrag, lineStart, mouse, verdicts, swapFirst } = repair;
  const byId = new Map(shownItems.map((item) => [Number(item.point.id), item]));
  const startOf = (id: number) => byId.get(id)?.start ?? null;
  const swapItem = swapFirst != null ? byId.get(swapFirst) : undefined;
  return {
    boxes: result.boxes,
    drag: areaDrag ? { box: [areaDrag.from, areaDrag.to], remove: areaDrag.op === 'remove' } : null,
    line: lineStart ? { from: lineStart, to: mouse } : null,
    lines: result.lines.flatMap((ids, index) => {
      const [from, to] = [startOf(ids[0]), startOf(ids[ids.length - 1])];
      return from && to ? [{ from, to, ok: verdicts[index]?.ok ?? null }] : [];
    }),
    verdict: repair.previewVerdict,
    swapFirst: swapItem?.start ?? null,
    snap: LINE_SNAP,
  };
};

/** The points as drawn: a band end being dragged (E) where the mouse is; in
 * "Repair order" (`repairing`) numbered as the repair has it, with its overlay. */
export const useDrawnItems = (
  shownItems: MarkerItem[],
  bandEndDrag: BandEndDrag | null,
  repairing: boolean,
  repair: SensorOrderRepair,
) => {
  const { result, preview, klemmliste, verdicts, lineStart, mouse, swapFirst, areaDrag, previewVerdict } = repair;
  // A band end being dragged (E) is drawn where the mouse is.
  const movedItems = useMemo(
    () =>
      bandEndDrag
        ? shownItems.map((item, index) =>
            index === bandEndDrag.index ? { ...item, [bandEndDrag.which]: bandEndDrag.at } : item,
          )
        : shownItems,
    [shownItems, bandEndDrag],
  );
  const drawnItems = useMemo(
    () => (repairing ? repairItems(movedItems, result, preview, klemmliste) : movedItems),
    [repairing, movedItems, result, preview, klemmliste],
  );
  const repairOverlay = useMemo<RepairOverlay | null>(
    () =>
      repairing
        ? repairOverlayOf(shownItems, { result, areaDrag, lineStart, mouse, verdicts, previewVerdict, swapFirst })
        : null,
    [repairing, shownItems, result, areaDrag, lineStart, mouse, verdicts, previewVerdict, swapFirst],
  );
  return { drawnItems, repairOverlay };
};

/** The cursor in "Repair order": drawing an area or a line, else picking a point. */
const repairCursor = (tool: SensorOrderRepair['tool'], hovered: MarkerItem | null) => {
  if (tool === 'area' || tool === 'line') {
    return 'crosshair';
  }
  return hovered ? 'pointer' : 'grab';
};

/** The canvas' cursor and what is going on - the badge on the plan (the
 * frame glows in its colour). "Repair order" (`repairing`) has its own,
 * except while F or Space is held. */
export const stageLook = (
  modes: CanvasModes,
  repair: SensorOrderRepair | null,
  pointer: { placing: boolean; dragging: boolean; hovered: MarkerItem | null; groupIds: Set<number> | null },
) => {
  const viewKeyHeld = modes.heldKey != null && VIEW_KEYS.includes(modes.heldKey);
  if (repair && !viewKeyHeld) {
    return {
      cursor: repairCursor(repair.tool, pointer.hovered),
      badge: { text: repairHint(repair), color: REPAIR_COLOR },
    };
  }
  return { cursor: canvasCursor(modes, pointer), badge: canvasBadge(modes) };
};
