import { useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  errorReason,
  showErrorBar,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { QuestionCircle } from 'react-bootstrap-icons';
import HelpRequestModal, { useHelpRequestState } from './HelpRequestModal';
import HelpRequestStatus from './HelpRequestStatus';
import type { DeviceKind } from './locationTypes';
import {
  deviceLabelOf,
  devicesOfKind,
  type RequestableDevice,
  requestableDevicesOf,
} from './locationStatusViewData';
import './LocationStatusView.css';

/** The devices of the location a measurement can be requested from (none
 * while `enabled` is false) - answers of an older location are dropped. */
const useRequestableDevices = (locationId: number, enabled: boolean) => {
  const auth = useAuth();
  const [devices, setDevices] = useState<RequestableDevice[]>([]);
  const deviceRequest = useRef(0);

  useEffect(() => {
    const request = ++deviceRequest.current;
    const show = (list: RequestableDevice[]) => {
      if (request === deviceRequest.current) {
        setDevices(list);
      }
    };
    if (!enabled) {
      show([]);
      return;
    }
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${locationId}/request-measurement/devices/`,
      (response) => show(requestableDevicesOf(response?.data?.devices)),
      // No devices to ask: the button stays hidden.
      () => show([]),
    );
    // Once per location - auth changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, locationId]);

  return devices;
};

/** Asks the devices of a kind for a measurement now. */
const useMeasurementRequest = (locationId: number) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [requesting, setRequesting] = useState(false);

  const requestMeasurement = (kind: DeviceKind) => {
    setRequesting(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/request-measurement/`,
      { kind },
      (response) => {
        showSuccessBar(
          enqueueSnackbar,
          t('status_request_measurement_sent', {
            count: response?.data?.requested_devices ?? 1,
          }),
        );
        setRequesting(false);
      },
      (error) => {
        const reason = errorReason(error);
        showErrorBar(
          enqueueSnackbar,
          t('status_request_measurement_error', { reason }),
        );
        setRequesting(false);
      },
    );
  };

  return { requesting, requestMeasurement };
};

/** "Analyse durch ProGeo anfordern" and its dialog - "Nachricht an ProGeo"
 * while ProGeo already works on the project (an open escalation). */
const HelpRequestButton = ({
  locationId,
  objectLabel,
  open,
  onSent,
}: {
  locationId: number;
  objectLabel: string;
  /** ProGeo already works on the project: the message is added to it. */
  open: boolean;
  onSent: () => void;
}) => {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setDialog(true)}
        data-testid="status-help-request"
        data-test-key={open ? 'open' : 'new'}
        title={t('status_help_request_hint')}
        className="status-request-button status-help-button"
      >
        <QuestionCircle aria-hidden />
        {t(open ? 'status_help_request_open' : 'status_help_request')}
      </button>
      {dialog && (
        <HelpRequestModal
          locationId={locationId}
          objectLabel={objectLabel}
          alreadyOpen={open}
          onClose={() => setDialog(false)}
          onSent={() => {
            setDialog(false);
            onSent();
          }}
        />
      )}
    </>
  );
};

/** "Request measurement" (the location's name and address, and the Django
 * admin links for staff, are in the portal's header, LocationPortalLayout).
 * It asks the devices of the shown tab ("Leckage" / "Klima") - the tabs pick
 * them, there is no device picker; its tooltip names them. Hidden while the
 * tab has no device to ask. Beside it "Analyse durch ProGeo anfordern" -
 * while Verdachtsstellen are open (`canRequestHelp`) or the customer's
 * request is still being worked on (they answer with it) - and the
 * request's state (HelpRequestStatus). */
const LocationStatusHeader = ({
  locationId,
  kind,
  canRequestMeasurement,
  helpEnabled = false,
  canRequestHelp = false,
  objectLabel = '',
}: {
  locationId: number;
  /** The shown tab's kind of devices. */
  kind: DeviceKind;
  canRequestMeasurement: boolean;
  /** A leak object, not the demo: the help request and its state are asked for. */
  helpEnabled?: boolean;
  /** Open Verdachtsstellen: the customer can ask ProGeo. */
  canRequestHelp?: boolean;
  /** The object as the help dialog names it: "#7011 Hospitalquartier". */
  objectLabel?: string;
}) => {
  const { t } = useTranslation();
  const devices = devicesOfKind(
    useRequestableDevices(locationId, canRequestMeasurement),
    kind,
  );
  const { requesting, requestMeasurement } = useMeasurementRequest(locationId);
  const help = useHelpRequestState(locationId, helpEnabled);
  const withMeasurement = canRequestMeasurement && devices.length > 0;
  const withHelp =
    helpEnabled &&
    (canRequestHelp || (help.request != null && help.request.status !== 'closed'));
  if (!withMeasurement && !withHelp && !help.request) {
    return null;
  }

  return (
    <div className="status-header" data-testid="status-header">
      {help.request && <HelpRequestStatus request={help.request} />}
      <div className="status-request" data-testid="status-request">
        {withHelp && (
          <HelpRequestButton
            locationId={locationId}
            objectLabel={objectLabel}
            open={help.open}
            onSent={help.reload}
          />
        )}
        {withMeasurement && (
          <button
            type="button"
            onClick={() => requestMeasurement(kind)}
            data-testid="status-request-measurement"
            title={devices.map(deviceLabelOf).join(', ')}
            disabled={requesting}
            className={`status-request-button${requesting ? ' status-request-button--requesting' : ''}`}
          >
            {requesting && <Spinner size="sm" animation="border" />}
            {t('status_request_measurement')}
          </button>
        )}
      </div>
    </div>
  );
};

export default LocationStatusHeader;
