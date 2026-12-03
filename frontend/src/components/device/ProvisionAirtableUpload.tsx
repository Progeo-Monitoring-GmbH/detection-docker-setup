import { useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import {
  CheckCircle,
  CloudUpload,
  ExclamationTriangle,
  XCircle,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import {
  airtableUploadRunning,
  type AirtableUpload,
  type AirtableUploadState,
} from './deviceProvision';
import usePolledGet from './usePolledGet';

/** How often the page asks, and for how long (the task retries for about an hour). */
export const AIRTABLE_POLL_MS = 3000;
export const AIRTABLE_POLL_LIMIT_MS = 3 * 60 * 1000;

type Translate = ReturnType<typeof useTranslation>['t'];

/** Why it did not work yet, in the page's language. */
const reasonOf = (upload: AirtableUpload, t: Translate) =>
  t(`provision_airtable_error_${upload.error || 'other'}`, {
    status: upload.http_status ?? '',
    detail: upload.detail ?? '',
  });

const Line = ({ upload, t }: { upload: AirtableUpload; t: Translate }) => {
  switch (upload.state) {
    case 'done':
      return (
        <span className="text-success">
          <CheckCircle className="me-1" />
          {t('provision_airtable_done')}
        </span>
      );
    case 'failed':
      return (
        <span className="text-danger">
          <XCircle className="me-1" />
          {t('provision_airtable_failed', { reason: reasonOf(upload, t) })}
        </span>
      );
    case 'skipped':
      return (
        <span className="text-warning-emphasis">
          <ExclamationTriangle className="me-1" />
          {t('provision_airtable_skipped', { reason: reasonOf(upload, t) })}
        </span>
      );
    case 'retrying':
      return (
        <span className="text-warning-emphasis">
          <Spinner size="sm" animation="border" className="me-1" />
          {t('provision_airtable_retrying', {
            reason: reasonOf(upload, t),
            attempt: upload.attempt ?? 1,
            max: upload.max_attempts ?? 1,
          })}
        </span>
      );
    default:
      return (
        <span className="text-muted">
          <Spinner size="sm" animation="border" className="me-1" />
          {t('provision_airtable_queued')}
        </span>
      );
  }
};

/**
 * After "Confirm": whether the config made it into the project's Airtable
 * documents (helper/airtable_device_configs.py) - asks every few seconds while
 * the upload runs, for a few minutes; after that the task keeps trying alone.
 */
const ProvisionAirtableUpload = ({
  deviceHash,
  initial,
}: {
  deviceHash: string;
  initial: AirtableUploadState;
}) => {
  const { t } = useTranslation();
  const [upload, setUpload] = useState<AirtableUpload>({ state: initial });
  const [unknown, setUnknown] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const started = useRef(Date.now());

  usePolledGet<AirtableUpload>(
    `/v1/device/provision/airtable/?device=${encodeURIComponent(deviceHash)}`,
    (data) => {
      const next = data?.state ? data : upload;
      setUpload(next);
      setUnknown(false);
      if (!airtableUploadRunning(next.state)) {
        return false;
      }
      const goOn = Date.now() - started.current < AIRTABLE_POLL_LIMIT_MS;
      setGaveUp(!goOn);
      return goOn;
    },
    () => setUnknown(true),
    AIRTABLE_POLL_MS,
    [deviceHash],
  );

  return (
    <div
      className="provision-airtable small mt-2"
      data-testid="device-provision-airtable"
      data-test-key={upload.state}
    >
      <CloudUpload className="me-1 text-muted" />
      {unknown ? (
        <span className="text-muted">{t('provision_airtable_unknown')}</span>
      ) : (
        <Line upload={upload} t={t} />
      )}
      {gaveUp && airtableUploadRunning(upload.state) && (
        <span className="text-muted ms-1">
          {t('provision_airtable_background')}
        </span>
      )}
    </div>
  );
};

export default ProvisionAirtableUpload;
