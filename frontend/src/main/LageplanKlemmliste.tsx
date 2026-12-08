import { FileEarmarkSpreadsheet } from 'react-bootstrap-icons';
import { useSnackbar } from 'notistack';
import type { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import CadUploadDropbox, { CadJobView } from '../components/form/CadUploadDropbox';
import type { CadImportJob } from '../components/form/useCadImportJob';
import KlemmlisteDocuments from './KlemmlisteDocuments';
import KlemmlisteResult from './KlemmlisteResult';
import { type Device, STATUS_URL } from './klemmlisteModel';
import SensorMappingPanel from './SensorMappingPanel';
import { useKlemmlisteApply } from './useKlemmlisteApply';
import { useMeaDocuments } from './useMeaDocuments';
import './LageplanKlemmliste.css';

// The model lives in klemmlisteModel.ts; withJob stays importable from here.
export { withJob } from './klemmlisteModel';

type Auth = ReturnType<typeof useAuth>;

/**
 * Lageplan wizard, step 7: the location's MEA documents and drawings
 * (Zeichnungen (Verlegplan)) from Airtable (staff - CAD plans, Router_Daten.txt
 * and every PDF, a recognised Klemmliste first, each downloadable; any MEA PDF
 * can be read as Klemmliste; a link opens the project in Airtable) and the
 * Klemmliste: read by progeo-cad_factory (uploaded or straight from Airtable),
 * its sensor names - position (MUX - 1) * 16 + PIN - previewed against the
 * measure points and written onto them, every point on its device.
 * Several lists at once (one per measuring unit, "MEA 1" ... "MEA 6"): each
 * read list is added, the backend takes each as one unit on one device - in
 * the order of the devices' first sensor numbers, changeable per list.
 * The documents can come from another Airtable project ("Project number"):
 * a merged project needs the Klemmlisten of the projects its devices come
 * from - the names still go onto the selected location's points.
 */
const LageplanKlemmliste = ({
  auth,
  locationId,
  devices,
  staff,
  airtable,
  onNamesApplied,
}: {
  auth: Auth;
  /** The selected location's project id (measure_points' location_id). */
  locationId: number;
  devices: Device[];
  /** Airtable is staff only. */
  staff: boolean;
  /** Airtable is configured on the server (useAirtableEnabled) - else no MEA documents. */
  airtable: boolean;
  /** Names were written: the wizard reloads its measure points. */
  onNamesApplied: () => void;
}) => {
  const { enqueueSnackbar } = useSnackbar();
  const withMea = staff && airtable;
  const meaDocuments = useMeaDocuments(auth, locationId, withMea);
  const klemmliste = useKlemmlisteApply(auth, locationId, onNamesApplied);
  const { airtableJobs } = meaDocuments;

  const airtableJobFinished = (finished: CadImportJob) => {
    if (finished.status === 'failed') {
      enqueueSnackbar(`The Klemmliste could not be read: ${finished.error || 'unknown error'}`, {
        variant: 'error',
      });
    }
    klemmliste.jobFinished(finished, finished.result);
  };

  return (
    <div className="lageplan-klemmliste" data-testid="lageplan-wizard-klemmliste">
      {withMea && <KlemmlisteDocuments state={meaDocuments} locationId={locationId} />}

      <div className="lageplan-klemmliste-section">
        <div className="lageplan-klemmliste-section-head">
          <span className="lageplan-klemmliste-section-title">
            <FileEarmarkSpreadsheet size={14} className="me-1" />
            Klemmliste: sensor names
          </span>
        </div>
        <div className="lageplan-klemmliste-note">
          The columns Sensor, MUX Karte and PIN name every measure point: position (MUX - 1) × 16 + PIN is
          its sensor number. Several Klemmlisten (one per measuring unit) are applied together - each read list is
          added. Nothing is written before you apply it.
        </div>
        <CadUploadDropbox
          auth={auth}
          url={`${STATUS_URL}/klemmliste/`}
          accept="pdf"
          testId="lageplan-wizard-klemmliste-upload"
          maxSizeMB={50}
          hint="Drop one or more Klemmliste PDFs here, or click to choose"
          instantFileUpload={true}
          withPreview={false}
          payload={{ location_id: locationId }}
          callBackProcessing={(result: unknown, finished?: CadImportJob) => klemmliste.jobFinished(finished, result)}
        />
        {airtableJobs.map((airtableJob) => (
          <CadJobView
            key={airtableJob.id}
            auth={auth}
            jobId={airtableJob.id}
            name={airtableJob.name}
            compact={airtableJobs.length > 1}
            onFinished={airtableJobFinished}
            testId="lageplan-wizard-klemmliste-airtable-job"
          />
        ))}

        {klemmliste.jobs.length > 0 && <KlemmlisteResult state={klemmliste} devices={devices} />}
      </div>
      <SensorMappingPanel
        auth={auth}
        locationId={locationId}
        devices={devices.map((device) => ({ id: device.id, label: device.label }))}
        staff={staff}
        revision={klemmliste.mappingRevision}
      />
    </div>
  );
};

export default LageplanKlemmliste;
