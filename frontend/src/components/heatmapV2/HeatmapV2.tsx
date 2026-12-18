import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import usePermissions from '../../../hooks/usePermissions';
import { DisplayControls, SurfaceControls, TimeControls } from './HeatmapV2Controls';
import HeatmapV2Map from './HeatmapV2Map';
import { FrameInfo, Legend, LoadStatus, Player, StatusAlerts, TableArea, TracksArea } from './HeatmapV2Parts';
import { isPercent, layersOf, legendLinesOf, unitOf } from './heatmapV2Derived';
import { useHeatmapTracks } from './heatmapV2PeakHistory';
import { DAY_MS, DEFAULT_SETTINGS, type ChangeSettings, type Settings } from './heatmapV2Settings';
import useHeatmapV2 from './useHeatmapV2';
import { useFittedField, useFrameRows, useOverlays, usePlanView } from './useHeatmapV2Field';
import { useCrossValidation, useRaster } from './useHeatmapV2Jobs';
import { usePlayback, useTimeControls } from './useHeatmapV2Time';
import './HeatmapV2.css';

type HeatmapV2Props = {
  locationId: number;
  planId: number | null;
  /** The time picked on the page (the measurement charts) - the frame's time; null: now. */
  time: number | null;
  /** The page's period: the animation runs over it. */
  rangeDays: number;
  /** The sensors picked for the time series (the page's selection). */
  selectedPositions: number[];
  onSensorClick: (nr: number) => void;
  /** Staff see the stored maxima's course (their tracks lead to measure events). */
  isStaff?: boolean;
};

/**
 * Heatmap v2 - the reference viewer's method (legacyPro showHeatmap1.php,
 * spec ProGeo_Heatmap_Spezifikation.md) in the portal: one frame per
 * time (the last N runs per device up to it), an animation over the page's
 * period or the difference T2 - T1, interpolated by one of five methods
 * (potentialInterpolation.ts) inside the plan's heat limitations
 * (heatField.ts - areas, cut-outs, hard borders; else the points' hull). Products
 * without a surface (smartex is, vt, ...) get one coloured circle per point.
 * The exclusions are the location's (saved for everyone); the markings are
 * computed anew for every frame.
 */
const HeatmapV2 = ({ locationId, planId, time, rangeDays, selectedPositions, onSensorClick, isStaff = false }: HeatmapV2Props) => {
  const { t } = useTranslation();
  const { hasPermission } = usePermissions();
  const canExclude = hasPermission('module_heatmap_advanced');
  const timeControls = useTimeControls(time, rangeDays, planId);
  const { mode, end } = timeControls;
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const change: ChangeSettings = (patch) => setSettings((current) => ({ ...current, ...patch }));
  const { data, problem, loading, exclusions, saving, saveExclusions } = useHeatmapV2(locationId, timeControls.request);

  // Animation: the shown frame, playing or not.
  const playback = usePlayback(data, mode);
  const { playing, setPlaying, frame, meta } = playback;
  const display = settings.display;
  const { excluded, selected, rows, sites, range } = useFrameRows(data, frame, exclusions, selectedPositions, display);
  const surface = data?.drawing === 'surface';
  const plan = data?.lageplan ?? null;
  const { view, setView, markers, setMarkers } = usePlanView(plan);
  const { limits, fitted, estimates, valueAt } = useFittedField(surface, plan, sites, rows, settings);
  const { grid, gridError, peaks } = useRaster({ surface, plan, view, field: fitted.field, sites, settings, playing, limits });

  // The stored maxima of the page's period (reference configuration, staff).
  const showTracks = isStaff && settings.tracks && surface;
  const tracks = useHeatmapTracks(locationId, plan, end - rangeDays * DAY_MS, end, showTracks);
  const { threshold, shownPeaks, mapPeaks, overlays } = useOverlays({ grid, plan, view, range, settings, peaks });
  // Cross validation on request (stops the animation).
  const cv = useCrossValidation({ sites, settings, limits, setPlaying });
  const unit = unitOf(display, meta);

  return (
    <div className="heatmap-v2-host">
    <div className="heatmap-v2" data-testid="heatmap-v2">
      <div className="heatmap-v2-main">
        {meta && <FrameInfo meta={meta} planName={plan?.name} />}
        <Player mode={mode} playback={playback} />
        <StatusAlerts problem={problem} surface={surface} fitError={fitted.error} gridError={gridError} loading={loading} hasData={data != null} />
        {data && plan && view && (
          <HeatmapV2Map
            plan={plan}
            drawing={data.drawing}
            rows={rows}
            settings={settings}
            range={range}
            layers={layersOf(settings, grid, overlays, threshold, exclusions != null)}
            view={view}
            onViewChange={setView}
            showPoints={settings.showPoints}
            selected={selected}
            onPointClick={onSensorClick}
            peaks={mapPeaks}
            tracks={tracks.shownTracks}
            onTrackClick={tracks.toggleTrack}
            valueAt={valueAt}
            unit={unit}
            markers={markers}
            onMarkersChange={setMarkers}
          />
        )}
      </div>
      <div className="heatmap-v2-side">
        <TimeControls controls={timeControls} />
        <DisplayControls settings={settings} change={change} surface={surface} range={range} unit={unit} />
        {surface && (
          <SurfaceControls
            settings={settings}
            change={change}
            isStaff={isStaff}
            contourNote={overlays.contourNote}
            peaks={shownPeaks}
            unit={unit}
            range={range}
            cv={cv}
            siteCount={sites.length}
            percent={isPercent(display)}
          />
        )}
        {data && range && (
          <Legend
            settings={settings}
            range={range}
            gradientLimit={overlays.gradientLimit}
            unit={unit}
            lines={legendLinesOf(t, { meta, surface, settings, rows, excluded: excluded.size, range, field: fitted.field, limits, grid })}
          />
        )}
        <LoadStatus saving={saving} loading={loading} />
      </div>
      <TableArea
        data={data}
        meta={meta}
        rows={rows}
        threshold={threshold}
        selected={selected}
        excluded={excluded}
        estimates={estimates}
        display={display}
        onSelect={onSensorClick}
        saveExclusions={saveExclusions}
        canExclude={canExclude}
        exclusionsKnown={exclusions != null}
      />
      <TracksArea tracks={tracks} />
    </div>
    </div>
  );
};

export default HeatmapV2;
