import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import type { PickableLocation } from '../location/LocationPicker';
import { showRequestError } from '../ui/Snackbar.jsx';
import { isComplete } from './heatLimitations';
import type { HeatLimitation } from './sensorHeatmapTypes';

/** One Lageplan of GET /v1/location/<pk>/heat-limitations/ with its areas. */
type HeatLimitationSourcePlan = {
  id: number;
  name?: string | null;
  is_active?: boolean;
  url?: string | null;
  heat_limitations?: HeatLimitation[] | null;
};

/** GET /v1/location/<pk>/heat-limitations/: the location's plans and the
 * target plan's areas - the payload the copy picks from. */
type HeatLimitationSource = {
  location_id?: number;
  lageplan_id?: number | null;
  plans?: HeatLimitationSourcePlan[];
  heat_limitations?: HeatLimitation[] | null;
};

/** The copyable areas of one plan: its own list, falling back to the
 * response's target list (a plan without one). Areas too small to store are
 * left out, like the backend does. */
const planAreas = (source: HeatLimitationSource | null, planId: number | null): HeatLimitation[] => {
  if (!source) {
    return [];
  }
  const plan = (source.plans ?? []).find((entry) => entry.id === planId);
  const listed =
    plan?.heat_limitations ?? (planId == null || planId === source.lageplan_id ? source.heat_limitations : null);
  return (listed ?? []).filter(isComplete);
};

/** The shown source plan and its picked areas. */
const useAreaSelection = () => {
  const [planId, setPlanId] = useState<number | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  return {
    planId,
    selected,
    /** Shows plan `next` of `source` with all its areas picked. */
    showPlan: (source: HeatLimitationSource | null, next: number | null) => {
      setPlanId(next);
      setSelected(planAreas(source, next).map((area) => area.id));
    },
    toggle: (id: string, checked: boolean) =>
      setSelected((current) =>
        checked
          ? current.includes(id)
            ? current
            : [...current, id]
          : current.filter((entry) => entry !== id),
      ),
  };
};

/**
 * The source of HeatLimitationCopyPicker: the picked project, its plans
 * (GET /v1/location/<pk>/heat-limitations/), the shown plan and the picked
 * areas - all preselected.
 */
export const useHeatLimitationCopySource = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [sourceId, setSourceId] = useState<number | null>(null);
  const [source, setSource] = useState<HeatLimitationSource | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const { planId, selected, showPlan, toggle } = useAreaSelection();
  // Answers of an older source selection are dropped.
  const requestRef = useRef(0);

  const selectSource = (location: PickableLocation | null) => {
    const request = ++requestRef.current;
    const locationId = location?.id ?? null;
    setSourceId(locationId);
    setSource(null);
    showPlan(null, null);
    setSourceLoading(locationId != null);
    if (locationId == null) {
      return;
    }
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${locationId}/heat-limitations/`,
      (response) => {
        if (request === requestRef.current) {
          const data = (response?.data ?? null) as HeatLimitationSource | null;
          setSource(data);
          showPlan(data, data?.lageplan_id ?? data?.plans?.[0]?.id ?? null);
          setSourceLoading(false);
        }
      },
      (error) => {
        if (request === requestRef.current) {
          showRequestError(enqueueSnackbar, t('heat_limit_copy_load_failed'), error);
          setSourceLoading(false);
        }
      },
    );
  };

  const areas = planAreas(source, planId);
  return {
    sourceId,
    source,
    sourceLoading,
    sourcePlans: source?.plans ?? [],
    planId,
    areas,
    selected,
    chosen: areas.filter((area) => selected.includes(area.id)),
    selectSource,
    selectPlan: (next: number | null) => showPlan(source, next),
    toggle,
  };
};
