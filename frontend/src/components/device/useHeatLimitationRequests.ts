import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';
import { kindOf } from './heatLimitations';
import type { HeatLimitation, SensorHeatmapLageplanData } from './sensorHeatmapTypes';

/** POSTs to heat-limitations/<suffix> and calls `done` with whether it was stored. */
type Send = (suffix: string, data: Record<string, unknown>, done: (stored: boolean) => void) => void;

/**
 * The saved limitations of `plan`: kept per plan until the plans change (a
 * new response brings them along); `remember` stores a plan's new list, as
 * every save response sends it.
 */
export const useSavedHeatLimitations = (
  plans: SensorHeatmapLageplanData[] | null,
  plan: SensorHeatmapLageplanData | null,
  onChange?: (planId: number, areas: HeatLimitation[]) => void,
) => {
  const [saved, setSaved] = useState<{ plans: typeof plans; byPlan: Record<number, HeatLimitation[]> } | null>(null);
  const planId = plan?.id ?? null;
  const savedAreas = planId != null && saved?.plans === plans ? saved.byPlan[planId] : undefined;
  const areas = useMemo(() => savedAreas ?? plan?.heat_limitations ?? [], [savedAreas, plan]);

  const remember = (list: HeatLimitation[]) => {
    if (planId == null) {
      return;
    }
    setSaved((current) => ({
      plans,
      byPlan: { ...(current?.plans === plans ? current.byPlan : {}), [planId]: list },
    }));
    onChange?.(planId, list);
  };
  return { areas, remember };
};

/** The POST of the plan's limitations: remembers the list the response sends, reports a failure. */
const useSend = (planId: number | null, locationId: number | null, remember: (list: HeatLimitation[]) => void): Send => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  return (suffix, data, done) =>
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/heat-limitations/${suffix}`,
      { lageplan_id: planId, ...data },
      (response) => {
        remember((response?.data?.heat_limitations ?? []) as HeatLimitation[]);
        done(true);
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('heat_limit_save_failed'), error);
        done(false);
      },
    );
};

/**
 * Copies areas of another plan into the current one: each is POSTed
 * without its old id (a new area is created) and with its points
 * unchanged - they are normalized to the plan image already. Stops at the
 * first failure; resolves with whether every area was saved.
 */
const copyEach = async (send: Send, sourceAreas: HeatLimitation[]): Promise<boolean> => {
  for (const area of sourceAreas) {
    const stored = await new Promise<boolean>((resolve) =>
      send('', { name: area.name, points: area.points, kind: kindOf(area) }, resolve),
    );
    if (!stored) {
      return false;
    }
  }
  return true;
};

/** Whether a save runs: `begin` starts one (false - nothing started - unless
 * `ready`), `finish` ends it, on success with the message and `onStored`. */
const useSaveRun = (ready: boolean) => {
  const { enqueueSnackbar } = useSnackbar();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    begin: () => {
      if (ready) {
        setBusy(true);
      }
      return ready;
    },
    finish: (stored: boolean, success: string, onStored?: () => void) => {
      setBusy(false);
      if (stored) {
        onStored?.();
        showSuccessBar(enqueueSnackbar, success);
      }
    },
  };
};

/**
 * The saving requests of useHeatLimitationEditor (POST
 * /v1/location/<id>/heat-limitations/...) and whether one is running.
 */
export const useHeatLimitationRequests = ({
  planId,
  locationId,
  remember,
  clearDraft,
}: {
  planId: number | null;
  locationId: number | null;
  remember: (list: HeatLimitation[]) => void;
  clearDraft: () => void;
}) => {
  const { t } = useTranslation();
  const { busy, begin, finish } = useSaveRun(planId != null && locationId != null);
  const send = useSend(planId, locationId, remember);

  /** Saves (suffix '') or deletes ('delete/') one limitation. */
  const post = (suffix: string, data: Record<string, unknown>, success: string) => {
    if (begin()) {
      send(suffix, data, (stored) => finish(stored, success, clearDraft));
    }
  };

  const copyAreas = async (sourceAreas: HeatLimitation[]): Promise<boolean> => {
    if (sourceAreas.length === 0 || !begin()) {
      return false;
    }
    const stored = await copyEach(send, sourceAreas);
    finish(stored, t('heat_limit_saved'));
    return stored;
  };

  /**
   * Replaces the areas of the plan (e.g. with the auto-detected ones -
   * POST heat-limitations/replace/) - the cut-outs and hard borders stay;
   * resolves with whether it was stored.
   */
  const replaceAreas = (next: Array<Pick<HeatLimitation, 'name' | 'points'>>): Promise<boolean> =>
    new Promise((resolve) => {
      if (!begin()) {
        resolve(false);
        return;
      }
      send('replace/', { areas: next.map(({ name, points }) => ({ name, points })) }, (stored) => {
        finish(stored, t('heat_limit_saved'), clearDraft);
        resolve(stored);
      });
    });

  return { busy, post, copyAreas, replaceAreas };
};
