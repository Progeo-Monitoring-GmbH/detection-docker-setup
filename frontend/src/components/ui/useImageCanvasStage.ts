/**
 * Everything the plan canvas (ImageCanvasStage) shows and does, put
 * together from its hooks: the view (useStageView), the edits
 * (useStageEdits), the points, "Repair order", the held keys, what is
 * stored (useImageCanvasActions), the drawing and the mouse.
 */
import { useRef, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import { ALIGN_PINS } from './alignmentFit';
import { stageGeometry, type AlignmentValues, type ImagePoint, type PlanImage } from './imageCanvasGeometry';
import { canvasCaps, groupSummary, insertingOf, type CanvasModes, type SensorPlacement } from './imageCanvasModes';
import { useCanvasPointer, type Hover } from './useCanvasPointer';
import { useImageCanvasActions, type PlanScaleValues, type SourceMeta } from './useImageCanvasActions';
import {
  useAreaSelection,
  useCanvasPoints,
  useGroupAlign,
  usePlanScale,
  usePointAlignment,
  usePointCalibration,
} from './useImageCanvasEdits';
import {
  canRepairOrder,
  stageLook,
  useBandEndDrag,
  useDrawnItems,
  useFitView,
  useStageView,
} from './useImageCanvasStageParts';
import { useHeldKey, usePlanImage, useStageDrawing } from './useImageCanvasView';
import { useSensorOrderRepair } from './useSensorOrderRepair';

export type ImageCanvasStageProps = {
  imageUrl?: string;
  locationId?: number;
  /** The Lageplan shown - the flip toggle stores onto it (else the active one). */
  lageplanId?: number;
  sourceMeta?: SourceMeta;
  title?: string;
  fileName?: string;
  measurePoints?: Array<Record<string, unknown>>;
  /** smartex dm: the sensors are band lines from nx/ny to nx_end/ny_end. */
  lineSensors?: boolean;
  /** Names of the devices points are connected to (tooltip), by id. */
  deviceLabels?: Record<number, string>;
  /** sensor_order of each device's pair 1 (ProgeoDevice.first_sensor_order), by id. */
  devicePairStarts?: Record<number, number>;
  withSliders?: boolean;
  /** Stores the alignment - called by itself shortly after it changed. */
  onSaveSliders?: (values: AlignmentValues) => void;
  /** Stores the metric scale (reference point in image pixels, m/px). */
  onSaveScale?: (values: PlanScaleValues) => void;
  placement?: SensorPlacement;
  /** Enables clearing (C) and cropping (X) the plan image, done on the server
   * (measure_points/edit_lageplan) - called with its answer, which carries
   * the stored plan ("lageplan": new url, a crop's moved alignment). */
  onImageEdited?: (response: Record<string, unknown>) => void;
  /** Enables removing measure points (hold D, drag over them, "Remove"),
   * done on the server (measure_points/remove) - called with its answer,
   * which lists the removed ids ("point_ids"). */
  onPointsRemoved?: (response: Record<string, unknown>) => void;
  /** Measure points cut out (O + drag) - kept by the caller, on any plan, until
   * inserted (I + click) or discarded. */
  cutPoints?: Array<Record<string, unknown>>;
  /** Enables cutting out (O + drag, "Cut"): the selected points' records - the
   * caller keeps them and leaves them out of measurePoints. Nothing is stored. */
  onCut?: (points: Array<Record<string, unknown>>) => void;
  onDiscardCut?: () => void;
  /** Enables inserting the cut points (I + click) and aligning a group of
   * points (L + drag), stored on the server (measure_points/place) - called
   * with its answer, which carries the moved points ("points"). */
  onPointsPlaced?: (response: Record<string, unknown>, action: 'insert' | 'align') => void;
  /** Enables "Repair order" (numbering points again by hand), stored on the
   * server (measure_points/reorder) - called with its answer, which carries
   * the points whose dot changed ("points"). */
  onPointsReordered?: (response: Record<string, unknown>) => void;
  /** data-testid of the stage; its parts are "<testId>-canvas", "-zoom", "-apply", "-scale-store", ... */
  testId?: string;
};

/** The alignment (sliders, A), the scale (R, M), the area selection (C / X /
 * D / O / L), the point calibration (A) and the group alignment (L). */
const useStageEdits = (sourceMeta: SourceMeta | undefined, image: PlanImage | null) => {
  const point = usePointAlignment(sourceMeta);
  const scale = usePlanScale(sourceMeta);
  const area = useAreaSelection();
  const calibration = usePointCalibration(image, point.alignment, point.show);
  const groupAlign = useGroupAlign();
  return { point, scale, area, calibration, groupAlign };
};

/** The mouse over the plan: the sensor under it (index into items) and its
 * position over the canvas in CSS pixels, for its tooltip; inserting (I
 * held) the normalized point under it - the cut points' middle goes there. */
const useHoverState = () => {
  const [hover, setHover] = useState<Hover | null>(null);
  const [insertAt, setInsertAt] = useState<ImagePoint | null>(null);
  return { hover, setHover, insertAt, setInsertAt };
};

/** "Repair order": numbering points again by hand (offered as canRepairOrder
 * says) - while on (`repairing`), the keys and the mouse are its own. */
const useStageRepair = (
  input: Parameters<typeof useSensorOrderRepair>[0] & Omit<Parameters<typeof canRepairOrder>[0], 'itemCount'>,
) => {
  const { withSliders, hasImage, placing, canStore, ...repairInput } = input;
  const canRepair = canRepairOrder({
    withSliders,
    hasImage,
    placing,
    locationId: input.locationId,
    canStore,
    itemCount: input.items.length,
  });
  const repair = useSensorOrderRepair(repairInput);
  return { canRepair, repair, repairing: canRepair && repair.active };
};

/** The held keys (useHeldKey) - counting while the mouse is over the canvas
 * (`overRef`) - with F fitting the view (useFitView): Escape leaves an edit
 * or a group, C / X switch an image edit (not during the point calibration). */
const useStageKeys = ({
  fitInput,
  edits,
  canEditImage,
  repairing,
}: {
  fitInput: Parameters<typeof useFitView>[0];
  edits: ReturnType<typeof useStageEdits>;
  canEditImage: boolean;
  repairing: boolean;
}) => {
  const { area, groupAlign, calibration } = edits;
  const fit = useFitView(fitInput);
  // The keys count while the mouse is over the canvas (and what floats on it).
  const overRef = useRef(false);
  const heldKey = useHeldKey({
    onEscape: () => {
      area.leaveEdit();
      groupAlign.leave();
    },
    // Clearing / cropping the image, not during the point calibration.
    onEditKey: (edit) => {
      if (canEditImage && !calibration.aligning) {
        area.toggleEdit(edit);
      }
    },
    onRelease: fit.onRelease,
    isOver: () => overRef.current,
    disabled: repairing,
  });
  return { fit, overRef, heldKey };
};

/** The state of the stage: the plan image, the edits, the view, the points,
 * what is possible (caps), "Repair order" and the held keys. */
const useStageModel = (props: ImageCanvasStageProps) => {
  const { withSliders = false, locationId, placement, onPointsReordered } = props;
  const auth = useAuth();
  const { image, setImage, imageError } = usePlanImage(auth, props.imageUrl);
  const edits = useStageEdits(props.sourceMeta, image);
  const { alignment } = edits.point;
  const { group } = edits.groupAlign;
  const hovering = useHoverState();
  const stageView = useStageView(image);
  const points = useCanvasPoints({
    measurePoints: props.measurePoints ?? NO_POINTS,
    cutPoints: props.cutPoints ?? NO_POINTS,
    lineSensors: props.lineSensors ?? false,
    group,
    groupTransform: edits.groupAlign.transform,
    alignment,
    image,
    editMode: edits.area.editMode,
    selection: edits.area.selection,
    insertAt: hovering.insertAt,
  });
  const caps = canvasCaps({
    withSliders,
    placing: placement != null,
    hasImage: image != null,
    itemCount: points.items.length,
    cutCount: points.cutItems.length,
    alignPins: ALIGN_PINS,
    locationId,
    lageplanId: props.lageplanId,
    onSaveScale: props.onSaveScale,
    onImageEdited: props.onImageEdited,
    onPointsRemoved: props.onPointsRemoved,
    onCut: props.onCut,
    onPointsPlaced: props.onPointsPlaced,
    lineMode: points.lineMode,
  });
  const { logical, view, px } = stageView;
  const geometry = stageGeometry(logical, image, view, alignment);
  const repair = useStageRepair({
    auth,
    locationId,
    items: points.items,
    shownItems: points.shownItems,
    alignment,
    image,
    transform: geometry.transform,
    px,
    onStored: onPointsReordered,
    withSliders,
    hasImage: image != null,
    placing: Boolean(placement),
    canStore: onPointsReordered != null,
  });
  const keys = useStageKeys({
    fitInput: {
      geometry,
      image,
      logical,
      px,
      glideTo: stageView.glideTo,
      selectedItems: points.selectedItems,
      area: edits.area,
      group,
      shownItems: points.shownItems,
    },
    edits,
    canEditImage: caps.canEditImage,
    repairing: repair.repairing,
  });
  const modes: CanvasModes = {
    caps,
    heldKey: keys.heldKey,
    tool: edits.scale.tool,
    editMode: edits.area.editMode,
    hasSelection: points.rect != null,
    selecting: edits.area.selecting,
    selectedCount: points.selectedIds.length,
    cutCount: points.cutItems.length,
    group: groupSummary(group),
    aligning: edits.calibration.aligning,
    lineMode: points.lineMode,
    calibrationCount: edits.scale.calibrationPoints.length,
  };
  return { auth, image, setImage, imageError, edits, hovering, stageView, points, caps, geometry, ...repair, ...keys, modes };
};

/** Measure points or cut points not given. */
const NO_POINTS: Array<Record<string, unknown>> = [];

export const useImageCanvasStage = (props: ImageCanvasStageProps) => {
  const { withSliders = false, placement, onSaveScale } = props;
  const model = useStageModel(props);
  const { image, edits, hovering, stageView, points, modes, repair, repairing, fit } = model;
  const { point, scale, area, calibration, groupAlign } = edits;
  const { alignment } = point;
  const { group } = groupAlign;
  const { canvasRef, view, px } = stageView;
  const { items, shownItems, selectedItems, selectedIds, rect } = points;
  const { hover, setHover, setInsertAt } = hovering;

  const actions = useImageCanvasActions({
    auth: model.auth,
    locationId: props.locationId,
    lageplanId: props.lageplanId,
    sourceMeta: props.sourceMeta,
    withSliders,
    alignment,
    showAlignment: point.show,
    area,
    scale,
    groupAlign,
    selected: { items: selectedItems, ids: selectedIds, pointSelect: points.pointSelect, rect },
    shownItems,
    cutItems: points.cutItems,
    dropImage: () => model.setImage(null),
    resetView: stageView.resetView,
    clearHover: () => setHover(null),
    clearInsert: () => setInsertAt(null),
    onSaveSliders: props.onSaveSliders,
    onSaveScale,
    onImageEdited: props.onImageEdited,
    onPointsRemoved: props.onPointsRemoved,
    onCut: props.onCut,
    onPointsPlaced: props.onPointsPlaced,
  });
  // E + drag: the dm band end being moved (shown there until it is stored).
  const bandEnd = useBandEndDrag(items, actions.moveBandEnd);
  const { drawnItems, repairOverlay } = useDrawnItems(shownItems, bandEnd.drag, repairing, repair);

  useStageDrawing(canvasRef, {
    image,
    logical: stageView.logical,
    pixelRatio: stageView.pixelRatio,
    px,
    view,
    alignment,
    editMode: area.editMode,
    selection: area.selection,
    selectedItems,
    placement,
    items: drawnItems,
    repair: repairOverlay,
    hoveredIndex: hover?.index ?? null,
    lineMode: points.lineMode,
    group,
    groupDrag: groupAlign.groupDrag,
    insertGhost: insertingOf(modes) ? points.insertPlan : null,
    pins: calibration.pins,
    alignDrag: calibration.alignDrag,
    calibrationPoints: scale.calibrationPoints,
    referencePoint: scale.referencePoint,
    fitBox: fit.fitBox,
  });

  const pointer = useCanvasPointer({
    canvasRef,
    modes,
    placement,
    image,
    ...model.geometry,
    alignment,
    view,
    px,
    screenScale: stageView.screenScale,
    panTo: stageView.panTo,
    endPan: stageView.endPan,
    fit: { setBox: fit.setFitBox, onDone: fit.fitBoxDone },
    items,
    shownItems,
    area,
    calibration,
    groupAlign,
    scale,
    setHover,
    setInsertAt,
    insertCut: actions.insertCut,
    repair: repairing ? repair : undefined,
    bandEnd,
  });

  const hoveredItem = hover ? (items[hover.index] ?? null) : null;
  return {
    ...model,
    actions,
    pointer,
    hover,
    hoveredItem,
    // The reference point or the ratio differ from the plan's stored ones -
    // "Store scale" floats until they are stored.
    scaleDirty: withSliders && onSaveScale != null && scale.differsFrom(props.sourceMeta),
    look: stageLook(modes, repairing ? repair : null, {
      placing: placement?.activeDeviceId != null,
      dragging: pointer.dragging,
      hovered: hoveredItem,
      groupIds: group?.ids ?? null,
    }),
    startRepair: () => {
      area.leaveEdit();
      groupAlign.leave();
      repair.start();
    },
  };
};
