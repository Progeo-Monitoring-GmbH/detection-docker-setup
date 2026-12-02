import { Spinner } from 'react-bootstrap';
import { Archive } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import AnalyseArchiveDialog, {
  type ArchiveDialogState,
} from './AnalyseArchiveDialog';
import type { ProfileRange } from './NoiseProfilePanel';

export type { ArchiveDialogState } from './AnalyseArchiveDialog';

type AnalyseActionsProps = {
  offerNoiseProfiles: boolean;
  exportMessage: string | null;
  exportingPdf: boolean;
  onExportCsv: () => void;
  onExportRawCsv: () => void;
  onExportPdf: () => void;
  onOpenArchive: () => void;
  profileRange: ProfileRange | null;
  confirmDisable: boolean;
  onConfirmDisableChange: (show: boolean) => void;
  selectedEnabled: number[];
  switchingSensors: boolean;
  onSwitchSensors: (disabled: boolean) => void;
  archiveDialog: ArchiveDialogState | null;
  onArchiveDialogChange: (state: ArchiveDialogState | null) => void;
  archiveCounts: { total: number; archived: number } | null;
  shownDevice: number | null;
  shownDeviceName: string | null;
  archiving: boolean;
  onApplyArchive: () => void;
};

type ToolbarProps = Pick<
  AnalyseActionsProps,
  | 'offerNoiseProfiles'
  | 'exportMessage'
  | 'exportingPdf'
  | 'onExportCsv'
  | 'onExportRawCsv'
  | 'onExportPdf'
  | 'onOpenArchive'
  | 'profileRange'
>;

/** The exports and - leak staff only - the raw export and the archive. */
const AnalyseToolbar = ({
  offerNoiseProfiles,
  exportMessage,
  exportingPdf,
  onExportCsv,
  onExportRawCsv,
  onExportPdf,
  onOpenArchive,
  profileRange,
}: ToolbarProps) => {
  const { t } = useTranslation();
  return (
    <div
      className="d-flex flex-wrap align-items-center gap-3"
      data-testid="analyse-toolbar"
    >
      <button
        type="button"
        className="btn btn-outline-secondary btn-sm"
        onClick={onExportCsv}
        data-testid="analyse-export-csv"
      >
        {t('analyse_export_csv')}
      </button>
      {offerNoiseProfiles && (
        <button
          type="button"
          className="btn btn-outline-secondary btn-sm"
          title={t('analyse_export_csv_raw_hint')}
          data-testid="analyse-export-csv-raw"
          onClick={onExportRawCsv}
        >
          {t('analyse_export_csv_raw')}
        </button>
      )}
      <PdfExportButton exporting={exportingPdf} onExport={onExportPdf} />
      {offerNoiseProfiles && (
        <ArchiveButton profileRange={profileRange} onOpen={onOpenArchive} />
      )}
      {exportMessage && (
        <span
          className="text-success small"
          data-testid="analyse-export-message"
        >
          {exportMessage}
        </span>
      )}
    </div>
  );
};

/** The PDF export - with a spinner while the PDF is made. */
const PdfExportButton = ({
  exporting,
  onExport,
}: {
  exporting: boolean;
  onExport: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="btn btn-outline-secondary btn-sm"
      onClick={onExport}
      disabled={exporting}
      data-testid="analyse-export-pdf"
    >
      {exporting && <Spinner size="sm" animation="border" className="me-2" />}
      {t('analyse_export_pdf')}
    </button>
  );
};

/** Opens the archive dialog - once a span is picked. */
const ArchiveButton = ({
  profileRange,
  onOpen,
}: {
  profileRange: ProfileRange | null;
  onOpen: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1"
      title={
        profileRange
          ? t('analyse_archive_hint')
          : t('analyse_archive_pick_span')
      }
      disabled={!profileRange}
      onClick={onOpen}
      data-testid="analyse-archive"
    >
      <Archive size={13} aria-hidden="true" />
      {t('analyse_archive')}
    </button>
  );
};

/** Asks before the selected sensors are switched off. */
const SensorDisableDialog = ({
  confirmDisable,
  onConfirmDisableChange,
  selectedEnabled,
  switchingSensors,
  onSwitchSensors,
}: Pick<
  AnalyseActionsProps,
  | 'confirmDisable'
  | 'onConfirmDisableChange'
  | 'selectedEnabled'
  | 'switchingSensors'
  | 'onSwitchSensors'
>) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      testId="analyse-sensor-disable-dialog"
      show={confirmDisable}
      title={t('analyse_sensors_disable_confirm_title')}
      message={t('analyse_sensors_disable_confirm', {
        count: selectedEnabled.length,
        sensors: selectedEnabled.map((pair) => pair + 1).join(', '),
      })}
      confirmLabel={t('analyse_sensors_disable_confirm_button')}
      cancelLabel={t('heat_limit_cancel')}
      onConfirm={() => onSwitchSensors(true)}
      onCancel={() => onConfirmDisableChange(false)}
      confirming={switchingSensors}
      danger
    />
  );
};

/** The Analyse page's toolbar with its dialogs: switching sensors off and the archive. */
const AnalyseActions = (props: AnalyseActionsProps) => (
  <>
    <AnalyseToolbar {...props} />
    <SensorDisableDialog {...props} />
    <AnalyseArchiveDialog {...props} />
  </>
);

export default AnalyseActions;
