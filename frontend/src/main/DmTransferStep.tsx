import { useMemo, useState } from 'react';
import { Form, Spinner } from 'react-bootstrap';
import { enqueueSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import PillButton from '../components/ui/kit/PillButton';
import DmTransferEditor from './DmTransferEditor';
import {
  type BandProposal,
  bandsToStore,
  countByStatus,
  editedRows,
  type FractionFrame,
  STATUS_LABELS,
  STATUSES,
} from './dmTransferBands';
import { requestReason } from './lageplanWizardUtils';
import { useImageSize, usePlanImage } from './planImage';
import { useBandEdit } from './useBandEdit';
import './DmTransferStep.css';

/**
 * "dm-Transfer" (optional step of the Lageplan wizard): the band ends of
 * smartex dm sensors read from the orange lines of the plan
 * (backend helper/dm_transfer.py). "Detect bands" follows the band each
 * measure point lies on and shows the proposals over the plan, where they
 * can be corrected (DmTransferEditor); "Store" saves the chosen ones
 * (nx/ny -> nx_end/ny_end).
 */

/** The answer of measure_points/dm_transfer: the proposals, and the plan's
 * frame to turn edited bands into nx/ny. */
type Detection = { plan: number; proposals: BandProposal[]; frame: FractionFrame | null };

/** The plan's image and its size - the editor waits for both. */
const PlanLoading = () => (
  <div className="dm-transfer-canvas dm-transfer-canvas--loading">
    <Spinner animation="border" size="sm" />
  </div>
);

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
  const auth = useAuth();
  const [detection, setDetection] = useState<Detection | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [storing, setStoring] = useState(false);
  const [error, setError] = useState('');
  const [includeShared, setIncludeShared] = useState(true);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const editor = useBandEdit();
  const src = usePlanImage(detection ? plan?.url : null);
  const size = useImageSize(src);

  // Another plan: the proposals were for the old one.
  const planId = plan?.id ?? null;
  const shown = detection && detection.plan === planId ? detection : null;

  const rows = useMemo(
    () => (shown ? editedRows(shown.proposals, editor.edit, shown.frame, size) : []),
    [shown, editor.edit, size],
  );
  const toStore = useMemo(
    () => bandsToStore(rows, { includeShared, replaceExisting }),
    [rows, includeShared, replaceExisting],
  );
  const counts = useMemo(() => countByStatus(rows), [rows]);

  const detect = () => {
    if (locationId === null || planId === null) {
      return;
    }
    setDetecting(true);
    setError('');
    void axiosConfig.perform_post(
      auth,
      '/v1/status/measure_points/dm_transfer/',
      { location_id: locationId, lageplan_id: planId },
      (response) => {
        const proposals = (response?.data?.proposals ?? []) as BandProposal[];
        setDetection({ plan: planId, proposals, frame: (response?.data?.frame ?? null) as FractionFrame | null });
        editor.reset(proposals);
        setDetecting(false);
      },
      (requestError) => {
        setError(`Could not detect the bands: ${requestReason(requestError)}`);
        setDetecting(false);
      },
    );
  };

  const store = () => {
    if (locationId === null || planId === null || !toStore.length) {
      return;
    }
    setStoring(true);
    setError('');
    void axiosConfig.perform_post(
      auth,
      '/v1/status/measure_points/dm_transfer/apply/',
      {
        location_id: locationId,
        lageplan_id: planId,
        points: toStore.map(({ id, nx, ny, nx_end, ny_end }) => ({ id, nx, ny, nx_end, ny_end })),
      },
      (response) => {
        const stored = Number(response?.data?.stored ?? toStore.length);
        enqueueSnackbar(`${stored} band(s) stored.`, { variant: 'success' });
        setStoring(false);
        setDetection(null);
        onStored();
      },
      (requestError) => {
        setError(`Could not store the bands: ${requestReason(requestError)}`);
        setStoring(false);
      },
    );
  };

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
        <PillButton
          label={detecting ? 'Detecting…' : 'Detect bands'}
          icon={detecting ? <Spinner size="sm" animation="border" /> : undefined}
          onClick={detect}
          disabled={detecting || !pointCount || locationId === null}
          title={shown && editor.edit.edited.length ? 'Detects anew - the edits are lost' : undefined}
          testId="dm-transfer-detect"
        />
      </div>
      {error && (
        <div className="lageplan-notice lageplan-notice--danger" data-testid="dm-transfer-error">
          {error}
        </div>
      )}

      {shown && (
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
        </>
      )}
    </div>
  );
};

export default DmTransferStep;
