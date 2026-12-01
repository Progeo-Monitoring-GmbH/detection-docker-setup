import { useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { enqueueSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import PillButton from '../components/ui/kit/PillButton';
import { mxFieldsOf } from '../components/device/mxFields';
import type { HeatLimitation } from '../components/device/sensorHeatmapTypes';
import { requestReason } from './lageplanWizardUtils';
import './MxVaRepairStep.css';

/**
 * The smartex® mx-va Auto-Repair (step 5 of the Lageplan wizard): the plan
 * PDF's sensors ("mx NN" boxes) and their measuring fields are read on the
 * upload (step 2, backend helper/mx_va_plan.py) and stored with the plan.
 * "Check" compares every sensor's measure point with its field; "Repair"
 * puts the points off their field back onto their box (else a free spot of
 * the field) and creates the missing ones (measure_points/mx_va/repair).
 */

export type MxVaRepairResult = {
  fields: number;
  sensors: number;
  /** Sensor numbers: on their field / moved back (or to move) / created (or to create). */
  ok: number[];
  moved: number[];
  created: number[];
  applied: boolean;
};

/** "mx 01, mx 07" - at most `limit` numbers, the rest as "…". */
export const sensorList = (numbers: number[], limit = 12) =>
  numbers.length
    ? numbers
        .slice(0, limit)
        .map((number) => `mx ${String(number).padStart(2, '0')}`)
        .join(', ') + (numbers.length > limit ? ', …' : '')
    : '–';

/** What a check found - and whether a repair has anything to do. */
export const repairSummary = (result: MxVaRepairResult) => {
  const pending = result.moved.length + result.created.length;
  if (result.applied) {
    return `${result.moved.length} sensor(s) moved back onto their field, ${result.created.length} created.`;
  }
  return pending
    ? `${pending} of ${result.sensors} sensor(s) need a repair.`
    : `All ${result.sensors} sensor(s) lie on their field.`;
};

const MxVaRepairStep = ({
  locationId,
  plan,
  canEdit,
  onStored,
}: {
  /** The location's project id (the measure_points endpoints' location_id). */
  locationId: number | null;
  plan: { id: number; url?: string | null; heat_limitations?: HeatLimitation[] | null } | null;
  canEdit: boolean;
  onStored: () => void;
}) => {
  const auth = useAuth();
  const [result, setResult] = useState<MxVaRepairResult | null>(null);
  const [busy, setBusy] = useState<'check' | 'repair' | null>(null);
  const [error, setError] = useState('');
  const fields = mxFieldsOf(plan?.heat_limitations);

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

  if (!plan?.url) {
    return (
      <div className="lageplan-notice lageplan-notice--warning" data-testid="mx-va-repair-needs-plan">
        Select or add a Lageplan in step 2 first.
      </div>
    );
  }
  if (!fields.length) {
    return (
      <div className="lageplan-notice lageplan-notice--warning" data-testid="mx-va-repair-no-fields">
        This Lageplan has no measuring fields. Upload the mx-va plan PDF in step 2: its sensors (&quot;mx NN&quot;)
        and their green fields are read from it and placed on the new plan.
      </div>
    );
  }

  const pending = result && !result.applied ? result.moved.length + result.created.length : 0;
  return (
    <div className="mx-va-repair" data-testid="mx-va-repair">
      <div className="lageplan-muted">
        Every mx-va sensor belongs on its measuring field. The check finds the measure points lying off their field
        (another plan, a changed alignment, dragged away) and the missing ones; the repair puts them back onto their
        box from the plan PDF and creates the missing points.
      </div>
      <div className="mx-va-repair-actions">
        <span className="lageplan-muted" data-testid="mx-va-repair-fields">
          <strong>{fields.length}</strong> field(s) with{' '}
          <strong>{fields.reduce((count, field) => count + field.sensors.length, 0)}</strong> sensor(s) on this plan
        </span>
        <PillButton
          label={busy === 'check' ? 'Checking…' : 'Check'}
          icon={busy === 'check' ? <Spinner size="sm" animation="border" /> : undefined}
          onClick={() => run(false)}
          disabled={busy !== null || locationId === null}
          testId="mx-va-repair-check"
        />
        <PillButton
          variant="accent"
          label={busy === 'repair' ? 'Repairing…' : 'Repair'}
          icon={busy === 'repair' ? <Spinner size="sm" animation="border" /> : undefined}
          onClick={() => run(true)}
          disabled={!canEdit || busy !== null || locationId === null || (result !== null && !result.applied && !pending)}
          title={canEdit ? undefined : 'The repair needs the permission to edit devices.'}
          testId="mx-va-repair-apply"
        />
      </div>
      {error && (
        <div className="lageplan-notice lageplan-notice--danger" data-testid="mx-va-repair-error">
          {error}
        </div>
      )}
      {result && (
        <div className="mx-va-repair-result" data-testid="mx-va-repair-result">
          <div>
            <strong>{repairSummary(result)}</strong>
          </div>
          <dl className="mx-va-repair-list">
            <dt>On their field</dt>
            <dd data-testid="mx-va-repair-ok">
              <strong>{result.ok.length}</strong>
            </dd>
            <dt>{result.applied ? 'Moved back' : 'Off their field'}</dt>
            <dd data-testid="mx-va-repair-moved">
              <strong>{sensorList(result.moved)}</strong>
            </dd>
            <dt>{result.applied ? 'Created' : 'Missing'}</dt>
            <dd data-testid="mx-va-repair-created">
              <strong>{sensorList(result.created)}</strong>
            </dd>
          </dl>
        </div>
      )}
    </div>
  );
};

export default MxVaRepairStep;
