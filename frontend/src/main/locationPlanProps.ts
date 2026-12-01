import type { ReactNode } from 'react';
import type { AlarmSpan } from '../components/device/FrameSlider';
import type { SuspicionPlanMarker } from '../components/device/SuspicionMarkers';
import type { HeatProfile, SensorHeatmapResponse } from '../components/device/sensorHeatmapTypes';
import type { ProductStatusProfile } from './projectType';

/** The props of LocationPlanPanel - its hooks and views each read their part. */
export type LocationPlanPanelProps = {
  /** The plan to show first (?plan=, planParam.ts) - the first one otherwise. */
  preferredPlanId?: number | null;
  /** A plan asked for on the page (a suspected leak's "Jump to Event"):
   * shown instead of preferredPlanId until another one is picked. */
  focusPlanId?: number | null;
  /** Raised to show focusPlanId again although a plan was picked since. */
  focusPlanRevision?: number;
  /** The frames of the selected range (with the location's plans and points). */
  heatmap: SensorHeatmapResponse | null;
  /** How the product is shown (projectType.ts): the plan view, the sensor
   * table, the heat's spread. */
  product: ProductStatusProfile;
  /** The object's default alarm threshold. */
  threshold: number | null;
  /** No permission to see the location's measurements. */
  denied: boolean;
  alarmSpans: AlarmSpan[];
  /** Staff: the same frames as another value per sensor (`profile`) - only
   * the heat shows it; null: the heat shows `heatmap`. */
  profileHeatmap?: SensorHeatmapResponse | null;
  profile?: HeatProfile;
  onProfileChange?: (profile: HeatProfile) => void;
  profileLoading?: boolean;
  /** A time of interest (ms, e.g. a notification's event): shown until a
   * frame is picked, while the frames reach back to it - else the newest. */
  focusTime?: number | null;
  /** Raised to show `focusTime` again although a frame was picked since
   * (a Verdachtsstelle's "first detection" asked for twice). */
  focusRevision?: number;
  /** Controls beside the frame slider's play button (the step width). */
  frameToolbar?: ReactNode;
  /** The sensor (pos) selected on the plan - marked there; a click on a
   * sensor reports it (every plan view, not the Sensoransicht). */
  selectedSensor?: number | null;
  onSensorSelect?: (pos: number) => void;
  /** A sensor (pos) pointed out on the plan - e.g. the one hovered in a
   * Verdachtsstelle's sensor list. */
  highlightedSensor?: number | null;
  /** The computed suspicion points - on the view (Lageplan) they lie on, in
   * every plan view. */
  suspicions?: SuspicionPlanMarker[];
  /** The time (ms) of the frame shown, whenever it changes (null: none) -
   * the page keeps it for an escalation (statusViewState.ts). */
  onFrameTimeChange?: (ms: number | null) => void;
  /** module_heatmap_advanced: the heat and the frame slider. Without it the
   * plan shows its sensors and every Verdachtsstelle on it - no heat, no
   * frames (the newest one feeds the sensor table). */
  advancedHeat?: boolean;
  /** The Verdachtsstelle pointed out (its id) - its marker and its lane on
   * the frame slider are highlighted; hovering a lane reports its id. */
  highlightedSuspicion?: string | null;
  onSuspicionHover?: (id: string | null) => void;
  /** data-testid of the panel (default "plan-panel"); its parts derive from it. */
  testId?: string;
};
