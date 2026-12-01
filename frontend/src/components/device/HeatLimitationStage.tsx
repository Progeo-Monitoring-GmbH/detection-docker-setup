import { useState, type ComponentProps } from 'react';
import { Button, Spinner } from 'react-bootstrap';
import { Magic } from 'react-bootstrap-icons';
import { childTestId } from '../../testIds';
import CanvasKeyLegend from '../ui/CanvasKeyLegend';
import FloatingActionBar from '../ui/kit/FloatingActionBar';
import { TWO_FINGER_TOUCH_ACTION, useWheelHint, WheelZoomHint } from '../ui/wheelZoom';
import type { WorldSize } from './heatmapCanvas';
import { HeatLimitationBar, HeatLimitationLayer, useHeatLimitationEditor } from './HeatLimitationEditor';
import { useStageCanvas } from './heatLimitationStageDraw';
import { stageLegendGroups } from './heatLimitationStageLegend';
import { kindOf } from './heatLimitations';
import type { HeatLimitation, SensorHeatmapLageplanData } from './sensorHeatmapTypes';
import { type AreaRect, useHeatmapViewport } from './useHeatmapViewport';
import {
  type Proposal,
  useDrawKeys,
  useHeatLimitationProposal,
  useStageGestures,
  useStagePlanImage,
} from './useHeatLimitationStage';
import ZoomControls from './ZoomControls';
import './SensorHeatmap2D.css';

const ZOOM_STEP = 1.4;

/**
 * The heat limitations of one Lageplan, edited on the plan image (Lageplan
 * wizard, staff and superusers): the bar to create, copy, edit and delete
 * areas, cut-outs and hard borders (HeatLimitationBar) over the plan with
 * its sensors, the limitations and the draft (HeatLimitationLayer). Outside
 * the areas and inside the cut-outs the plan is dimmed, as the heatmap cuts
 * its heat field off there. Ctrl + wheel zooms, drag moves, while drawing
 * every click adds a point and Shift + drag draws an area / cut-out as a
 * rectangle.
 */
const HeatLimitationStage = ({
  plan,
  plans,
  points,
  editable,
  onChange,
  height = 560,
  testId = 'heat-limit-stage',
}: {
  plan: SensorHeatmapLageplanData & { id: number };
  /** Every plan of the location (the editor keeps saved lists per plan list). */
  plans: SensorHeatmapLageplanData[];
  /** The plan's measure points (nx/ny, dm: also nx_end/ny_end) - for orientation. */
  points: Array<Record<string, unknown>>;
  /** Whether the user may edit (staff or superuser). */
  editable: boolean;
  /** A plan's new list after every save. */
  onChange?: (planId: number, areas: HeatLimitation[]) => void;
  height?: number;
  testId?: string;
}) => {
  const { image, pending, world, bounds } = useStagePlanImage(plan);
  const editor = useHeatLimitationEditor({ plans, plan, editable: editable && image != null, onChange });
  const { dHeld, removing, canRectangle } = useDrawKeys(editor.draft);
  const [removeRect, setRemoveRect] = useState<AreaRect | null>(null);

  const detection = useHeatLimitationProposal(plan, editor.replaceAreas);
  const viewport = useHeatmapViewport({
    bounds,
    height,
    fitPlan: true,
    // As wide as the plan needs, left-aligned (like the heatmap and step 5) - no colour scale here.
    compact: true,
    reservedRight: 0,
  });
  const { view, width, canvasHeight, setView, zoomBy } = viewport;

  const [wheelHint, showWheelHint] = useWheelHint();
  const gestures = useStageGestures({
    editor,
    view,
    world,
    setView,
    zoomBy,
    dHeld,
    canRectangle,
    onRect: setRemoveRect,
    onPlainWheel: showWheelHint,
  });
  useStageCanvas(gestures.canvasRef, {
    image,
    world,
    view,
    width,
    height: canvasHeight,
    plan,
    points,
    shownAreas: editor.shownAreas,
    proposed: detection.proposal?.areas,
  });

  const proposing = detection.proposal != null;
  if (pending || !image || !world) {
    return <StageFallback pending={pending} height={height} testId={testId} />;
  }

  return (
    <div className="d-flex flex-column" data-testid={testId}>
      <StageToolbar editor={editor} detection={detection} testId={testId} />
      <div className="mb-2">
        <CanvasKeyLegend
          testId={childTestId(testId, 'legend')}
          groups={stageLegendGroups({ editor, proposing, removing, canRectangle })}
        />
      </div>
      <div ref={viewport.wrapRef} className="heatmap2d-plot-area">
        <StagePlot
          viewport={viewport}
          gestures={gestures}
          editor={editor}
          world={world}
          proposing={proposing}
          removing={removing}
          removeRect={removeRect}
          wheelHint={wheelHint}
          testId={testId}
        />
      </div>
    </div>
  );
};

/** While the plan image loads - or why there is none. */
const StageFallback = ({ pending, height, testId }: { pending: boolean; height: number; testId: string }) =>
  pending ? (
    <div
      className="d-flex justify-content-center align-items-center text-muted"
      style={{ minHeight: height }}
      data-testid={childTestId(testId, 'loading')}
    >
      <Spinner animation="border" size="sm" className="me-2" />
      Loading plan…
    </div>
  ) : (
    <div className="text-muted small py-3" data-testid={childTestId(testId, 'no-image')}>
      The plan image could not be loaded - heat limitations are drawn on it.
    </div>
  );

/** The canvas' cursor (heatmap2d-canvas--<cursor>). */
const cursorOf = (drawing: boolean, grabbing: boolean) => {
  if (drawing) {
    return 'crosshair';
  }
  return grabbing ? 'grabbing' : 'grab';
};

/** The plan: the canvas, the editor's layer over it (not while areas are
 * proposed), the dragged rectangle, the wheel hint and the zoom buttons. */
const StagePlot = ({
  viewport,
  gestures,
  editor,
  world,
  proposing,
  removing,
  removeRect,
  wheelHint,
  testId,
}: {
  viewport: ReturnType<typeof useHeatmapViewport>;
  gestures: ReturnType<typeof useStageGestures>;
  editor: ReturnType<typeof useHeatLimitationEditor>;
  world: WorldSize;
  proposing: boolean;
  removing: boolean;
  removeRect: AreaRect | null;
  wheelHint: ComponentProps<typeof WheelZoomHint>['visible'];
  testId: string;
}) => {
  const { width, canvasHeight, view, isZoomed, setView, zoomBy } = viewport;
  const drawing = editor.draft != null;
  return (
    <div
      className="heatmap2d-plot-wrap"
      data-testid={childTestId(testId, 'plot')}
      style={{ height: canvasHeight, width: width > 0 ? width : undefined }}
    >
      <canvas
        ref={gestures.canvasRef}
        role="img"
        aria-label="Lageplan with its heat limitations"
        data-testid={childTestId(testId, 'canvas')}
        className={`heatmap2d-canvas heatmap2d-canvas--${cursorOf(drawing, gestures.grabbing)}`}
        data-removing={removing || undefined}
        style={{ height: canvasHeight, touchAction: drawing ? 'none' : TWO_FINGER_TOUCH_ACTION }}
        {...gestures.handlers}
        // While drawing, double clicks are two points - not a reset.
        onDoubleClick={() => !drawing && setView(null)}
      />
      {view && !proposing && (
        <HeatLimitationLayer
          editor={editor}
          view={view}
          world={world}
          width={width}
          height={canvasHeight}
          testId={childTestId(testId, 'heat-limit')}
        />
      )}
      <DragOverlay rect={removeRect} removing={removing} testId={testId} />
      <WheelZoomHint visible={wheelHint} radius={0} testId={childTestId(testId, 'wheel-hint')} />
      <ZoomControls
        onZoomIn={() => zoomBy(ZOOM_STEP)}
        onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
        onReset={() => setView(null)}
        resetDisabled={!isZoomed}
        testId={childTestId(testId, 'zoom')}
      />
    </div>
  );
};

/** Over the plan: the dragged rectangle (removing points or drawing a
 * rectangle) and, while D is held, what a drag does. */
const DragOverlay = ({ rect, removing, testId }: { rect: AreaRect | null; removing: boolean; testId: string }) => (
  <>
    {rect && (
      <div
        className={`heatmap2d-area-rect ${removing ? 'heat-limit-remove-rect' : 'heat-limit-draw-rect'}`}
        data-testid={childTestId(testId, 'remove-rect')}
        style={{
          left: Math.min(rect[0], rect[2]),
          top: Math.min(rect[1], rect[3]),
          width: Math.abs(rect[2] - rect[0]),
          height: Math.abs(rect[3] - rect[1]),
        }}
      />
    )}
    {removing && (
      <div className="heat-limit-remove-badge" aria-live="polite" data-testid={childTestId(testId, 'remove-badge')}>
        Remove: drag over the points to remove
      </div>
    )}
  </>
);

/** Over the legend: the proposed areas (ProposalBar), else Auto-detect and
 * the editor's bar - and why a detection failed. */
const StageToolbar = ({
  editor,
  detection,
  testId,
}: {
  editor: ReturnType<typeof useHeatLimitationEditor>;
  detection: ReturnType<typeof useHeatLimitationProposal>;
  testId: string;
}) => {
  const { proposal, detecting, detectError } = detection;
  return (
    <>
      {proposal ? (
        <ProposalBar
          proposal={proposal}
          existing={editor.areas.filter((area) => kindOf(area) === 'area').length}
          busy={editor.busy}
          onApply={() => void detection.apply()}
          onDiscard={detection.discard}
          testId={childTestId(testId, 'proposal')}
        />
      ) : (
        <div className="mb-2 d-flex flex-wrap align-items-center gap-2">
          {editor.canEdit && editor.draft == null && (
            <Button
              size="sm"
              className="image-canvas-pill image-canvas-auto"
              onClick={detection.detect}
              disabled={detecting || editor.busy}
              title="Find the outlines of the buildings with sensors on the plan"
              data-testid={childTestId(testId, 'auto-detect')}
            >
              {detecting ? <Spinner size="sm" animation="border" className="me-1" /> : <Magic className="me-1" />}
              Auto-detect
            </Button>
          )}
          <HeatLimitationBar editor={editor} testId={childTestId(testId, 'heat-limit')} />
        </div>
      )}
      {detectError && (
        <div className="text-danger small mb-2" data-testid={childTestId(testId, 'detect-error')}>
          {detectError}
        </div>
      )}
    </>
  );
};

/** The proposed areas: what was found, Apply (replacing the stored areas) or Discard. */
const ProposalBar = ({
  proposal,
  existing,
  busy,
  onApply,
  onDiscard,
  testId,
}: {
  proposal: Proposal;
  existing: number;
  busy: boolean;
  onApply: () => void;
  onDiscard: () => void;
  testId?: string;
}) => {
  const outlines = proposal.areas.filter((area) => area.source === 'outline').length;
  const clusters = proposal.areas.length - outlines;
  return (
    <div
      className="image-canvas-action image-canvas-action--align d-flex flex-wrap align-items-center gap-2 mb-2"
      data-testid={testId}
    >
      <div className="image-canvas-action-text">
        {proposal.areas.length === 0 ? (
          <div className="image-canvas-action-title">No areas found</div>
        ) : (
          <>
            <div className="image-canvas-action-title">
              {proposal.areas.length} area(s) found - dashed on the plan
            </div>
            {outlines} building outline(s) with sensors
            {clusters > 0 && `, ${clusters} around ${proposal.clustered} sensor(s) outside every outline`}. Every
            area holds at least one sensor.
            {existing > 0 && ` Apply replaces the ${existing} stored area(s) - cut-outs and hard borders stay.`}
          </>
        )}
      </div>
      {/* Apply / Discard float at the bottom of the window. */}
      <FloatingActionBar
        message={
          proposal.areas.length
            ? `${proposal.areas.length} detected area(s) - not stored yet`
            : 'No areas found'
        }
        detail={existing > 0 && proposal.areas.length ? `Apply replaces the ${existing} stored area(s) - cut-outs and hard borders stay.` : undefined}
        tone={existing > 0 ? 'warning' : 'primary'}
        actions={[
          { label: 'Discard', variant: 'secondary', disabled: busy, onClick: onDiscard, testId: childTestId(testId, 'discard') },
          ...(proposal.areas.length > 0
            ? [{ label: 'Apply', busy, onClick: onApply, testId: childTestId(testId, 'apply') }]
            : []),
        ]}
        testId={childTestId(testId, 'floating')}
      />
    </div>
  );
};

export default HeatLimitationStage;
