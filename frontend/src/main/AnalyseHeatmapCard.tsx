import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Spinner } from 'react-bootstrap';
import { Magic } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import SensorHeatmap2D from '../components/device/SensorHeatmap2D.tsx';
import usePermissions from '../../hooks/usePermissions';
import {
  FullscreenButton,
  FullscreenFrame,
  useFullscreen,
} from '../components/ui/kit/Fullscreen';
import PanelCard from '../components/ui/kit/PanelCard';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import HeatmapV2 from '../components/heatmapV2/HeatmapV2';
import { useHeatmapVersion, type HeatmapVersion } from '../components/heatmapV2/heatmapVersion';
import PlotHelp from '../components/ui/PlotHelp';
import type {
  HeatProfile,
  HeatSpread,
  SensorHeatmapResponse,
} from '../components/device/sensorHeatmapTypes';

type AnalyseHeatmapCardProps = {
  locationId: number;
  planId: number | null;
  isStaff: boolean;
  state: ReturnType<typeof useFullscreen>;
  heatmapLoading: boolean;
  heatmapOpen: boolean;
  onToggleOpen: () => void;
  compare: boolean;
  compareLabel: string;
  shownHeatmap: SensorHeatmapResponse | null;
  changeHeatmap: SensorHeatmapResponse | null;
  switchingPlan: boolean;
  planSwitcher: ReactNode;
  selectedPositions: number[];
  focusedPosition: number | null;
  /** Sensors pointed out from outside (the measure event hovered on the frame slider). */
  highlightedPositions?: number[] | null;
  onAreaSelect: (positions: number[]) => void;
  onSensorClick: (position: number) => void;
  time: number | null;
  onTimeChange: (time: number | null) => void;
  profile: HeatProfile;
  onProfileChange: (profile: HeatProfile) => void;
  onPlanChange: (id: number) => void;
  /** The product's heat spread (projectType.ts) - smartex® dm: the glow. */
  heatSpread: HeatSpread;
  /** The product: v2 or v1 (heatmapVersion.ts). */
  projectType: number | null;
  /** The page's period in days - the v2 animation runs over it. */
  rangeDays: number;
};

type VersionProps = { version: HeatmapVersion; canSwitch: boolean; onVersionChange: (version: HeatmapVersion) => void };

/** The card's actions: the comparison's note, loading, the wizard link (staff), fullscreen and help. */
const HeatmapActions = ({
  version,
  canSwitch,
  onVersionChange,
  locationId,
  planId,
  isStaff,
  state,
  heatmapLoading,
  heatmapOpen,
  compare,
  compareLabel,
}: AnalyseHeatmapCardProps & VersionProps) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex align-items-center gap-2 flex-wrap">
      {canSwitch && (
        <SegmentedControl
          options={[
            { value: 'v2', label: 'v2', title: t('heatmap_version_v2') },
            { value: 'v1', label: 'v1', title: t('heatmap_version_v1') },
          ]}
          value={version}
          onChange={(value) => onVersionChange(value as HeatmapVersion)}
          testId="analyse-heatmap-version"
        />
      )}
      {compare && version === 'v1' && (
        <span className="small text-muted" data-testid="analyse-heatmap-change">
          {t('analyse_heatmap_change', { label: compareLabel })}
        </span>
      )}
      {heatmapLoading && (
        <Spinner
          size="sm"
          animation="border"
          className="text-muted"
          data-testid="analyse-heatmap-loading"
        />
      )}
      {isStaff && (
        <Link
          to={`/site-plan/wizard/?location=${locationId}${planId != null ? `&plan=${planId}` : ''}`}
          className="analyse-wizard-link"
          title={t('analyse_open_wizard_hint')}
          data-testid="analyse-open-wizard"
        >
          <Magic className="analyse-wizard-link-icon" aria-hidden />
          <span>{t('analyse_open_wizard')}</span>
        </Link>
      )}
      {heatmapOpen && (
        <FullscreenButton state={state} testId="analyse-heatmap-fullscreen" />
      )}
      <PlotHelp topic="heatmap" testId="analyse-heatmap-help" />
    </div>
  );
};

/** The heatmap - or the change against the compared period. */
const HeatmapPlot = ({
  planId,
  heatmapLoading,
  shownHeatmap,
  changeHeatmap,
  switchingPlan,
  planSwitcher,
  selectedPositions,
  focusedPosition,
  highlightedPositions,
  onAreaSelect,
  onSensorClick,
  time,
  onTimeChange,
  profile,
  onProfileChange,
  onPlanChange,
  heatSpread,
}: AnalyseHeatmapCardProps) => {
  // The heat only with module_heatmap_advanced (superusers pass) - without
  // it the plan stays for picking sensors (click, area).
  const { hasPermission } = usePermissions();
  const heat = hasPermission('module_heatmap_advanced');
  const { t } = useTranslation();
  return (
    <SensorHeatmap2D
      response={changeHeatmap ?? shownHeatmap}
      heatTitle={changeHeatmap ? t('heatmap_change') : undefined}
      forceNormalize={changeHeatmap != null}
      onAreaSelect={onAreaSelect}
      selectedPositions={selectedPositions}
      focusedPosition={focusedPosition}
      highlightedPositions={highlightedPositions ?? undefined}
      fitPlan
      hideChrome
      heatSpread={heatSpread}
      time={time}
      onTimeChange={onTimeChange}
      hideFrameSlider
      onSensorClick={onSensorClick}
      profile={profile}
      onProfileChange={onProfileChange}
      profileLoading={heatmapLoading}
      planId={switchingPlan ? (shownHeatmap?.lageplan ?? null) : planId}
      onPlanChange={onPlanChange}
      busy={switchingPlan}
      toolbarStart={planSwitcher}
      heat={heat}
    />
  );
};

/** The first load of a plan: its switcher and a spinner. */
const HeatmapLoading = ({ planSwitcher }: { planSwitcher: ReactNode }) => {
  const { t } = useTranslation();
  return (
    <>
      {planSwitcher && <div className="d-flex px-2 pt-2">{planSwitcher}</div>}
      <div
        className="d-flex justify-content-center align-items-center py-5 text-muted"
        data-testid="analyse-heatmap-plan-loading"
      >
        <Spinner animation="border" className="me-2" /> {t('ui_loading')}
      </div>
    </>
  );
};

const AnalyseHeatmapCard = (props: AnalyseHeatmapCardProps) => {
  const { t } = useTranslation();
  const { state, heatmapLoading, shownHeatmap } = props;
  const { version, canSwitch, pick } = useHeatmapVersion(props.isStaff, props.projectType);
  return (
    <FullscreenFrame state={state}>
      <PanelCard
        testId="analyse-heatmap"
        foldable
        open={props.heatmapOpen}
        onToggle={props.onToggleOpen}
        title={t('analyse_heatmap_title')}
        actions={<HeatmapActions {...props} version={version} canSwitch={canSwitch} onVersionChange={pick} />}
      >
        {version === 'v2' ? (
          <>
            {props.planSwitcher && <div className="d-flex px-2 pt-2">{props.planSwitcher}</div>}
            <HeatmapV2
              locationId={props.locationId}
              planId={props.planId}
              time={props.time}
              rangeDays={props.rangeDays}
              selectedPositions={props.selectedPositions}
              onSensorClick={props.onSensorClick}
              isStaff={props.isStaff}
            />
          </>
        ) : heatmapLoading && !shownHeatmap ? (
          <HeatmapLoading planSwitcher={props.planSwitcher} />
        ) : (
          <HeatmapPlot {...props} />
        )}
      </PanelCard>
    </FullscreenFrame>
  );
};

export default AnalyseHeatmapCard;
