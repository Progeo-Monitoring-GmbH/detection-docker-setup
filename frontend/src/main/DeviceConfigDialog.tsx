import { Alert, Modal } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import DeviceConfigPanel from '../components/device/DeviceConfigPanel';
import LegacyGprsConfigPanel from '../components/device/LegacyGprsConfigPanel';
import BoldTrans from '../components/ui/kit/BoldTrans';
import type { OverviewDevice } from './deviceListModel';
import './DeviceConfigDialog.css';

type DeviceConfigDialogProps = {
  device: OverviewDevice;
  locationId: number;
  /** ProgeoLocation.pe_geschaltet - the editor's starting value. */
  peSwitched: boolean;
  /** module_devices_edit: without it the config is shown read-only. */
  canEdit: boolean;
  /** Something was saved in the database (pull resistance, PE switch): reload the list. */
  onSaved: () => void;
  onClose: () => void;
};

/**
 * Reconfigures an existing device from the device overview: the live editor
 * of its config/device_config.lua (DeviceConfigPanel, legacy GPRS
 * controllers LegacyGprsConfigPanel) - the same one as on the location's
 * settings page. The config is read from the device and sent back to it, so
 * it works only while the device is reachable.
 */
const DeviceConfigDialog = ({
  device,
  locationId,
  peSwitched,
  canEdit,
  onSaved,
  onClose,
}: DeviceConfigDialogProps) => {
  const { t } = useTranslation();
  const name = device.display_name || device.raw_hash;
  return (
    <Modal show onHide={onClose} centered scrollable className="device-config-dialog" data-testid="device-config-dialog">
      <Modal.Header closeButton>
        <Modal.Title className="device-config-dialog-title">
          <BoldTrans i18nKey="devices_config_title" values={{ name }} />
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="device-config-dialog-hint">{t('devices_config_hint')}</p>
        {!device.online && (
          <Alert variant="warning" data-testid="device-config-dialog-offline">
            {t('devices_config_offline')}
          </Alert>
        )}
        {device.legacy_gprs ? (
          <LegacyGprsConfigPanel deviceId={device.id} locationId={locationId} canEdit={canEdit} />
        ) : (
          <DeviceConfigPanel
            device={device}
            canEdit={canEdit}
            locationId={locationId}
            peSwitched={peSwitched}
            onPullResistanceSaved={onSaved}
            onPeSwitchedSaved={onSaved}
          />
        )}
      </Modal.Body>
    </Modal>
  );
};

export default DeviceConfigDialog;
