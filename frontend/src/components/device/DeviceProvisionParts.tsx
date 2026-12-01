import { Alert, Button, Form, Spinner } from 'react-bootstrap';
import { CheckCircle, Clipboard, Download, FileEarmarkCode, QrCode as QrCodeIcon } from 'react-bootstrap-icons';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { showErrorBar, showSuccessBar } from '../ui/Snackbar.jsx';
import { type ProvisionPreview, thresholdValid } from './deviceProvision';

/** The parts of "Gerät hinzufügen" (DeviceProvisionPanel) around its config cards. */

/** Preselected with the location's type - any other device can be added too. */
export const ProvisionModelSelect = ({
  value,
  options,
  locationModel,
  disabled,
  onChange,
}: {
  value: string;
  options: string[];
  locationModel: string;
  disabled: boolean;
  onChange: (model: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <Form.Group controlId="device-provision-model" className="device-provision-type">
      <Form.Label className="device-provision-type-label">{t('provision_device_type')}</Form.Label>
      <Form.Select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        data-testid="device-provision-model"
      >
        {options.map((model) => (
          <option key={model} value={model}>
            {model === locationModel ? t('provision_device_type_location', { model }) : model}
          </option>
        ))}
      </Form.Select>
      <Form.Text className="device-provision-type-hint">
        {t('provision_device_type_hint')}
      </Form.Text>
    </Form.Group>
  );
};

/** M5: the location's threshold beside the device's, and whether the device's is valid and matches it. */
export const ProvisionThresholdNotes = ({
  threshold,
  locationThreshold,
}: {
  threshold: string;
  locationThreshold: number | null;
}) => {
  const { t } = useTranslation();
  const invalid = !thresholdValid(threshold);
  const mismatch = !invalid && locationThreshold != null && Number(threshold) !== locationThreshold;
  return (
    <>
      {locationThreshold != null && (
        <div className="small text-muted mt-2" data-testid="device-provision-threshold-location">
          {t('provision_threshold_location', { value: locationThreshold })}
        </div>
      )}
      {invalid && (
        <Alert variant="danger" className="mt-2 mb-0 py-1 small" data-testid="device-provision-threshold-invalid">
          {t('provision_threshold_invalid')}
        </Alert>
      )}
      {mismatch && (
        <Alert variant="warning" className="mt-2 mb-0 py-1 small" data-testid="device-provision-threshold-mismatch">
          {t('provision_threshold_mismatch', { threshold, location: locationThreshold })}
        </Alert>
      )}
    </>
  );
};

/** The M5 config is a file (config.py) for its MicroPython firmware. */
const downloadConfig = (preview: ProvisionPreview) => {
  const url = URL.createObjectURL(new Blob([preview.config], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = preview.config_filename || 'config.py';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
};

const ButtonSpinner = () => <Spinner size="sm" animation="border" className="me-2" />;

/** Copy, show, download and QR code of a generated config - and "Confirm", which creates the device. */
const PreviewButtons = ({
  preview,
  loading,
  confirmed,
  showConfig,
  showConfigQr,
  onToggleConfig,
  onShowConfigQr,
  onConfirm,
}: {
  preview: ProvisionPreview;
  loading: boolean;
  confirmed: boolean;
  showConfig: boolean;
  showConfigQr: boolean;
  onToggleConfig: () => void;
  onShowConfigQr: () => void;
  onConfirm: () => void;
}) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const copyConfig = () => {
    navigator.clipboard
      .writeText(preview.config)
      .then(() => showSuccessBar(enqueueSnackbar, 'Config copied.'))
      .catch(() => showErrorBar(enqueueSnackbar, 'Could not copy the config.'));
  };
  return (
    <>
      <Button size="sm" variant="outline-secondary" onClick={copyConfig} data-testid="device-provision-copy">
        <Clipboard className="me-2" />
        Copy
      </Button>
      <Button
        size="sm"
        variant="outline-secondary"
        onClick={onToggleConfig}
        data-testid="device-provision-show-config"
      >
        <FileEarmarkCode className="me-2" />
        {t(showConfig ? 'provision_config_hide' : 'provision_config_show')}
      </Button>
      {preview.config_format === 'm5' && (
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={() => downloadConfig(preview)}
          data-testid="device-provision-download-config"
        >
          <Download className="me-2" />
          {t('provision_download_config')}
        </Button>
      )}
      {preview.config_qr && (
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={onShowConfigQr}
          disabled={showConfigQr}
          data-testid="device-provision-show-config-qr"
        >
          <QrCodeIcon className="me-2" />
          Generate QR-Code
        </Button>
      )}
      <Button size="sm" variant="success" onClick={onConfirm} disabled={loading || confirmed} data-testid="device-provision-confirm">
        {loading ? <ButtonSpinner /> : <CheckCircle className="me-2" />}
        Confirm
      </Button>
    </>
  );
};

/** Where the config stands: not generated, generated but not saved, or its device created. */
const ProvisionState = ({ preview, confirmed }: { preview: ProvisionPreview | null; confirmed: boolean }) => {
  const { t } = useTranslation();
  if (!preview) {
    return <span className="small text-muted">{t('provision_generate_hint')}</span>;
  }
  if (confirmed) {
    return (
      <span className="device-provision-ready small" data-testid="device-provision-ready">
        <CheckCircle className="me-1" />
        Device <code>{preview.device_hash}</code> is created and linked to its location - it is ready to
        send its data.
      </span>
    );
  }
  return (
    <span className="small text-muted" data-testid="device-provision-not-saved">Nothing is saved yet: the token only works once you confirm.</span>
  );
};

type ProvisionActionsProps = Omit<Parameters<typeof PreviewButtons>[0], 'preview'> & {
  preview: ProvisionPreview | null;
  generateDisabled: boolean;
  onGenerate: () => void;
};

/** "Generate config", then what can be done with the config, and where it stands. */
export const ProvisionActions = ({ preview, loading, confirmed, generateDisabled, onGenerate, ...buttons }: ProvisionActionsProps) => (
  <div className="d-flex flex-wrap align-items-center gap-2 mt-2">
    <Button
      size="sm"
      variant={preview ? 'outline-secondary' : 'primary'}
      onClick={onGenerate}
      disabled={generateDisabled}
      data-testid="device-provision-generate"
    >
      {loading && !preview ? <ButtonSpinner /> : <FileEarmarkCode className="me-2" />}
      Generate config
    </Button>
    {preview && <PreviewButtons preview={preview} loading={loading} confirmed={confirmed} {...buttons} />}
    <ProvisionState preview={preview} confirmed={confirmed} />
  </div>
);

/** The whole config and/or its QR code - each only on request. */
export const ProvisionConfigView = ({
  preview,
  showConfig,
  showConfigQr,
}: {
  preview: ProvisionPreview;
  showConfig: boolean;
  showConfigQr: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <div className="mt-2" data-testid="device-provision-preview">
      {showConfig && (
        <pre className="device-provision-config mb-0" data-testid="device-provision-config">
          {preview.config}
        </pre>
      )}

      {showConfigQr && preview.config_qr && (
        <figure className="mt-3 mb-0 text-center" data-testid="device-provision-config-qr">
          <img
            src={preview.config_qr}
            alt={`Config ${preview.device_hash}`}
            className="device-provision-qr device-provision-qr--config"
          />
          <figcaption className="device-provision-caption">
            <strong>Config</strong> <code>{preview.device_hash}</code>
            {preview.config_format === 'm5' && (
              <div className="small text-muted" data-testid="device-provision-config-qr-m5-hint">
                {t('provision_m5_qr_caption')}
              </div>
            )}
          </figcaption>
        </figure>
      )}
    </div>
  );
};
