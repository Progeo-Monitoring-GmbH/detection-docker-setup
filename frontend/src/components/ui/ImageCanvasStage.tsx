import { childTestId } from '../../testIds';
import CanvasKeyLegend from './CanvasKeyLegend';
import { canvasLegendGroups, repairLegendGroups } from './imageCanvasLegend';
import { editingOf } from './imageCanvasModes';
import { CanvasError, CanvasFooter, CutPanel, GroupPanel, NoLinesWarning, StageHeader } from './ImageCanvasPanels';
import { CanvasFrame, SliderPanels, StageBars } from './ImageCanvasStageParts';
import SensorRepairPanel from './SensorRepairPanel';
import { useImageCanvasStage, type ImageCanvasStageProps } from './useImageCanvasStage';
import './ImageCanvasStage.css';

// Used by the heatmaps and zone overlays to place points as the canvas does.
export { alignmentBaseScale, normalizedToImage } from './imageCanvasGeometry';
export type { PlacedSensor } from './imageCanvasModes';
export type { PlanScaleValues } from './useImageCanvasActions';

/**
 * The Lageplan canvas: the plan with its measure points (or sensors placed by
 * hand), pan and zoom (F fits the selection, the plan or an area; the frame
 * glows in the colour of the key in use), and - with the sliders - aligning the points (sliders,
 * A, auto), the scale (R, M), image edits (C, X, rotate) and editing the
 * measure points (D, O, I, L).
 *
 * The parts: imageCanvasGeometry (coordinates, hit tests), imageCanvasModes
 * (what is possible, badge, cursor, texts), imageCanvasLegend,
 * drawImageCanvas, imageCanvasApi (server calls), useImageCanvasStage (all
 * of it put together), the hooks useImageCanvasView
 * (image, pan / zoom, keys, drawing), useImageCanvasEdits (alignment, pins,
 * scale, selection), useCanvasPointer (the mouse), useImageCanvasActions
 * (what is stored) and the ImageCanvas* panels, overlays and bars.
 */
const ImageCanvasStage = (props: ImageCanvasStageProps) => {
  const { title = 'Image preview', fileName, lineSensors = false, placement, testId = 'image-canvas' } = props;
  const stage = useImageCanvasStage(props);
  const { stageView, edits, points, modes, caps, repair, repairing, actions } = stage;
  const { area, calibration, scale, groupAlign } = edits;
  const { items, lineMode, lineCount, cutItems } = points;
  const placing = placement != null;

  return (
    <div className="d-flex flex-column gap-3" data-testid={testId}>
      <StageHeader title={title} fileName={fileName} testId={testId} />

      <CanvasKeyLegend
        testId={childTestId(testId, 'legend')}
        groups={repairing ? repairLegendGroups(repair.tool, modes.heldKey) : canvasLegendGroups(modes, placement)}
      />

      <div className="d-flex flex-column gap-2">
        <CanvasFrame
          canvasRef={stageView.canvasRef}
          canvasWidth={stageView.canvasWidth}
          pixelRatio={stageView.pixelRatio}
          overRef={stage.overRef}
          pointer={stage.pointer}
          cursor={stage.look.cursor}
          badge={stage.look.badge}
          view={stageView.view}
          zoomAround={stageView.zoomAround}
          resetView={stageView.resetView}
          wheelHint={stageView.wheelHint}
          rotate={{
            shown: caps.canEditImage && !editingOf(modes) && !repairing,
            disabled: area.editBusy || calibration.aligning,
            onRotate: actions.rotateImage,
            testId,
          }}
          hover={stage.hover}
          hoveredItem={stage.hoveredItem}
          tooltipInfo={{
            deviceLabels: props.deviceLabels,
            devicePairStarts: props.devicePairStarts,
            image: stage.image,
            metersPerPixel: scale.validMetersPerPixel,
            alignment: edits.point.alignment,
            lineMode,
          }}
          cssSize={{ width: stageView.cssWidth, height: stageView.cssHeight }}
          testId={testId}
        />

        <CanvasFooter
          zoom={stageView.view.zoom}
          items={items}
          lineMode={lineMode}
          lineCount={lineCount}
          placing={placing}
          testId={testId}
        />

        <NoLinesWarning
          placing={placing}
          lineSensors={lineSensors}
          itemCount={items.length}
          lineCount={lineCount}
          testId={testId}
        />
      </div>

      <SensorRepairPanel repair={{ ...repair, start: stage.startRepair }} canRepair={stage.canRepair} testId={testId} />

      <GroupPanel group={modes.group} problem={groupAlign.problem} lineMode={lineMode} testId={testId} />

      <CutPanel
        count={cutItems.length}
        canInsert={caps.canInsert}
        lineMode={lineMode}
        busy={area.editBusy}
        onDiscard={props.onDiscardCut}
        testId={testId}
      />

      <CanvasError message={area.editError} alert testId={childTestId(testId, 'edit-error')} />
      <CanvasError message={stage.imageError} testId={childTestId(testId, 'image-error')} />

      <SliderPanels
        withSliders={props.withSliders ?? false}
        canSaveScale={props.onSaveScale != null}
        point={edits.point}
        caps={caps}
        actions={actions}
        calibration={calibration}
        scale={scale}
        scaleDirty={stage.scaleDirty}
        lineMode={lineMode}
        testId={testId}
      />

      <StageBars
        modes={modes}
        selectedCount={points.selectedIds.length}
        area={area}
        groupAlign={groupAlign}
        calibration={calibration}
        scale={scale}
        scaleDirty={stage.scaleDirty}
        actions={actions}
        testId={testId}
      />
    </div>
  );
};

export default ImageCanvasStage;
