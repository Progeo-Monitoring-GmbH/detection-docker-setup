import { Form, Spinner } from 'react-bootstrap';
import PillButton from '../components/ui/kit/PillButton';
import DmTransferEditor from './DmTransferEditor';
import { STATUS_LABELS, STATUSES } from './dmTransferBands';
import { type DmTransfer, useDmTransfer } from './useDmTransfer';
import './DmTransferStep.css';

/**
 * "dm-Transfer" (optional step of the Lageplan wizard): the band ends of
 * smartex dm sensors read from the orange lines of the plan
 * (backend helper/dm_transfer.py). "Detect bands" follows the band each
 * measure point lies on and shows the proposals over the plan, where they
 * can be corrected (DmTransferEditor); "Store" saves the chosen ones
 * (nx/ny -> nx_end/ny_end).
 */

type Shown = NonNullable<DmTransfer['shown']>;

/** The plan's image and its size - the editor waits for both. */
const PlanLoading = () => (
  <div className="dm-transfer-canvas dm-transfer-canvas--loading">
    <Spinner animation="border" size="sm" />
  </div>
);

/** "Detect bands" - warns that detecting anew loses the edits. */
const DetectButton = ({ transfer, disabled }: { transfer: DmTransfer; disabled: boolean }) => {
  const { detecting, shown, editor, detect } = transfer;
  return (
    <PillButton
      label={detecting ? 'Detecting…' : 'Detect bands'}
      icon={detecting ? <Spinner size="sm" animation="border" /> : undefined}
      onClick={detect}
      disabled={detecting || disabled}
      title={shown && editor.edit.edited.length ? 'Detects anew - the edits are lost' : undefined}
      testId="dm-transfer-detect"
    />
  );
};

/** The two store switches and "Store n band(s)". */
const StoreActions = ({ transfer, canEdit }: { transfer: DmTransfer; canEdit: boolean }) => {
  const { includeShared, setIncludeShared, replaceExisting, setReplaceExisting, storing, toStore, store } = transfer;
  return (
    <div className="dm-transfer-actions">
      <Form.Check
        id="dm-transfer-include-shared"
        type="switch"
        label="Store the bands split by guess"
        checked={includeShared}
        onChange={(event) => setIncludeShared(event.target.checked)}
        data-testid="dm-transfer-include-shared"
      />
      <Form.Check
        id="dm-transfer-replace"
        type="switch"
        label="Replace existing band ends"
        checked={replaceExisting}
        onChange={(event) => setReplaceExisting(event.target.checked)}
        data-testid="dm-transfer-replace"
      />
      <PillButton
        variant="accent"
        label={storing ? 'Storing…' : `Store ${toStore.length} band(s)`}
        onClick={store}
        disabled={!canEdit || storing || !toStore.length}
        title={
          canEdit
            ? 'Edited bands are always stored, the others as the switches say.'
            : 'Storing needs the permission to edit devices.'
        }
        testId="dm-transfer-store"
      />
    </div>
  );
};

/** The detected bands: counts by status, the editor over the plan and storing them. */
const DetectedBands = ({ transfer, shown, canEdit }: { transfer: DmTransfer; shown: Shown; canEdit: boolean }) => {
  const { counts, src, size, rows, editor } = transfer;
  return (
    <>
      <div className="dm-transfer-counts" data-testid="dm-transfer-counts">
        {STATUSES.filter((status) => counts[status] > 0).map((status) => (
          <span key={status} className={`dm-transfer-status dm-transfer-status--${status}`}>
            {STATUS_LABELS[status]}: {counts[status]}
          </span>
        ))}
      </div>
      {counts.shared > 0 && (
        <div className="lageplan-muted">
          Split by guess (dashed): two points lie on one continuous line - it was split between them. Check these on
          the plan.
        </div>
      )}
      {src && size ? (
        <DmTransferEditor
          src={src}
          size={size}
          proposals={shown.proposals}
          rows={rows}
          editor={editor}
          editable={canEdit && shown.frame !== null}
        />
      ) : (
        <PlanLoading />
      )}
      <StoreActions transfer={transfer} canEdit={canEdit} />
    </>
  );
};

const DmTransferStep = ({
  locationId,
  plan,
  pointCount,
  pointsWithEnd,
  canEdit,
  onStored,
}: {
  /** The location's project id (the measure_points endpoints' location_id). */
  locationId: number | null;
  plan: { id: number; url?: string | null } | null;
  /** Measure points on the plan, and how many of them are bands already. */
  pointCount: number;
  pointsWithEnd: number;
  canEdit: boolean;
  onStored: () => void;
}) => {
  const transfer = useDmTransfer({ locationId, plan, onStored });
  const { shown, error } = transfer;

  if (!plan?.url) {
    return (
      <div className="lageplan-notice lageplan-notice--warning" data-testid="dm-transfer-needs-plan">
        Select or add a Lageplan in step 2 first.
      </div>
    );
  }

  return (
    <div className="dm-transfer" data-testid="dm-transfer">
      <div className="lageplan-muted">
        Optional, for smartex dm plans whose sensors are points without their band end: follows the orange band each
        measure point lies on to both of its ends - the end nearer the point becomes the start. Uses the alignment saved
        in step 4, so the points must lie on their bands there. Bands the detection got wrong (old drawings) can be
        corrected on the plan before storing.
      </div>
      <div className="dm-transfer-actions">
        <span className="lageplan-muted" data-testid="dm-transfer-point-count">
          {pointCount} measure point(s) on this plan · {pointCount - pointsWithEnd} without band end
        </span>
        <DetectButton transfer={transfer} disabled={!pointCount || locationId === null} />
      </div>
      {error && (
        <div className="lageplan-notice lageplan-notice--danger" data-testid="dm-transfer-error">
          {error}
        </div>
      )}

      {shown && <DetectedBands transfer={transfer} shown={shown} canEdit={canEdit} />}
    </div>
  );
};

export default DmTransferStep;
