import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import BoldTrans from '../ui/kit/BoldTrans';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import PillButton from '../ui/kit/PillButton';
import { childTestId, repeatedTestId } from '../../testIds';
import type { FirmwareBundle, UpdateState } from './useFirmwareUpdate';

const bundleLabel = (bundle: FirmwareBundle) =>
  `${bundle.id}${bundle.latest_in.length ? ` (${bundle.latest_in.join(', ')})` : ''}`;

/** The step of the update that runs (or ran last). */
export const FirmwareUpdateState = ({ update, testId }: { update: UpdateState; testId: string }) => {
  const { t } = useTranslation();
  return (
    <div
      className={
        update.status === 'failed' || update.status === 'timeout'
          ? 'device-firmware-state device-firmware-state--failed'
          : 'device-firmware-state'
      }
      data-testid={childTestId(testId, 'state')}
    >
      <strong>{t(`device_firmware_phase_${update.phase}`)}</strong>
      {' · '}
      {t('device_firmware_step', { from: update.from ?? '?', to: update.to ?? '?' })}
      {update.target && update.target !== update.to
        ? ` · ${t('device_firmware_target_note', { target: update.target })}`
        : ''}
      {' · '}
      {t(`device_commands_status_${update.status}`)}
      {update.error ? ` - ${update.error}` : ''}
    </div>
  );
};

type TargetProps = {
  remote: FirmwareBundle[];
  target: string;
  busy: boolean;
  onSelect: (target: string) => void;
  onStart: () => void;
  testId: string;
};

/** The bundles it can be taken to remotely, and the start button. */
export const FirmwareTargetRow = ({ remote, target, busy, onSelect, onStart, testId }: TargetProps) => {
  const { t } = useTranslation();
  if (!remote.length) {
    return <div className="device-firmware-none" data-testid={childTestId(testId, 'none')}>{t('device_firmware_none')}</div>;
  }
  return (
    <div className="device-commands-row">
      <select
        aria-label={t('device_firmware_target')}
        value={target}
        onChange={(event) => onSelect(event.target.value)}
        className="device-commands-input"
        data-testid={childTestId(testId, 'target')}
      >
        {remote.map((bundle) => (
          <option key={bundle.id} value={bundle.id}>
            {bundleLabel(bundle)}
          </option>
        ))}
      </select>
      <PillButton
        variant="accent"
        icon={busy ? <Spinner animation="border" size="sm" /> : undefined}
        label={t('device_firmware_start')}
        disabled={busy || !target}
        onClick={onStart}
        testId={childTestId(testId, 'start')}
      />
    </div>
  );
};

/** The bundles it cannot be taken to remotely - with the reason. */
export const FirmwareOthers = ({ others, testId }: { others: FirmwareBundle[]; testId: string }) => {
  const { t } = useTranslation();
  return (
    <ul className="device-firmware-others" data-testid={childTestId(testId, 'others')}>
      {others.map((bundle) => (
        <li key={bundle.id} {...repeatedTestId(`${testId}-other`, bundle.id)}>
          {bundleLabel(bundle)} - {t('device_firmware_not_remote', { reason: bundle.reason ?? '' })}
        </li>
      ))}
    </ul>
  );
};

/** The section while the first answer is outstanding. */
export const FirmwareLoading = ({ testId }: { testId: string }) => {
  const { t } = useTranslation();
  return (
    <div data-testid={testId}>
      <div className="device-commands-section-title">{t('device_firmware_title')}</div>
      <Spinner animation="border" size="sm" data-testid={childTestId(testId, 'loading')} />
    </div>
  );
};

type StartDialogProps = {
  show: boolean;
  /** Named in the confirmation. */
  deviceName: string;
  current: string | null;
  target: string;
  onConfirm: () => void;
  onCancel: () => void;
  testId: string;
};

/** The confirmation before an update starts. */
export const FirmwareStartDialog = ({
  show,
  deviceName,
  current,
  target,
  onConfirm,
  onCancel,
  testId,
}: StartDialogProps) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      show={show}
      title={t('device_firmware_confirm_title')}
      message={
        <BoldTrans
          i18nKey="device_firmware_confirm"
          values={{ device: deviceName, current: current ?? '?', bundle: target }}
        />
      }
      confirmLabel={t('device_firmware_start')}
      cancelLabel={t('devices_cancel')}
      onConfirm={onConfirm}
      onCancel={onCancel}
      testId={childTestId(testId, 'start-dialog')}
    />
  );
};
