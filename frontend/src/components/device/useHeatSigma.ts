import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../ui/Snackbar.jsx';
import type { SensorHeatmapLageplanData } from './sensorHeatmapTypes';

type HeatSigma = 'auto' | number;

/** How long a change rests before it is stored - a slider sends many. */
const SAVE_DELAY_MS = 600;

/**
 * Values stored in this session, by setting and plan id: a heatmap response
 * from a cache (the Analyse page keeps them) still carries the plan's old one.
 */
const savedValues = new Map<string, Map<number, number | null>>();

const savedOf = (setting: string) => {
  let saved = savedValues.get(setting);
  if (!saved) {
    saved = new Map();
    savedValues.set(setting, saved);
  }
  return saved;
};

type StoredSettingOptions = {
  plan: SensorHeatmapLageplanData | null;
  editable: boolean;
  setting: string;
  stored: number | null | undefined;
  path: string;
  field: string;
  responseField: string;
  failedKey: string;
};

/**
 * Stores a picked value for its plan once it rested SAVE_DELAY_MS (a newer
 * pick replaces a waiting one) and remembers the stored value in `saved`.
 */
const useDelayedPlanSave = (
  { path, field, responseField, failedKey }: Pick<StoredSettingOptions, 'path' | 'field' | 'responseField' | 'failedKey'>,
  saved: Map<number, number | null>,
) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  return (planId: number, locationId: number, next: number | null) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void axiosConfig.perform_post(
        auth,
        `/v1/location/${locationId}/${path}/`,
        { lageplan_id: planId, [field]: next },
        (response: { data?: Record<string, number | null | undefined> }) => {
          saved.set(planId, response?.data?.[responseField] ?? null);
        },
        (error: unknown) =>
          showRequestError(enqueueSnackbar, t(failedKey), error),
      );
    }, SAVE_DELAY_MS);
  };
};

/** A value picked in this session, for the plan it was picked on. */
type Picked = { planId: number | null; value: number | null };

/** The value shown: the one picked for this plan, else the one stored in this
 * session, else the plan's. */
const shownValue = (
  picked: Picked | null,
  planId: number | null,
  saved: Map<number, number | null>,
  stored: number | null | undefined,
) => {
  if (picked && picked.planId === planId) {
    return picked.value;
  }
  if (planId != null && saved.has(planId)) {
    return saved.get(planId) ?? null;
  }
  return stored ?? null;
};

/**
 * A staff fine-tuning of the heatmap stored on its Lageplan (`stored`: the
 * plan's value, null = the default): `editable` (staff) - a change is shown
 * at once and stored for the plan (POST /v1/location/<id>/<path>/ with
 * {lageplan_id, [field]: value}), so everyone's heatmap of the plan uses it;
 * the others only get the plan's value. Without a plan a change stays local.
 */
const useStoredPlanSetting = ({ plan, editable, setting, stored, ...request }: StoredSettingOptions) => {
  const planId = plan?.id ?? null;
  const locationId = plan?.location_id ?? null;
  const saved = savedOf(setting);
  // The value picked here - for the plan it was picked on.
  const [picked, setPicked] = useState<Picked | null>(null);
  const current = shownValue(picked, planId, saved, stored);
  const save = useDelayedPlanSave(request, saved);

  const setValue = (next: number | null) => {
    setPicked({ planId, value: next });
    if (editable && planId != null && locationId != null) {
      save(planId, locationId, next);
    }
  };

  return [current, setValue] as const;
};

/**
 * The heatmap's kernel width (σ) of a Lageplan: ProgeoLageplan.heat_sigma,
 * null = "Auto σ" (computeAutoSigma). `editable` (staff): stored for the
 * plan (POST /v1/location/<id>/heat-sigma/), everyone's heatmap uses it.
 */
export const useHeatSigma = ({
  plan,
  editable,
}: {
  plan: SensorHeatmapLageplanData | null;
  editable: boolean;
}) => {
  const [value, setValue] = useStoredPlanSetting({
    plan,
    editable,
    setting: 'sigma',
    stored: plan?.heat_sigma,
    path: 'heat-sigma',
    field: 'sigma',
    responseField: 'heat_sigma',
    failedKey: 'heatmap_sigma_save_failed',
  });
  const sigma: HeatSigma = value ?? 'auto';
  const setSigma = (next: HeatSigma) => setValue(next === 'auto' ? null : next);
  return [sigma, setSigma] as const;
};

/**
 * The heatmap's "Potenzierungsfaktor" of a Lageplan:
 * ProgeoLageplan.heat_exponent, null = 1 (linear). `editable` (staff):
 * stored for the plan (POST /v1/location/<id>/heat-exponent/) - everyone's
 * heatmap of the plan uses it, only staff get the slider.
 */
export const useHeatExponent = ({
  plan,
  editable,
}: {
  plan: SensorHeatmapLageplanData | null;
  editable: boolean;
}) => {
  const [value, setValue] = useStoredPlanSetting({
    plan,
    editable,
    setting: 'exponent',
    stored: plan?.heat_exponent,
    path: 'heat-exponent',
    field: 'exponent',
    responseField: 'heat_exponent',
    failedKey: 'heatmap_exponent_save_failed',
  });
  const exponent = value ?? 1;
  // 1 is the default: stored as none.
  const setExponent = (next: number) => setValue(next > 1 ? next : null);
  return [exponent, setExponent] as const;
};
