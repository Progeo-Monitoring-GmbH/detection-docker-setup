import { useMemo, useState } from 'react';
import { enqueueSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { type BandProposal, bandsToStore, countByStatus, editedRows, type FractionFrame } from './dmTransferBands';
import { requestReason } from './lageplanWizardUtils';
import { useImageSize, usePlanImage } from './planImage';
import { useBandEdit } from './useBandEdit';

/** The answer of measure_points/dm_transfer: the proposals, and the plan's
 * frame to turn edited bands into nx/ny. */
type Detection = { plan: number; proposals: BandProposal[]; frame: FractionFrame | null };

type Options = {
  locationId: number | null;
  plan: { id: number; url?: string | null } | null;
  onStored: () => void;
};

/** The dm-Transfer step's state: detect the band ends, edit them over the plan and store the chosen ones. */
export const useDmTransfer = ({ locationId, plan, onStored }: Options) => {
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
  const shown = detection?.plan === planId ? detection : null;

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

  return {
    shown,
    rows,
    toStore,
    counts,
    editor,
    src,
    size,
    detecting,
    storing,
    error,
    includeShared,
    setIncludeShared,
    replaceExisting,
    setReplaceExisting,
    detect,
    store,
  };
};

export type DmTransfer = ReturnType<typeof useDmTransfer>;
