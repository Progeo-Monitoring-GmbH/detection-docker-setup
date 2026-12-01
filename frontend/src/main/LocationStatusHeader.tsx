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

/** "Request measurement" (the location's name and address, and the Django
 * admin links for staff, are in the portal's header, LocationPortalLayout).
 * It asks the devices of the shown tab ("Leckage" / "Klima") - the tabs pick
 * them, there is no device picker; its tooltip names them. Hidden while the
 * tab has no device to ask. */
const LocationStatusHeader = ({
  locationId,
  kind,
  canRequestMeasurement,
}: {
  locationId: number;
  /** The shown tab's kind of devices. */
  kind: DeviceKind;
  canRequestMeasurement: boolean;
}) => {
  const { t } = useTranslation();
  const devices = devicesOfKind(
    useRequestableDevices(locationId, canRequestMeasurement),
    kind,
  );
  const { requesting, requestMeasurement } = useMeasurementRequest(locationId);
  if (!canRequestMeasurement || !devices.length) {
    return null;
  }

  return (
    <div className="status-header" data-testid="status-header">
      <div className="status-request" data-testid="status-request">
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
      </div>
    </div>
  );
};

export default LocationStatusHeader;
