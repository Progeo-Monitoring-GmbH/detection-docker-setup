import { useEffect, useState } from 'react';
import { Alert, Button, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import { staffFlags } from '../../main/access';
import PanelCard from '../ui/kit/PanelCard';
import {
  asciiModel,
  EMPTY_SETTINGS,
  isM5Model,
  type ProfileAssignment,
  type ProvisionedDevice,
  type ProvisionSettings,
  withM5Defaults,
} from './deviceProvision';
import type { SectionContext } from './deviceProvisionSections';
import ProvisionForm from './ProvisionForm';
import useProvisionConfig from './useProvisionConfig';
import useProvisionOptions from './useProvisionOptions';
import './DeviceProvisionPanel.css';

export type { ProvisionedDevice } from './deviceProvision';

/**
 * "Gerät hinzufügen" of the device overview (formerly /device/provision/):
 * the config of a new smartex controller for `locationId`, one card per
 * section (ConfigSectionCards) - a card's pencil opens a small dialog to
 * change its values, a router section can be added. Generate the config
 * (device_hash + transfer token come from the backend) and confirm - the
 * device is then filed under the location and can send its samples.
 * `onCreated` gets the new device (the overview shows its test measurements).
 */
const DeviceProvisionPanel = ({
  locationId,
  onCreated,
  onClose,
}: {
  locationId: number;
  onCreated: (device: ProvisionedDevice) => void;
  onClose: () => void;
}) => {
  const auth = useAuth();
  const { t } = useTranslation();

  const [settings, setSettings] = useState<ProvisionSettings>(EMPTY_SETTINGS);
  const {
    locations,
    resistances,
    models,
    bundles,
    m5Model,
    m5Defaults,
    luaDefaults,
    firmwareFallback,
    flasherProfiles,
    flasherUsers,
  } = useProvisionOptions(setSettings);
  // Staff: who gets the new device's app profile besides them.
  const [assignTo, setAssignTo] = useState<number | null>(null);
  // The M5 (model and config type) is for staff only - the backend refuses it for anyone else.
  const isStaff = staffFlags(auth?.user).isStaffOrSuperuser;
  const {
    preview,
    confirmed,
    profile,
    airtableUpload,
    loading,
    generate,
    confirm,
    discard,
  } = useProvisionConfig(locationId, m5Model, onCreated);
  const assignment: ProfileAssignment = {
    enabled: flasherProfiles,
    users: flasherUsers,
    assignTo,
    onAssignTo: setAssignTo,
    profile,
  };

  const location = locations?.find((entry) => entry.id === locationId) ?? null;
  const isM5 = isM5Model(settings.model, m5Model);
  const m5Context = { m5Model, m5Defaults, luaDefaults };

  // Another location: its own default model, and the old preview is stale.
  useEffect(() => {
    discard();
    if (location) {
      setSettings((current) =>
        withM5Defaults(
          current,
          { ...current, model: asciiModel(location.model || '') },
          m5Context,
        ),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId, location?.model, m5Defaults]);

  /** A section's dialog was saved. A config on screen is stale now: it is
   * generated again - unless its device is already created (the next
   * "Generate config" starts a new one). */
  const applySettings = (patch: Partial<ProvisionSettings>) => {
    const next = withM5Defaults(settings, { ...settings, ...patch }, m5Context);
    setSettings(next);
    if (preview && !confirmed) {
      generate(next);
    } else {
      discard();
    }
  };

  const locationModel = asciiModel(location?.model || '');
  const sectionContext: SectionContext = {
    t,
    settings,
    preview,
    isM5,
    isStaff,
    location,
    locationModel,
    models,
    m5Model,
    resistances,
    bundles,
    firmwareFallback,
    apply: applySettings,
  };

  return (
    <PanelCard
      title={t('provision_add_title')}
      testId="device-provision"
      actions={
        <Button
          variant="link"
          size="sm"
          className="p-0"
          onClick={onClose}
          data-testid="device-provision-close"
        >
          {t('provision_add_close')}
        </Button>
      }
    >
      <div className="device-provision-hint text-muted mb-2">
        {t('provision_add_hint')}
      </div>

      {locations === null ? (
        <div
          className="d-flex align-items-center gap-2 text-muted py-2"
          data-testid="device-provision-loading"
        >
          <Spinner size="sm" animation="border" /> {t('provision_loading')}
        </div>
      ) : location ? (
        <ProvisionForm
          context={sectionContext}
          location={location}
          loading={loading}
          confirmed={confirmed}
          onGenerate={() => generate(settings)}
          onConfirm={() => confirm(assignTo)}
          assignment={assignment}
          airtableUpload={airtableUpload}
        />
      ) : (
        <Alert
          variant="warning"
          className="mb-0"
          data-testid="device-provision-unavailable"
        >
          {t('provision_location_unavailable')}
        </Alert>
      )}
    </PanelCard>
  );
};

export default DeviceProvisionPanel;
