import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import type { PickableLocation } from '../components/location/LocationPicker';
import { setLocationFlags } from '../components/location/locationFlags';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { QA_CHECKED_EVENT } from './qaScoreboardData';
import type { OverviewRow, Readiness } from './locationChecklistModel';

/** Every location's stored score (the page without a location). */
const useReadinessOverview = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [overview, setOverview] = useState<OverviewRow[] | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);

  const loadOverview = () => {
    setOverviewLoading(true);
    return axiosConfig.perform_get(
      auth,
      '/v1/location/readiness/',
      (response) => {
        setOverview((response?.data?.locations ?? []) as OverviewRow[]);
        setOverviewLoading(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('readiness_load_failed'), error);
        setOverviewLoading(false);
      },
    );
  };

  return { overview, overviewLoading, loadOverview };
};

/** One location's readiness, checked now; answers of an older selection are dropped. */
const useReadinessCheck = (
  setLocations: Dispatch<SetStateAction<PickableLocation[]>>,
) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [loading, setLoading] = useState(false);
  const requestRef = useRef(0);

  // Applies a fresh readiness answer (checked now) to the page.
  const applyReadiness = (id: number, data: Readiness) => {
    setReadiness(data);
    // Fixes this check found: the scoreboard's toasts look right away.
    window.dispatchEvent(new Event(QA_CHECKED_EVENT));
    setLocationFlags(id, { readiness_score: data.score });
    setLocations((rows) =>
      rows.map((row) =>
        row.id === id ? { ...row, readiness_score: data.score } : row,
      ),
    );
  };

  const loadReadiness = (id: number) => {
    const request = ++requestRef.current;
    setLoading(true);
    return axiosConfig.perform_get(
      auth,
      `/v1/location/${id}/readiness/`,
      (response) => {
        if (request !== requestRef.current) {
          return;
        }
        // Checked now: every table and the picker show the new score.
        applyReadiness(id, response?.data as Readiness);
        setLoading(false);
      },
      (error) => {
        if (request !== requestRef.current) {
          return;
        }
        showRequestError(enqueueSnackbar, t('readiness_load_failed'), error);
        setLoading(false);
      },
    );
  };

  // A new selection: no checklist until it is checked - and without a
  // location, a pending answer is dropped.
  const clearReadiness = (dropPending: boolean) => {
    setReadiness(null);
    if (dropPending) {
      requestRef.current += 1;
      setLoading(false);
    }
  };

  return { readiness, loading, applyReadiness, loadReadiness, clearReadiness };
};

/**
 * The readiness of the selected location (checked on load) - or, without a
 * location, the overview of every location's stored score.
 */
export const useLocationReadiness = (
  locationId: number | null,
  setLocations: Dispatch<SetStateAction<PickableLocation[]>>,
) => {
  const check = useReadinessCheck(setLocations);
  const overview = useReadinessOverview();

  useEffect(() => {
    check.clearReadiness(locationId === null);
    if (locationId === null) {
      void overview.loadOverview();
      return;
    }
    void check.loadReadiness(locationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId]);

  return { ...check, ...overview };
};
