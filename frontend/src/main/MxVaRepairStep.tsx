import { Spinner } from 'react-bootstrap';
import PillButton from '../components/ui/kit/PillButton';
import { mxFieldsOf } from '../components/device/mxFields';
import type { HeatLimitation } from '../components/device/sensorHeatmapTypes';
import { type MxVaRepairResult, nothingToRepair, repairSummary, sensorList } from './mxVaRepair';
import { useMxVaRepair } from './useMxVaRepair';
import './MxVaRepairStep.css';

/**
 * The smartex® mx-va Auto-Repair (step 5 of the Lageplan wizard): the plan
 * PDF's sensors ("mx NN" boxes) and their measuring fields are read on the
 * upload (step 2, backend helper/mx_va_plan.py) and stored with the plan.
 * "Check" compares every sensor's measure point with its field; "Repair"
 * puts the points off their field back onto their box (else a free spot of
 * the field) and creates the missing ones (measure_points/mx_va/repair).
 */

/** A button's label and spinner while its request runs. */
const runningProps = (running: boolean, label: string, runningLabel: string) => ({
  label: running ? runningLabel : label,
  icon: running ? <Spinner size="sm" animation="border" /> : undefined,
});

/** What the last check or repair found, sensor by sensor. */
const RepairResult = ({ result }: { result: MxVaRepairResult }) => (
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
);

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
  const { result, busy, error, run } = useMxVaRepair(locationId, plan, onStored);
  const fields = mxFieldsOf(plan?.heat_limitations);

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

  const blocked = busy !== null || locationId === null;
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
          {...runningProps(busy === 'check', 'Check', 'Checking…')}
          onClick={() => run(false)}
          disabled={blocked}
          testId="mx-va-repair-check"
        />
        <PillButton
          variant="accent"
          {...runningProps(busy === 'repair', 'Repair', 'Repairing…')}
          onClick={() => run(true)}
          disabled={!canEdit || blocked || nothingToRepair(result)}
          title={canEdit ? undefined : 'The repair needs the permission to edit devices.'}
          testId="mx-va-repair-apply"
        />
      </div>
      {error && (
        <div className="lageplan-notice lageplan-notice--danger" data-testid="mx-va-repair-error">
          {error}
        </div>
      )}
      {result && <RepairResult result={result} />}
    </div>
  );
};

export default MxVaRepairStep;
