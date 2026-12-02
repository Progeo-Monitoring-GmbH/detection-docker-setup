import { useState } from 'react';
import { useWheelHint } from '../ui/wheelZoom';
import { useHeatLimitationEditor } from './HeatLimitationEditor';
import { useStageCanvas } from './heatLimitationStageDraw';
import type { WorldSize } from './heatmapCanvas';
import type { HeatLimitation, SensorHeatmapLageplanData } from './sensorHeatmapTypes';
import { type AreaRect, useHeatmapViewport } from './useHeatmapViewport';
import { useDrawKeys, useHeatLimitationProposal, useStageGestures, useStagePlanImage } from './useHeatLimitationStage';

/** The view's bounds: the plan image (useStagePlanImage). */
type PlanBounds = ReturnType<typeof useStagePlanImage>['bounds'];

type Editor = ReturnType<typeof useHeatLimitationEditor>;

/** The viewport of the plan (Ctrl + wheel zooms, drag moves) and the pointer on it. */
const useStageView = ({
  editor,
  world,
  bounds,
  height,
  keys: { dHeld, canRectangle },
  onRect,
}: {
  editor: Editor;
  world: WorldSize | null;
  bounds: PlanBounds;
  height: number;
  keys: { dHeld: boolean; canRectangle: boolean };
  onRect: (rect: AreaRect | null) => void;
}) => {
  const viewport = useHeatmapViewport({
    bounds,
    height,
    fitPlan: true,
    // As wide as the plan needs, left-aligned (like the heatmap and step 5) - no colour scale here.
    compact: true,
    reservedRight: 0,
  });
  const { view, setView, zoomBy } = viewport;
  const [wheelHint, showWheelHint] = useWheelHint();
  const gestures = useStageGestures({
    editor,
    view,
    world,
    setView,
    zoomBy,
    dHeld,
    canRectangle,
    onRect,
    onPlainWheel: showWheelHint,
  });
  return { viewport, wheelHint, gestures };
};

/**
 * Everything HeatLimitationStage shows and handles: the plan image, the
 * editor, the keys while drawing, the auto-detected areas, the viewport and
 * the pointer on the plan - and the canvas drawn from them.
 */
export const useHeatLimitationStageState = ({
  plan,
  plans,
  points,
  editable,
  onChange,
  height,
}: {
  plan: SensorHeatmapLageplanData & { id: number };
  plans: SensorHeatmapLageplanData[];
  points: Array<Record<string, unknown>>;
  editable: boolean;
  onChange?: (planId: number, areas: HeatLimitation[]) => void;
  height: number;
}) => {
  const { image, pending, world, bounds } = useStagePlanImage(plan);
  const editor = useHeatLimitationEditor({ plans, plan, editable: editable && image != null, onChange });
  const keys = useDrawKeys(editor.draft);
  const [removeRect, setRemoveRect] = useState<AreaRect | null>(null);

  const detection = useHeatLimitationProposal(plan, editor.replaceAreas);
  const { viewport, wheelHint, gestures } = useStageView({ editor, world, bounds, height, keys, onRect: setRemoveRect });
  useStageCanvas(gestures.canvasRef, {
    image,
    world,
    view: viewport.view,
    width: viewport.width,
    height: viewport.canvasHeight,
    plan,
    points,
    shownAreas: editor.shownAreas,
    proposed: detection.proposal?.areas,
  });
  const { removing, canRectangle } = keys;
  return { image, pending, world, editor, removing, canRectangle, removeRect, detection, viewport, wheelHint, gestures };
};
