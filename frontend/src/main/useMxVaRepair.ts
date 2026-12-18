import { useState } from 'react';
import { enqueueSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { type MxVaRepairResult, repairSummary } from './mxVaRepair';
import { requestReason } from './lageplanWizardUtils';

/** Check (or repair: `apply`) the plan's mx-va measure points against their fields. */
export const useMxVaRepair = (locationId: number | null, plan: { id: number } | null, onStored: () => void) => {
  const auth = useAuth();
  const [result, setResult] = useState<MxVaRepairResult | null>(null);
  const [busy, setBusy] = useState<'check' | 'repair' | null>(null);
  const [error, setError] = useState('');

  const run = (apply: boolean) => {
    if (locationId === null || !plan) {
      return;
    }
    setBusy(apply ? 'repair' : 'check');
    setError('');
    void axiosConfig.perform_post(
      auth,
      '/v1/status/measure_points/mx_va/repair/',
      { location_id: locationId, lageplan_id: plan.id, apply },
      (response) => {
        const answer = response?.data as MxVaRepairResult;
        setResult(answer);
        setBusy(null);
        if (apply) {
          enqueueSnackbar(`Auto-Repair: ${repairSummary(answer)}`, { variant: 'success' });
          onStored();
        }
      },
      (requestError) => {
        setError(`The Auto-Repair failed: ${requestReason(requestError)}`);
        setBusy(null);
      },
    );
  };

  return { result, busy, error, run };
};
