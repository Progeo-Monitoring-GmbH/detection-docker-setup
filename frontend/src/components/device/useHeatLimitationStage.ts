/**
 * State and input of HeatLimitationStage around the editor: D held to
 * remove points, the auto-detected areas (heat-limitations/detect/) and the
 * pointer on the plan.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { getBackendUrl } from '../../backendUrl';
import { isTypingTarget } from '../ui/keys';
import { listenWindowKeys } from '../ui/windowKeys';
import { toWorld, type View, type WorldSize } from './heatmapCanvas';
import type { useHeatLimitationEditor } from './HeatLimitationEditor';
import { pointsInScreenRect, toPlanPoint } from './heatLimitations';
import type { HeatLimitation, SensorHeatmapLageplanData } from './sensorHeatmapTypes';
import { type AreaRect, usePanZoomGestures } from './useHeatmapViewport';
import { useLageplanImageState } from './useLageplanImage';

/** An area proposed by heat-limitations/detect/: a field marked by green
 * lines on the plan (marked), else a building outline on it, or around sensors outside
 * every outline (cluster). */
export type ProposedArea = Pick<HeatLimitation, 'name' | 'points'> & { sensors: number; source: 'outline' | 'marked' | 'cluster' };
export type Proposal = { areas: ProposedArea[]; sensors: number; clustered: number };

/** The plan's image - its size is the world (image pixels) and the bounds
 * of the view. */
export const useStagePlanImage = (plan: SensorHeatmapLageplanData) => {
  const { image, pending } = useLageplanImageState(plan.url ? getBackendUrl(plan.url) : null);
  const world = useMemo<WorldSize | null>(
    () => (image ? { width: image.naturalWidth, height: image.naturalHeight } : null),
    [image],
  );
  const bounds = useMemo(
    () => (world ? { left: 0, top: 0, right: world.width, bottom: world.height } : null),
    [world],
  );
  return { image, pending, world, bounds };
};

const isPlainD = (event: KeyboardEvent) =>
  event.key.toLowerCase() === 'd' && !event.ctrlKey && !event.metaKey && !event.altKey && !isTypingTarget(event.target);

/** D held while an area is drawn or edited: a drag over the plan removes
 * the draft's points in the rectangle (as D + drag removes measure points
 * in step 5). Not while typing, e.g. the area's name. */
const useDHeld = (drawing: boolean) => {
  const [dHeld, setDHeld] = useState(false);
  useEffect(() => {
    if (!drawing) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isPlainD(event)) {
        setDHeld(true);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'd') {
        setDHeld(false);
      }
    };
    return listenWindowKeys(onKeyDown, onKeyUp, () => setDHeld(false));
  }, [drawing]);
  return dHeld;
};

/** What the keys do while `draft` (the editor's) is drawn: D held removes
 * points; Shift + drag draws an area or a cut-out as a rectangle - the
 * quick way to cut a room out. */
export const useDrawKeys = (draft: { kind: HeatLimitation['kind'] } | null) => {
  const drawing = draft != null;
  const dHeld = useDHeld(drawing);
  return { dHeld, removing: drawing && dHeld, canRectangle: drawing && draft.kind !== 'barrier' };
};

/** Auto heat limitations: the areas proposed for the plan (shown instead
 * of the stored ones until applied or discarded). `replaceAreas` stores
 * them - true once stored. */
export const useHeatLimitationProposal = (
  plan: { id: number; location_id?: number | null },
  replaceAreas: (areas: ProposedArea[]) => Promise<boolean>,
) => {
  const auth = useAuth();
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState('');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const detect = () => {
    setDetecting(true);
    setDetectError('');
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${plan.location_id}/heat-limitations/detect/`,
      { lageplan_id: plan.id },
      (response) => {
        setDetecting(false);
        setProposal((response?.data ?? { areas: [], sensors: 0, clustered: 0 }) as Proposal);
      },
      (error) => {
        setDetecting(false);
        const reason = (error as { response?: { data?: { reason?: string } } })?.response?.data?.reason;
        setDetectError(reason || 'The heat limitations could not be detected');
      },
    );
  };
  const apply = async () => {
    if (proposal && (await replaceAreas(proposal.areas))) {
      setProposal(null);
    }
  };
  return { detecting, detectError, proposal, detect, apply, discard: () => setProposal(null) };
};

/** A screen point as a normalized plan position. */
const planPointAt = (sx: number, sy: number, view: View, world: WorldSize) => toPlanPoint(toWorld(view, sx, sy), world);

/** Whether the rectangle (screen pixels) was really dragged - not a click. */
const isDragged = ([x0, y0, x1, y1]: AreaRect) => Math.abs(x1 - x0) > 2 && Math.abs(y1 - y0) > 2;

/** Whether the world point lies on the plan image. */
const onPlan = ([wx, wy]: [number, number], world: WorldSize) =>
  wx >= 0 && wy >= 0 && wx <= world.width && wy <= world.height;

/** A finished drag while drawing: the rectangle becomes the draft's shape
 * (Shift + drag, `rectangle`) or removes the draft's points in it (D + drag). */
const applyDraggedRect = (
  editor: ReturnType<typeof useHeatLimitationEditor>,
  rect: AreaRect,
  view: View,
  world: WorldSize,
  rectangle: boolean,
) => {
  if (rectangle) {
    if (isDragged(rect)) {
      editor.setRectangle(planPointAt(rect[0], rect[1], view, world), planPointAt(rect[2], rect[3], view, world));
    }
    return;
  }
  const inside = pointsInScreenRect(editor.draft?.points ?? [], rect, view, world);
  if (inside.length) {
    editor.removePoints(inside);
  }
};

type StageGestureOptions = {
  editor: ReturnType<typeof useHeatLimitationEditor>;
  view: View | null;
  world: WorldSize | null;
  setView: (view: View) => void;
  zoomBy: (factor: number, sx?: number, sy?: number, from?: View) => void;
  dHeld: boolean;
  canRectangle: boolean;
  onRect: (rect: AreaRect | null) => void;
  onPlainWheel: (source?: 'touch') => void;
};

/**
 * Pointer input of the stage (usePanZoomGestures): while drawing a click
 * adds a point to the draft, D + drag removes the draft's points in the
 * dragged rectangle and Shift + drag (`canRectangle`) makes the rectangle
 * its shape. `onRect` follows the dragged rectangle.
 */
export const useStageGestures = ({
  editor,
  view,
  world,
  setView,
  zoomBy,
  dHeld,
  canRectangle,
  onRect,
  onPlainWheel,
}: StageGestureOptions) => {
  const drawing = editor.draft != null;
  const removing = drawing && dHeld;
  const rectangling = useRef(false);

  const onSelect = (rect: AreaRect) => {
    if (!editor.draft || !view || !world) {
      return;
    }
    const rectangle = rectangling.current;
    rectangling.current = false;
    applyDraggedRect(editor, rect, view, world, rectangle);
  };

  return usePanZoomGestures({
    enabled: world != null,
    view,
    setView,
    zoomBy,
    onHover: () => undefined,
    onLeave: () => undefined,
    onTap: (sx, sy) => {
      // With D a click is a (too small) removal rectangle - no new point.
      if (drawing && !dHeld && view && world) {
        editor.addPoint(planPointAt(sx, sy, view, world), world);
      }
    },
    area: {
      starts: ({ shiftKey }) => {
        rectangling.current = !removing && canRectangle && shiftKey;
        return removing || rectangling.current;
      },
      onChange: onRect,
      onSelect,
    },
    wheelZoomsAt: (sx, sy) => view != null && world != null && onPlan(toWorld(view, sx, sy), world),
    onPlainWheel,
    oneFingerPans: drawing,
    onOneFingerTouch: () => onPlainWheel('touch'),
  });
};
