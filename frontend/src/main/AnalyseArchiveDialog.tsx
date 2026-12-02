import { Form, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { formatDate } from './dateFormat';
import type { ProfileRange } from './NoiseProfilePanel';

export type ArchiveDialogState = {
  allDevices: boolean;
  archive: boolean;
};

type ChoiceProps = {
  archiveDialog: ArchiveDialogState;
  onArchiveDialogChange: (state: ArchiveDialogState | null) => void;
};

/** Archive the shown device's measurements, or all devices' of the location. */
const ArchiveScopeChoice = ({
  archiveDialog,
  onArchiveDialogChange,
  shownDevice,
  shownDeviceName,
}: ChoiceProps & {
  shownDevice: number | null;
  shownDeviceName: string | null;
}) => {
  const { t } = useTranslation();
  return (
    <div>
      {shownDevice != null && (
        <Form.Check
          type="radio"
          id="analyse-archive-device"
          data-testid="analyse-archive-scope-device"
          name="analyse-archive-scope"
          label={t('analyse_archive_scope_device', {
            device: shownDeviceName ?? shownDevice,
          })}
          checked={!archiveDialog.allDevices}
          onChange={() =>
            onArchiveDialogChange({
              ...archiveDialog,
              allDevices: false,
            })
          }
        />
      )}
      <Form.Check
        type="radio"
        id="analyse-archive-all"
        data-testid="analyse-archive-scope-all"
        name="analyse-archive-scope"
        label={t('analyse_archive_scope_all')}
        checked={archiveDialog.allDevices || shownDevice == null}
        onChange={() =>
          onArchiveDialogChange({
            ...archiveDialog,
            allDevices: true,
          })
        }
      />
    </div>
  );
};

/** Archive the span's measurements, or restore archived ones. */
const ArchiveActionChoice = ({
  archiveDialog,
  onArchiveDialogChange,
}: ChoiceProps) => {
  const { t } = useTranslation();
  return (
    <div>
      <Form.Check
        type="radio"
        id="analyse-archive-archive"
        data-testid="analyse-archive-action-archive"
        name="analyse-archive-action"
        label={t('analyse_archive_action_archive')}
        checked={archiveDialog.archive}
        onChange={() =>
          onArchiveDialogChange({
            ...archiveDialog,
            archive: true,
          })
        }
      />
      <Form.Check
        type="radio"
        id="analyse-archive-restore"
        data-testid="analyse-archive-action-restore"
        name="analyse-archive-action"
        label={t('analyse_archive_action_restore')}
        checked={!archiveDialog.archive}
        onChange={() =>
          onArchiveDialogChange({
            ...archiveDialog,
            archive: false,
          })
        }
      />
    </div>
  );
};

type ArchiveDialogProps = {
  archiveDialog: ArchiveDialogState | null;
  onArchiveDialogChange: (state: ArchiveDialogState | null) => void;
  profileRange: ProfileRange | null;
  archiveCounts: { total: number; archived: number } | null;
  shownDevice: number | null;
  shownDeviceName: string | null;
  archiving: boolean;
  onApplyArchive: () => void;
};

/** The span's measurements - how many there are and what archiving does. */
const ArchiveDialogBody = ({
  archiveDialog,
  profileRange,
  archiveCounts,
  ...choice
}: Omit<ArchiveDialogProps, 'archiving' | 'onApplyArchive'> & {
  archiveDialog: ArchiveDialogState;
  profileRange: ProfileRange;
}) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-column gap-2">
      <div data-testid="analyse-archive-span">
        {t('analyse_archive_span', {
          from: formatDate(profileRange.from),
          to: formatDate(profileRange.to),
        })}
      </div>
      <ArchiveScopeChoice archiveDialog={archiveDialog} {...choice} />
      <ArchiveActionChoice
        archiveDialog={archiveDialog}
        onArchiveDialogChange={choice.onArchiveDialogChange}
      />
      <div
        className="fw-semibold analyse-archive-counts"
        data-testid="analyse-archive-counts"
      >
        {archiveCounts ? (
          t('analyse_archive_counts', {
            total: archiveCounts.total,
            archived: archiveCounts.archived,
          })
        ) : (
          <Spinner size="sm" animation="border" className="text-muted" />
        )}
      </div>
      <div data-testid="analyse-archive-effect">
        {t(
          archiveDialog.archive
            ? 'analyse_archive_effect_archive'
            : 'analyse_archive_effect_restore',
        )}
      </div>
    </div>
  );
};

/** Archiving (or restoring) the measurements of the span picked for a profile. */
const AnalyseArchiveDialog = ({
  archiving,
  onApplyArchive,
  ...body
}: ArchiveDialogProps) => {
  const { t } = useTranslation();
  const { archiveDialog, profileRange, onArchiveDialogChange } = body;
  return (
    <ConfirmDialog
      testId="analyse-archive-dialog"
      show={archiveDialog !== null && profileRange !== null}
      title={t('analyse_archive')}
      message={
        archiveDialog && profileRange ? (
          <ArchiveDialogBody
            {...body}
            archiveDialog={archiveDialog}
            profileRange={profileRange}
          />
        ) : null
      }
      confirmLabel={
        archiveDialog?.archive === false
          ? t('analyse_archive_restore')
          : t('analyse_archive_confirm')
      }
      cancelLabel={t('location_edit_cancel')}
      danger={archiveDialog?.archive !== false}
      confirming={archiving}
      onCancel={() => onArchiveDialogChange(null)}
      onConfirm={onApplyArchive}
    />
  );
};

export default AnalyseArchiveDialog;
