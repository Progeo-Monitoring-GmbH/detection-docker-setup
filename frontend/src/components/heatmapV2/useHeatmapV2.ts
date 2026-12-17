import { useCallback, useEffect, useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../ui/Snackbar.jsx';
import type { Exclusions, V2Request, V2Response } from './heatmapV2Types';

/** Why there is no heatmap: the server's code (uncalibrated, no_plan, no_data, unsupported) or "failed". */
export type V2Problem = { code: string; reason: string };

const queryOf = (request: V2Request) => {
  const params = new URLSearchParams({
    mode: request.mode,
    quantity: request.quantity,
    count: String(request.count),
  });
  if (request.ratio) params.set('ratio', '1');
  if (request.planId != null) params.set('lageplan', String(request.planId));
  const [a, b] = request.times.map((time) => String(Math.round(time)));
  if (request.mode === 'average') params.set('time', a);
  else if (request.mode === 'animation') {
    params.set('from', a);
    params.set('to', b);
  } else {
    params.set('t1', a);
    params.set('t2', b);
    params.set('direction', request.direction);
  }
  return params.toString();
};

type ErrorWithResponse = { response?: { status?: number; data?: { code?: string; reason?: string } & Partial<Exclusions> } };

/**
 * The heatmap v2 data of a location (GET .../heatmap_v2/): every change of
 * `request` asks anew; an answer to an older request is dropped (the
 * request serial), so the map never shows another time than the one asked
 * for. The location's exclusions come with it and are saved with their
 * version - a stale save (another window, another user) gets the stored
 * state back and says so.
 */
const useHeatmapV2 = (locationId: number, request: V2Request | null) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<V2Response | null>(null);
  const [problem, setProblem] = useState<V2Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const [exclusions, setExclusions] = useState<Exclusions | null>(null);
  const [saving, setSaving] = useState(false);
  const serial = useRef(0);
  const key = request ? `${locationId}?${queryOf(request)}` : null;

  useEffect(() => {
    if (!key) return;
    const mine = ++serial.current;
    setLoading(true);
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${key.replace('?', '/heatmap_v2/?')}`,
      (response) => {
        if (mine !== serial.current) return;
        const body = response?.data as V2Response;
        setData(body);
        setExclusions(body.exclusions);
        setProblem(null);
        setLoading(false);
      },
      (error: ErrorWithResponse) => {
        if (mine !== serial.current) return;
        const body = error?.response?.data;
        setData(null);
        setProblem({ code: body?.code ?? 'failed', reason: body?.reason ?? '' });
        setLoading(false);
      },
    );
    // auth: the session, not a reason to load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const saveExclusions = useCallback(
    (points: number[]) => {
      if (!exclusions) return;
      const before = exclusions;
      // Shown at once; the stored state comes back with the answer.
      setExclusions({ version: before.version, points });
      setSaving(true);
      void axiosConfig.perform_post(
        auth,
        `/v1/location/${locationId}/heatmap_exclusions/`,
        { version: before.version, points },
        (response) => {
          const body = response?.data as Exclusions;
          setExclusions({ version: body.version, points: body.points });
          setSaving(false);
        },
        (error: ErrorWithResponse) => {
          setSaving(false);
          const body = error?.response?.data;
          if (error?.response?.status === 409 && body?.points) {
            setExclusions({ version: body.version ?? before.version, points: body.points });
            enqueueSnackbar(t('heatmap_v2_exclusions_conflict'), { variant: 'warning' });
            return;
          }
          setExclusions(before);
          showRequestError(enqueueSnackbar, t('heatmap_v2_exclusions_failed'), error);
        },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [exclusions, locationId],
  );

  return { data, problem, loading, exclusions, saving, saveExclusions };
};

export default useHeatmapV2;
