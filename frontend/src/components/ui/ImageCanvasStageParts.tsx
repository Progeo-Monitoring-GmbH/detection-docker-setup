/**
 * Parts of the plan canvas (ImageCanvasStage): the framed canvas with what
 * floats on it, the alignment and scale panels and the floating bars.
 */
import type { ComponentProps, CSSProperties, RefObject } from 'react';
import { childTestId } from '../../testIds';
import ZoomControls from '../device/ZoomControls';
import { ALIGN_PINS } from './alignmentFit';
import { AlignBar, ApplyBar, GroupBar, ScaleBar } from './ImageCanvasActionBars';
import { AlignmentPanel } from './ImageCanvasAlignmentPanel';
import { CANVAS_HEIGHT, CANVAS_WIDTH, MIN_ZOOM, ZOOM_STEP, type MarkerItem, type PlanView } from './imageCanvasGeometry';
import { alignHint, applyModeOf, type Badge, type canvasCaps, type CanvasModes } from './imageCanvasModes';
import { CanvasBadge, CanvasTooltip, RotateButtons } from './ImageCanvasOverlays';
import { ScalePanel } from './ImageCanvasScalePanel';
import type { Hover, useCanvasPointer } from './useCanvasPointer';
import type { useImageCanvasActions } from './useImageCanvasActions';
import type {
  useAreaSelection,
  useGroupAlign,
  usePlanScale,
  usePointAlignment,
  usePointCalibration,
} from './useImageCanvasEdits';
import { WheelZoomHint } from './wheelZoom';

type Actions = ReturnType<typeof useImageCanvasActions>;
type Calibration = ReturnType<typeof usePointCalibration>;
type Scale = ReturnType<typeof usePlanScale>;

const isHome = (view: PlanView) => view.zoom === 1 && view.offsetX === 0 && view.offsetY === 0;

/** The canvas in its frame (as wide as the compact canvas - its share of
 * the full width - left-aligned; glowing in the badge's colour) with the
 * zoom buttons, the wheel hint, the rotate buttons, the badge and the
 * tooltip of the hovered sensor. `overRef` tells whether the mouse is over it. */
export const CanvasFrame = ({
  canvasRef,
  canvasWidth,
  pixelRatio,
  overRef,
  pointer,
  cursor,
  badge,
  view,
  zoomAround,
  resetView,
  wheelHint,
  rotate,
  hover,
  hoveredItem,
  tooltipInfo,
  cssSize,
  testId,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  canvasWidth: number;
  pixelRatio: number;
  overRef: RefObject<boolean>;
  pointer: ReturnType<typeof useCanvasPointer>;
  cursor: string;
  badge: Badge | null;
  view: PlanView;
  zoomAround: (factor: number) => void;
  resetView: () => void;
  wheelHint: ComponentProps<typeof WheelZoomHint>['visible'];
  rotate: ComponentProps<typeof RotateButtons>;
  hover: Hover | null;
  hoveredItem: MarkerItem | null;
  tooltipInfo: ComponentProps<typeof CanvasTooltip>['info'];
  cssSize: { width: number; height: number };
  testId: string;
}) => (
  <div
    className={`image-canvas-wrap${badge ? ' image-canvas-wrap--keyed' : ''}`}
    style={{
      width: `${(canvasWidth / CANVAS_WIDTH) * 100}%`,
      ...(badge ? { '--image-canvas-key-color': badge.color } : {}),
    } as CSSProperties}
    onMouseEnter={() => {
      overRef.current = true;
    }}
    onMouseLeave={() => {
      overRef.current = false;
    }}
    data-key-color={badge?.color}
  >
    <canvas
      ref={canvasRef}
      width={Math.round(canvasWidth * pixelRatio)}
      height={Math.round(CANVAS_HEIGHT * pixelRatio)}
      onMouseDown={pointer.onMouseDown}
      onMouseUp={pointer.onMouseUp}
      onMouseMove={pointer.onMouseMove}
      onMouseLeave={pointer.onMouseLeave}
      onClick={pointer.onClick}
      className={`image-canvas-stage-canvas image-canvas-stage-canvas--${cursor}`}
      style={{ aspectRatio: `${canvasWidth} / ${CANVAS_HEIGHT}` }}
      data-testid={childTestId(testId, 'canvas')}
    />
    <ZoomControls
      onZoomIn={() => zoomAround(ZOOM_STEP)}
      onZoomOut={() => zoomAround(1 / ZOOM_STEP)}
      onReset={resetView}
      zoomOutDisabled={view.zoom <= MIN_ZOOM}
      resetDisabled={isHome(view)}
      testId={childTestId(testId, 'zoom')}
    />
    <WheelZoomHint visible={wheelHint} testId={childTestId(testId, 'wheel-hint')} />
    <RotateButtons {...rotate} />
    <CanvasBadge badge={badge} testId={testId} />
    <CanvasTooltip
      hover={hover}
      item={hoveredItem}
      info={tooltipInfo}
      cssWidth={cssSize.width}
      cssHeight={cssSize.height}
      testId={testId}
    />
  </div>
);

/** With the sliders: aligning the points and - when it can be stored - the
 * metric scale (`scaleDirty`: differs from the stored one). */
export const SliderPanels = ({
  withSliders,
  canSaveScale,
  point,
  caps,
  actions,
  calibration,
  scale,
  scaleDirty,
  lineMode,
  testId,
}: {
  withSliders: boolean;
  canSaveScale: boolean;
  point: ReturnType<typeof usePointAlignment>;
  caps: ReturnType<typeof canvasCaps>;
  actions: Actions;
  calibration: Calibration;
  scale: Scale;
  scaleDirty: boolean;
  lineMode: boolean;
  testId: string;
}) => {
  if (!withSliders) {
    return null;
  }
  const { aligning, pins } = calibration;
  return (
    <>
      <AlignmentPanel
        alignment={point.alignment}
        setters={point}
        onToggleFlip={() => point.setFlipY((current) => !current)}
        canAutoAlign={caps.canAutoAlign}
        autoAlign={actions.autoAlign}
        onAutoAlign={actions.runAutoAlign}
        onUndoAutoAlign={actions.undoAutoAlign}
        onCloseAutoAlign={actions.closeAutoAlign}
        canAlign={caps.canAlign}
        aligning={aligning}
        pins={pins.length}
        alignHintText={alignHint(pins.length, ALIGN_PINS, calibration.problem, calibration.errorPx, lineMode)}
        lineMode={lineMode}
        testId={testId}
      />
      {canSaveScale && (
        <ScalePanel
          tool={scale.tool}
          referencePoint={scale.referencePoint}
          onToggleReference={scale.toggleReferenceTool}
          calibrationCount={scale.calibrationPoints.length}
          calibrationPixels={scale.calibrationPixels}
          calibrationMeters={scale.calibrationMeters}
          onCalibrationMeters={scale.setCalibrationMeters}
          onToggleCalibrate={scale.toggleCalibrateTool}
          metersPerPixel={scale.metersPerPixel}
          onMetersPerPixel={scale.setMetersPerPixel}
          dirty={scaleDirty}
          testId={testId}
        />
      )}
    </>
  );
};

/** The floating bars: apply the selection, stop aligning, store the group
 * or the scale. */
export const StageBars = ({
  modes,
  selectedCount,
  area,
  groupAlign,
  calibration,
  scale,
  scaleDirty,
  actions,
  testId,
}: {
  modes: CanvasModes;
  selectedCount: number;
  area: ReturnType<typeof useAreaSelection>;
  groupAlign: ReturnType<typeof useGroupAlign>;
  calibration: Calibration;
  scale: Scale;
  scaleDirty: boolean;
  actions: Actions;
  testId: string;
}) => {
  const { lineMode } = modes;
  return (
    <>
      <ApplyBar
        mode={applyModeOf(modes)}
        selectedCount={selectedCount}
        lineMode={lineMode}
        busy={area.editBusy}
        onCancel={area.leaveEdit}
        onApply={actions.applyEdit}
        testId={testId}
      />

      <AlignBar
        aligning={calibration.aligning}
        pins={calibration.pins.length}
        lineMode={lineMode}
        onStop={calibration.stop}
        testId={testId}
      />

      <GroupBar
        group={modes.group}
        fits={groupAlign.transform != null}
        lineMode={lineMode}
        busy={area.editBusy}
        onCancel={groupAlign.leave}
        onApply={actions.storeGroup}
        testId={testId}
      />

      <ScaleBar
        dirty={scaleDirty}
        hasReference={scale.referencePoint != null}
        metersPerPixel={scale.validMetersPerPixel}
        onStore={actions.storeScale}
        testId={testId}
      />
    </>
  );
};
