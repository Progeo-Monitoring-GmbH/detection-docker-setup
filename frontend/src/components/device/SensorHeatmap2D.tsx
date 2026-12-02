import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from 'react-bootstrap';
import { canvasCursor } from './heatmapMarkers';
import {
  DEFAULT_HEATMAP_TEST_ID,
  HeatmapHeader,
  ownPartTestIds,
  PlotDisplayControls,
  PlotMarks,
  PlotPlaceholder,
  PlotPointerOverlays,
} from './SensorHeatmapParts';
import { useSensorHeatmap2D, type SensorHeatmap2DProps } from './useSensorHeatmap2D';
import ZoomControls from './ZoomControls';
import { childTestId } from '../../testIds';
import { TWO_FINGER_TOUCH_ACTION, WheelZoomHint } from '../ui/wheelZoom';
import './SensorHeatmap2D.css';

const ZOOM_STEP = 1.4;

/**
 * Sensor heatmap on the Lageplan as a canvas: the plan image in the
 * background, the Gaussian heat field (buildWeightedGrid) on top, sensor
 * markers, the reference point and a colour scale. Zoom with the mouse wheel
 * (around the cursor) or the buttons, drag to move, pinch on touch devices,
 * double-click to reset. Hovering a sensor shows its tooltip, anywhere else
 * on the plan the position in meters (with the dotted guides from the
 * reference point) and the heat there. The video export draws its frames
 * from the same scene (renderSceneFrame).
 *
 * The plan's heat limitations cut the heat field off outside their areas -
 * they are drawn in the Lageplan wizard (HeatLimitationStage.tsx).
 *
 * Geometry and heat field: heatmapChart.ts, drawing: heatmapScene.ts, the
 * scene: useHeatmapScene.ts (colour scale: heatmapScale.ts), the pointer:
 * useHeatmapPointer.ts, the parts around the canvas: SensorHeatmapParts.tsx,
 * all of it put together: useSensorHeatmap2D.ts.
 */
const SensorHeatmap2D = (rawProps: SensorHeatmap2DProps) => {
  const { t } = useTranslation();
  const heatmap = useSensorHeatmap2D(rawProps);
  const { props, data, viewport } = heatmap;
  const { hideChrome = false, testId = DEFAULT_HEATMAP_TEST_ID } = rawProps;
  const { frames, plan, scene, settings } = data;

  if (!scene) {
    return (
      <HeatmapChrome hideChrome={hideChrome} testId={testId}>
        <div
          className="text-muted py-5 text-center"
          data-testid={childTestId(testId, 'empty')}
        >
          {t('heatmap_no_data')}
        </div>
      </HeatmapChrome>
    );
  }

  return (
    <HeatmapChrome hideChrome={hideChrome} testId={testId}>
      <HeatmapHeader
        plans={plan.switchablePlans}
        toolbarStart={props.toolbarStart}
        planIndex={plan.planIndex}
        onPlanChange={plan.choosePlan}
        sigma={props.heatSpread === 'glow' || !props.heat ? undefined : settings.sigmaControl}
        videoExport={heatmap.videoExport}
        timestamps={frames.timestamps}
        frameIndex={frames.frameIndex}
        onFrameChange={frames.setFrameIndex}
        hideFrameSlider={props.hideFrameSlider || !props.heat}
        alarms={props.alarms}
        highlightedAlarm={props.highlightedSuspicion}
        onAlarmHover={props.onSuspicionHover}
        frameToolbar={props.frameToolbar}
        withVideo={props.heat}
        testId={testId}
      />

      {/* The outer box measures the width available; the plot is as wide as
          the canvas (narrower when compact, left-aligned - useHeatmapViewport). */}
      <div ref={viewport.wrapRef} className="heatmap2d-plot-area">
        {plan.imagePending ? (
          // The plan image loads: its place keeps the last plot's height.
          <PlotPlaceholder
            height={heatmap.heldHeight}
            testId={childTestId(testId, 'plot-loading')}
          />
        ) : (
          <HeatmapPlot heatmap={heatmap} scene={scene} testId={testId} />
        )}
      </div>
    </HeatmapChrome>
  );
};

type Heatmap = ReturnType<typeof useSensorHeatmap2D>;

/** The plot: the canvas with the marks, the display controls, the zoom
 * buttons and the pointer's overlays over it - dimmed while `busy`. */
const HeatmapPlot = ({
  heatmap,
  scene,
  testId,
}: {
  heatmap: Heatmap;
  scene: NonNullable<Heatmap['data']['scene']>;
  testId: string;
}) => {
  const { props, data, viewport, overlay } = heatmap;
  const { width, canvasHeight, view } = viewport;
  const { busy } = props;
  return (
    <div
      className="heatmap2d-plot-wrap"
      data-testid={childTestId(testId, 'plot')}
      aria-busy={busy || undefined}
      style={{
        height: canvasHeight,
        width: width > 0 ? width : undefined,
      }}
    >
      <PlotCanvas heatmap={heatmap} testId={testId} />

      <WheelZoomHint
        visible={heatmap.wheelHint}
        radius={0}
        testId={childTestId(testId, 'wheel-hint')}
      />
      <PlotMarks
        areaRect={heatmap.pointer.areaRect}
        suspicions={data.placedSuspicions}
        highlightedSuspicion={props.highlightedSuspicion}
        view={view}
        width={width}
        height={canvasHeight}
        areaRectTestId={ownPartTestIds(testId).areaRect}
      />
      <PlotControls heatmap={heatmap} testId={testId} />

      <PlotPointerOverlays
        scene={scene}
        hover={heatmap.pointer.hover}
        hoveredIndex={overlay.hovered}
        fieldScale={data.fieldScale}
        absoluteScale={data.absoluteScale}
        colorTable={data.colorTable}
        width={width}
        height={canvasHeight}
        busy={busy}
        testId={testId}
      />
    </div>
  );
};

/** The canvas itself, its cursor following the pointer's target and gesture. */
const PlotCanvas = ({ heatmap, testId }: { heatmap: Heatmap; testId: string }) => {
  const { t } = useTranslation();
  const { data, viewport, gestures, overlay } = heatmap;
  const { display } = data;
  return (
    <canvas
      ref={gestures.canvasRef}
      role="img"
      aria-label={t('heatmap_canvas_hint')}
      data-testid={childTestId(testId, 'canvas')}
      className={`heatmap2d-canvas heatmap2d-canvas--${canvasCursor({
        areaMode: display.areaMode,
        overSensor: overlay.hovered != null,
        grabbing: gestures.grabbing,
      })}`}
      style={{
        height: viewport.canvasHeight,
        // Selecting an area: one finger is the tool.
        touchAction: display.areaMode ? 'none' : TWO_FINGER_TOUCH_ACTION,
      }}
      {...gestures.handlers}
      onDoubleClick={() => viewport.setView(null)}
    />
  );
};

/** The floating controls over the plot: what it shows and the zoom buttons. */
const PlotControls = ({ heatmap, testId }: { heatmap: Heatmap; testId: string }) => {
  const { props, data, viewport } = heatmap;
  const { settings } = data;
  const { setView, zoomBy } = viewport;
  // The staff's heat controls - not for the readings' field.
  const heatControls = props.heat && !data.fieldMode;
  return (
    <>
      <PlotDisplayControls
        state={data.display}
        areaSelectable={Boolean(props.onAreaSelect)}
        hasLines={data.hasLines}
        hasNames={data.hasNames}
        heatOptions={heatControls && settings.staff}
        // Staff only - everyone else's heatmap applies the plan's.
        exponentControl={heatControls ? (settings.exponentControl ?? null) : null}
        normalizeForced={data.normalizeForced}
        profile={props.profile}
        onProfileChange={props.onProfileChange}
        profileLoading={props.profileLoading}
        testId={ownPartTestIds(testId).display}
      />
      <ZoomControls
        onZoomIn={() => zoomBy(ZOOM_STEP)}
        onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
        onReset={() => setView(null)}
        resetDisabled={!viewport.isZoomed}
        testId={childTestId(testId, 'zoom')}
      />
    </>
  );
};

/** The heatmap's Card - left out with `hideChrome` (inside another panel). */
const HeatmapChrome = ({
  hideChrome,
  testId,
  children,
}: {
  hideChrome: boolean;
  testId: string;
  children: ReactNode;
}) =>
  hideChrome ? (
    <>{children}</>
  ) : (
    <Card className="border-0 shadow-sm" data-testid={testId}>
      <Card.Body>{children}</Card.Body>
    </Card>
  );

export default SensorHeatmap2D;
