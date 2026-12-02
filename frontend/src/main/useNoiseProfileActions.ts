import { type Dispatch, type SetStateAction, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { downloadBlob } from '../download';
import type { ProfileRange } from './NoiseProfilePanel';
import {
  type NoiseProfile,
  type NoiseProfileDraft,
  noiseProfileCsv,
  spanParts,
} from './noiseProfiles';
import type { NoiseProfileState } from './useNoiseProfileState';

type NoiseProfileActionsOptions = {
  locationId: number;
  /** For the CSV's file name; else the location id. */
  projectId: string | number | null | undefined;
  noise: NoiseProfileState;
  shownDevice: number | null;
  /** The span a new profile is made from (S + drag). */
  profileRange: ProfileRange | null;
  /** A profile changed: the heatmap (cleaned by the backend) reloads. */
  onChanged: () => void;
  setSelectedProfileId: Dispatch<SetStateAction<number | null>>;
};

type SuggestResponse = {
  mask_e?: number[];
  mask_w?: number[];
  source_from?: string | null;
  source_to?: string | null;
  source_count?: number | string;
};

/** The draft of a stored profile, to edit it. */
const draftOf = (profile: NoiseProfile): NoiseProfileDraft => ({
  id: profile.id,
  device: profile.device,
  name: profile.name,
  mask_e: [...profile.mask_e],
  mask_w: [...profile.mask_w],
  source_from: profile.source_from,
  source_to: profile.source_to,
  source_count: profile.source_count,
});

/** A new draft of `device` from the backend's suggestion (noise-profiles/suggest). */
const suggestedDraft = (
  data: SuggestResponse,
  device: number,
  name: string,
): NoiseProfileDraft => ({
  id: null,
  device,
  name,
  mask_e: data.mask_e || [],
  mask_w: data.mask_w || [],
  source_from: data.source_from ?? null,
  source_to: data.source_to ?? null,
  source_count: Number(data.source_count ?? 0),
});

/** The panel's busy state and its POST noise-profiles/<path>/ requests. */
const useNoiseRequests = (
  locationId: number,
  noise: NoiseProfileState,
  onChanged: () => void,
) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [noiseBusy, setNoiseBusy] = useState(false);
  const failed = (error: unknown) => {
    setNoiseBusy(false);
    showRequestError(enqueueSnackbar, t('noise_profile_error'), error);
  };
  const succeeded = (message: string) =>
    enqueueSnackbar(message, { variant: 'success' });

  /** POST noise-profiles/<path>/ - then the profiles and the heatmap load again. */
  const noiseRequest = (
    path: string,
    data: object,
    done?: (response: { data?: { profile?: NoiseProfile } }) => void,
  ) => {
    setNoiseBusy(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/noise-profiles/${path}/`,
      data,
      (response) => {
        setNoiseBusy(false);
        onChanged();
        noise.loadNoiseProfiles();
        done?.(response);
      },
      failed,
    );
  };

  return { noiseBusy, setNoiseBusy, failed, succeeded, noiseRequest };
};
type NoiseRequests = ReturnType<typeof useNoiseRequests>;

/** The draft: made from a span, from a stored profile, and saving it. */
const useNoiseDraftActions = (
  options: NoiseProfileActionsOptions,
  { setNoiseBusy, failed, succeeded, noiseRequest }: NoiseRequests,
) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { locationId, noise, shownDevice, profileRange } = options;
  const { draft, setDraft, setDraftPreview } = noise;

  // A new draft: per sensor the minimum EP / WP of every measurement (not
  // only the loaded ones) of the selected span.
  const createNoiseProfile = (span: ProfileRange | null = profileRange) => {
    if (shownDevice == null || !span) {
      return;
    }
    const iso = (ms: number) => encodeURIComponent(new Date(ms).toISOString());
    setNoiseBusy(true);
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${locationId}/noise-profiles/suggest/?device=${shownDevice}&from=${iso(span.from)}&to=${iso(span.to)}`,
      (response) => {
        setNoiseBusy(false);
        // With the span it was made from: "Profil 06.11.2026 · 7 Tage, 5 Std."
        const name = t('noise_profile_default_name', {
          date: new Date().toLocaleDateString(),
          span: spanParts(span.to - span.from)
            .map(({ unit, count }) => t(`span_${unit}`, { count }))
            .join(', '),
        });
        setDraft(suggestedDraft(response?.data ?? {}, shownDevice, name));
        setDraftPreview(true);
      },
      failed,
    );
  };

  const editNoiseProfile = (profile: NoiseProfile) => {
    setDraft(draftOf(profile));
    setDraftPreview(true);
  };

  const saveNoiseProfile = () => {
    if (!draft) {
      return;
    }
    noiseRequest('save', { ...draft, name: draft.name.trim() }, (response) => {
      setDraft(null);
      options.setSelectedProfileId(response?.data?.profile?.id ?? null);
      succeeded(t('noise_profile_saved'));
    });
  };

  return { createNoiseProfile, editNoiseProfile, saveNoiseProfile };
};

/** The stored profiles: activating, deactivating, deleting and downloading one. */
const useStoredProfileActions = (
  options: NoiseProfileActionsOptions,
  { succeeded, noiseRequest }: NoiseRequests,
) => {
  const { t } = useTranslation();
  const { locationId, projectId, shownDevice, setSelectedProfileId } = options;
  const { setTestedProfileId } = options.noise;

  const activateNoiseProfile = (profile: NoiseProfile) =>
    noiseRequest('activate', { id: profile.id }, () => {
      setTestedProfileId(null);
      succeeded(t('noise_profile_activated', { name: profile.name }));
    });

  const deactivateNoiseProfile = () =>
    noiseRequest('deactivate', { device: shownDevice }, () =>
      succeeded(t('noise_profile_deactivated')),
    );

  const deleteNoiseProfile = (profile: NoiseProfile) =>
    noiseRequest('delete', { id: profile.id }, () => {
      setSelectedProfileId((id) => (id === profile.id ? null : id));
      setTestedProfileId((id) => (id === profile.id ? null : id));
    });

  const downloadNoiseProfile = (profile: NoiseProfile) =>
    downloadBlob(
      new Blob([noiseProfileCsv(profile)], { type: 'text/csv' }),
      `${projectId ?? locationId}-stoerungsprofil-${profile.id}.csv`,
    );

  return {
    activateNoiseProfile,
    deactivateNoiseProfile,
    deleteNoiseProfile,
    downloadNoiseProfile,
  };
};

/**
 * Staff: what the Störungsprofil panel does - a draft from a span, editing,
 * saving, activating, deactivating, deleting and downloading profiles.
 */
const useNoiseProfileActions = (options: NoiseProfileActionsOptions) => {
  const { locationId, noise, onChanged } = options;
  const requests = useNoiseRequests(locationId, noise, onChanged);
  const draftActions = useNoiseDraftActions(options, requests);
  const profileActions = useStoredProfileActions(options, requests);
  return {
    noiseBusy: requests.noiseBusy,
    ...draftActions,
    ...profileActions,
  };
};

export default useNoiseProfileActions;
