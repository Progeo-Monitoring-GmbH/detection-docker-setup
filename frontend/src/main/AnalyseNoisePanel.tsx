import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MeasurementCompareRow } from '../components/device/MeasurementSamplesCompareChart.tsx';
import type { SensorHeatmapResponse } from '../components/device/sensorHeatmapTypes';
import NoiseProfilePanel, { type ProfileRange } from './NoiseProfilePanel';
import NoiseProfileEditor from './NoiseProfileEditor';
import ThresholdMixerToggle from './ThresholdMixerToggle';
import {
  type NoiseProfile,
  noiseMaskOf,
  rateNoiseProfile,
} from './noiseProfiles';
import type { TimeRange } from './timeRanges';
import { referenceSamplesOf, thresholdDataOf } from './analyseNoiseView';
import type { NoiseProfileState } from './useNoiseProfileState';
import useNoiseProfileActions from './useNoiseProfileActions';

type AnalyseNoisePanelProps = {
  locationId: number;
  projectId: number | null | undefined;
  noise: NoiseProfileState;
  shownDeviceName: string | null;
  shownDevice: number | null;
  /** The shown device's loaded (raw) measurements and the heatmap. */
  measurements: MeasurementCompareRow[];
  heatmap: SensorHeatmapResponse | null;
  range: TimeRange;
  frameTime: number | null;
  profileRange: ProfileRange | null;
  onProfileRangeChange: (range: ProfileRange | null) => void;
  alarmThreshold: number | null;
  sensorThresholds: ReadonlyMap<number, number>;
  /** A profile or threshold changed: the heatmap loads again. */
  onChanged: () => void;
};

/**
 * Every profile of the shown device (and the draft) rated for the loaded raw
 * measurements - against the alarm thresholds of their sensors.
 */
const useNoiseRatings = (
  profiles: NoiseProfile[],
  draft: NoiseProfileState['shownDraft'],
  measurements: MeasurementCompareRow[],
  sensorThresholds: ReadonlyMap<number, number>,
  alarmThreshold: number | null,
) => {
  const thresholdOf = useCallback(
    (pair: number) => sensorThresholds.get(pair) ?? alarmThreshold ?? null,
    [sensorThresholds, alarmThreshold],
  );
  const ratings = useMemo(
    () =>
      new Map(
        profiles.map((profile) => [
          profile.id,
          rateNoiseProfile(measurements, noiseMaskOf(profile), thresholdOf),
        ]),
      ),
    [profiles, measurements, thresholdOf],
  );
  const draftRating = useMemo(
    () =>
      draft
        ? rateNoiseProfile(measurements, noiseMaskOf(draft), thresholdOf)
        : null,
    [draft, measurements, thresholdOf],
  );
  return { ratings, draftRating };
};

/**
 * The thresholds panel's data: the heatmap's points and thresholds, the
 * shown device's maxima cleaned by `ratedProfile`.
 */
const useThresholdData = (
  heatmap: SensorHeatmapResponse | null,
  measurements: MeasurementCompareRow[],
  ratedProfile: Parameters<typeof thresholdDataOf>[1]['ratedProfile'],
  shownDevice: number | null,
  range: TimeRange,
) => {
  const { t } = useTranslation();
  return useMemo(
    () =>
      heatmap
        ? thresholdDataOf(t, {
            heatmap,
            measurements,
            ratedProfile,
            shownDevice,
            range,
          })
        : null,
    [heatmap, measurements, ratedProfile, shownDevice, range, t],
  );
};

/**
 * The panel's data: the picked profile, the profile actions, the ratings,
 * the frame's raw measurement for the editor and the thresholds panel's data.
 */
const useNoisePanelData = ({
  locationId,
  projectId,
  noise,
  shownDevice,
  measurements,
  heatmap,
  range,
  frameTime,
  profileRange,
  alarmThreshold,
  sensorThresholds,
  onChanged,
}: AnalyseNoisePanelProps) => {
  const [selectedProfileId, setSelectedProfileId] = useState<number | null>(
    null,
  );
  const { deviceProfiles, shownDraft } = noise;
  const actions = useNoiseProfileActions({
    locationId,
    projectId,
    noise,
    shownDevice,
    profileRange,
    onChanged,
    setSelectedProfileId,
  });
  // The picked profile, else the active one.
  const selectedProfile =
    deviceProfiles.find((profile) => profile.id === selectedProfileId) ??
    noise.activeProfile;
  const { ratings, draftRating } = useNoiseRatings(
    deviceProfiles,
    shownDraft,
    measurements,
    sensorThresholds,
    alarmThreshold,
  );
  // The raw measurement of the slider's frame - faint lines in the profile plot.
  const referenceSamples = useMemo(
    () => (shownDraft ? referenceSamplesOf(measurements, frameTime) : null),
    [shownDraft, measurements, frameTime],
  );
  const thresholdData = useThresholdData(
    heatmap,
    measurements,
    shownDraft ?? selectedProfile,
    shownDevice,
    range,
  );
  return {
    setSelectedProfileId,
    actions,
    selectedProfile,
    ratings,
    draftRating,
    referenceSamples,
    thresholdData,
  };
};

/**
 * Staff: the Störungsprofil panel of the Analyse page - the profiles of the
 * shown device, the draft's editor and the thresholds panel. The thresholds
 * panel works on the data loaded here - no request, no period of its own:
 * the heatmap's points and thresholds, the maxima of the shown device's
 * measurements cleaned by the profile being rated (the draft, else the
 * picked or active one), the other devices' from the heatmap.
 */
const AnalyseNoisePanel = (props: AnalyseNoisePanelProps) => {
  const { noise, profileRange, onProfileRangeChange } = props;
  const { deviceProfiles, shownDraft, testedProfile } = noise;
  const data = useNoisePanelData(props);
  const { actions } = data;

  return (
    <NoiseProfilePanel
      deviceName={props.shownDeviceName}
      profiles={deviceProfiles}
      ratings={data.ratings}
      selectedId={data.selectedProfile?.id ?? null}
      onSelect={data.setSelectedProfileId}
      testedId={testedProfile?.id ?? null}
      onTest={noise.setTestedProfileId}
      view={noise.noiseView}
      busy={actions.noiseBusy}
      range={profileRange}
      onClearRange={() => onProfileRangeChange(null)}
      // "Letzte 7 Tage": the span, and its draft right away.
      onPickRange={(span) => {
        onProfileRangeChange(span);
        actions.createNoiseProfile(span);
      }}
      onCreate={() => actions.createNoiseProfile()}
      onEdit={actions.editNoiseProfile}
      onActivate={actions.activateNoiseProfile}
      onDeactivate={actions.deactivateNoiseProfile}
      onDelete={actions.deleteNoiseProfile}
      onDownload={actions.downloadNoiseProfile}
      draftName={shownDraft ? shownDraft.name : null}
      draftRating={data.draftRating}
      editor={
        shownDraft ? (
          <NoiseProfileEditor
            draft={shownDraft}
            onChange={noise.setDraft}
            onSave={actions.saveNoiseProfile}
            onCancel={() => noise.setDraft(null)}
            saving={actions.noiseBusy}
            preview={noise.draftPreview}
            onPreviewChange={noise.setDraftPreview}
            reference={data.referenceSamples}
          />
        ) : null
      }
      thresholds={
        <ThresholdMixerToggle
          locationId={props.locationId}
          initialObjectThreshold={props.alarmThreshold}
          onSaved={props.onChanged}
          loaded={data.thresholdData}
        />
      }
    />
  );
};

export default AnalyseNoisePanel;
