import AnalyseClimateSection from './AnalyseClimateSection';
import {
  AnalysePanelActions,
  AnalysePanelDevices,
  AnalysePanelFrame,
} from './AnalysePanelParts';
import MeasureEventsLink from './MeasureEventsLink';
import type { DeviceKind, LocationDetail } from './locationTypes';
import type { TimeRange } from './timeRanges';
import useAnalysePanel from './useAnalysePanel';
import type { useAnalyseAccess, useAnalysePeriod } from './useAnalyseSettings';

type AnalysePanelProps = {
  location: LocationDetail | null;
  locationId: number;
  /** What this panel shows: the leak heatmap and samples, or the climate
   * charts (smartex io). */
  kind: DeviceKind;
  /** The location has both kinds (tabs): the leak panel asks for the leak
   * devices only, the climate one shows no climate heatmap and no exports. */
  mixed: boolean;
  /** The period this panel loads - the page's, a hidden tab's after the
   * shown one has it (DeviceKindTabs). */
  range: TimeRange;
  access: ReturnType<typeof useAnalyseAccess>;
  /** The page's period settings - one for both tabs. */
  period: ReturnType<typeof useAnalysePeriod>;
  /** The period's data is there (or failed) - the other tab loads then. */
  onReady: () => void;
  /** Shown (not a preloaded tab): only then its keys work. */
  visible?: boolean;
};

/**
 * One kind of the Analyse page: the heatmap plus the measurements of the
 * location's devices over the period, or the climate heatmap and charts of
 * smartex io sensors (AnalyseClimateSection) - with its frame slider and,
 * for leak, the exports, archive and Störungsprofile. The state lives in
 * the useAnalyse* hooks.
 */
const AnalysePanel = (props: AnalysePanelProps) => {
  const { location, locationId, mixed, range, period, onReady } = props;
  const panel = useAnalysePanel({ ...props, visible: props.visible ?? true });
  const { frames, isSmartexIo } = panel;

  return (
    <div className="d-flex flex-column gap-4">
      <MeasureEventsLink
        isStaff={panel.isStaff}
        projectId={location?.project_id}
      />
      {/* The exports and the archive are the leak data's - not in the Klima tab. */}
      {!(isSmartexIo && mixed) && <AnalysePanelActions panel={panel} />}

      <AnalysePanelFrame panel={panel} range={range} period={period} projectId={location?.project_id} />

      {isSmartexIo ? (
        <AnalyseClimateSection
          locationId={locationId}
          range={range}
          showBattery={panel.isStaff}
          time={frames.frameTime}
          onTimeChange={frames.setFrameTime}
          frameTime={frames.frameMs}
          onHeatmapFrames={frames.setClimateHeatmapFrames}
          onChartFrames={frames.setClimateChartFrames}
          withHeatmap={!mixed}
          onReady={onReady}
        />
      ) : (
        <AnalysePanelDevices
          panel={panel}
          location={location}
          locationId={locationId}
          range={range}
          period={period}
        />
      )}
      {panel.eventModal.modal}
    </div>
  );
};

export default AnalysePanel;
