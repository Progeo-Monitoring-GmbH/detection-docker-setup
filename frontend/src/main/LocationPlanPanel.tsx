import { useTranslation } from 'react-i18next';
import PanelCard from '../components/ui/kit/PanelCard';
import {
  FullscreenButton,
  FullscreenFrame,
  useFullscreen,
} from '../components/ui/kit/Fullscreen';
import PlotHelp from '../components/ui/PlotHelp';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import type { SensorHeatmapLageplanData } from '../components/device/sensorHeatmapTypes';
import { childTestId } from '../testIds';
import LocationPlanContent from './LocationPlanContent';
import type { LocationPlanPanelProps } from './locationPlanProps';
import {
  isHeatView,
  usePlanFrame,
  usePlanMarks,
  usePlanMaxHeight,
  usePlanSelection,
  useSensorRows,
  useShownPlan,
} from './useLocationPlan';
import './LocationPlanPanel.css';

/** The card's actions: the plan views to pick (more than one), fullscreen, help. */
const PlanActions = ({
  planViews,
  shownPlanId,
  onPick,
  asTiles,
  fullscreen,
  testId,
}: {
  planViews: SensorHeatmapLageplanData[];
  shownPlanId: number | undefined;
  onPick: (id: number) => void;
  /** "Sensoransicht": no plans to pick, no fullscreen. */
  asTiles: boolean;
  fullscreen: ReturnType<typeof useFullscreen>;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <>
      {!asTiles && planViews.length > 1 && (
        <SegmentedControl
          testId={childTestId(testId, 'plans')}
          options={planViews.map((plan, index) => ({
            value: String(plan.id),
            label:
              plan.name || t('status_plan_view', { index: index + 1 }),
          }))}
          value={String(shownPlanId)}
          onChange={(value) => onPick(Number(value))}
        />
      )}
      {!asTiles && (
        <FullscreenButton
          state={fullscreen}
          testId={childTestId(testId, 'fullscreen')}
        />
      )}
      <PlotHelp
        topic="status_plan"
        testId={childTestId(testId, 'help')}
      />
    </>
  );
};

/**
 * "Dachansicht": the shown view (Lageplan) of the location with its sensors -
 * per product (see projectType.ts) a heatmap, or lines, segments or points
 * on the plan - and the sensor table, which follows the shown frame.
 * "Sensoransicht" instead for smartex® is and while the location has no
 * Lageplan: a status tile per sensor (SensorStatusTiles).
 * Its hooks (useLocationPlan.ts) and LocationPlanContent read their props.
 */
const LocationPlanPanel = (props: LocationPlanPanelProps) => {
  const { heatmap, product, denied, threshold, testId = 'plan-panel' } = props;
  const { t } = useTranslation();
  const fullscreen = useFullscreen();
  const maxHeight = usePlanMaxHeight();
  const { visualization } = product;
  const withHeat = isHeatView(visualization);
  const { selectedPlanId, pickPlan } = usePlanSelection(props);
  const frame = usePlanFrame(heatmap, withHeat, props);
  const shown = useShownPlan(heatmap, selectedPlanId);
  const marks = usePlanMarks(props, shown, frame.frameIndex, t);
  const { shownPlan } = shown;
  // "Sensoransicht": smartex® is, and every product while the location has
  // no Lageplan - a status tile per sensor (each once, every view's).
  const asTiles =
    !denied && (visualization === 'tiles' || (heatmap != null && !shownPlan));
  const rows = useSensorRows({
    heatmap,
    threshold,
    frameIndex: frame.frameIndex,
    sensorPoints: shown.sensorPoints,
    viewPoints: shown.viewPoints,
    sensorLines: marks.sensorLines,
    asTiles,
  });

  return (
    // The plan on the whole screen - on a phone the only way to read it.
    <FullscreenFrame state={fullscreen}>
      <PanelCard
        testId={testId}
        title={
          asTiles
            ? t('status_sensoransicht_title')
            : t('status_dachansicht_title')
        }
        actions={
          <PlanActions
            planViews={shown.planViews}
            shownPlanId={shownPlan?.id}
            onPick={pickPlan}
            asTiles={asTiles}
            fullscreen={fullscreen}
            testId={testId}
          />
        }
      >
        <LocationPlanContent
          view={props}
          plan={{
            ...frame,
            ...marks,
            ...rows,
            shownPlan,
            sensorPoints: shown.sensorPoints,
            asTiles,
            maxHeight,
          }}
        />
      </PanelCard>
    </FullscreenFrame>
  );
};

export default LocationPlanPanel;
