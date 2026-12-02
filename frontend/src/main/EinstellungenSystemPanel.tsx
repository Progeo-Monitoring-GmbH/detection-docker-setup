import { useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import PanelCard from '../components/ui/kit/PanelCard';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import LabeledInput from '../components/ui/kit/LabeledInput';
import DeviceConfigPanel, {
  type ConfigDevice,
} from '../components/device/DeviceConfigPanel';
import LegacyGprsConfigPanel from '../components/device/LegacyGprsConfigPanel';
import type { PortalOutletContext } from './LocationPortalLayout';
import { getProjectTypeLabel } from './projectType';
import { repeatedTestId, testId } from '../testIds';
import { useRequest } from '../hooks/useRequest';
import { useLocationFieldDraft } from './useLocationFieldDraft';
import { LANGUAGES } from '../components/ui/LanguageSwitch';

type Device = ConfigDevice & {
  hardware: string | null;
  pull_resistance: number | null;
  /** Legacy GPRS controller: configured through its answer (LegacyGprsConfigPanel). */
  legacy_gprs?: { script: string; role: 'main' | 'second' } | null;
};

type ProjectTypeOption = { value: number; label: string };

/** ProgeoLocation.Language - named in their own language, like a language switch. */
const LOCATION_LANGUAGES = LANGUAGES.map(({ code, name }) => ({ value: code, label: name }));

type LocationProps = Pick<PortalOutletContext, 'location' | 'locationId'>;

/**
 * Produkt = ProgeoLocation.project_type (PROJECT_TYPE_CHOICES), not a
 * device field; options come from the backend like on the Objekt tab.
 */
const ProductField = ({
  location,
  locationId,
  canEditProduct,
}: LocationProps & { canEditProduct: boolean }) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const [projectType, saveProjectType] = useLocationFieldDraft(
    locationId,
    String(location?.project_type ?? ''),
    (value) => ({ project_type: value === '' ? null : Number(value) }),
  );
  // Failing is non-fatal: the read-only label below works without the options.
  const { data: projectTypes } = useRequest<ProjectTypeOption[]>(
    '/v1/location/project-types/',
    {
      auth,
      transform: (body) => (body?.project_types || []) as ProjectTypeOption[],
    },
  );
  const projectTypeOptions = projectTypes ?? [];

  const projectTypeLabel = (value: number | null) =>
    getProjectTypeLabel(
      t,
      value,
      projectTypeOptions.find((option) => option.value === value)?.label,
    );

  return canEditProduct && projectTypeOptions.length > 0 ? (
    <label className="einstell-field">
      <span className="progeo-field-label">{t('einstell_product')}</span>
      <select
        value={projectType}
        onChange={(event) => saveProjectType(event.target.value)}
        className="progeo-control"
        data-testid="einstell-product"
      >
        {projectType === '' && <option value="">–</option>}
        {projectTypeOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {projectTypeLabel(option.value)}
          </option>
        ))}
      </select>
    </label>
  ) : (
    <LabeledInput
      testId="einstell-product"
      label={t('einstell_product')}
      value={projectTypeLabel(projectType === '' ? null : Number(projectType))}
      readOnly
    />
  );
};

/** Rain check (ProgeoLocation.rain_check_enabled). */
const RainCheckRow = ({
  location,
  locationId,
  canEdit,
}: LocationProps & { canEdit: boolean }) => {
  const { t } = useTranslation();
  const [rainCheck, saveRainCheck] = useLocationFieldDraft(
    locationId,
    Boolean(location?.rain_check_enabled),
    (value) => ({ rain_check_enabled: value }),
  );
  const hasCoordinates =
    location?.latitude != null && location?.longitude != null;
  return (
    <div
      className="einstell-card einstell-card--row"
      data-testid="einstell-rain-check"
    >
      <div className="einstell-row-text">
        <div className="einstell-row-title">{t('einstell_rain_check')}</div>
        <div
          className="einstell-row-hint"
          data-testid="einstell-rain-check-hint"
        >
          {t(
            rainCheck && !hasCoordinates
              ? 'einstell_rain_check_no_coordinates'
              : 'einstell_rain_check_hint',
          )}
        </div>
      </div>
      <SegmentedControl
        testId="einstell-rain-check-switch"
        options={[
          { value: 'ja', label: t('einstell_yes') },
          { value: 'nein', label: t('einstell_no') },
        ]}
        value={rainCheck ? 'ja' : 'nein'}
        disabled={!canEdit}
        onChange={(value) => {
          if (canEdit && (value === 'ja') !== rainCheck) {
            saveRainCheck(value === 'ja');
          }
        }}
      />
    </div>
  );
};

/** Language (ProgeoLocation.language): invitations to new users go out in it. */
const LanguageRow = ({
  location,
  locationId,
  canEdit,
}: LocationProps & { canEdit: boolean }) => {
  const { t } = useTranslation();
  const [language, saveLanguage] = useLocationFieldDraft(
    locationId,
    location?.language || 'de',
    (value) => ({ language: value }),
  );
  return (
    <div
      className="einstell-card einstell-card--row"
      data-testid="einstell-language"
    >
      <div className="einstell-row-text">
        <div className="einstell-row-title">{t('einstell_language')}</div>
        <div className="einstell-row-hint">{t('einstell_language_hint')}</div>
      </div>
      <select
        value={language}
        disabled={!canEdit}
        onChange={(event) => {
          if (canEdit && event.target.value !== language) {
            saveLanguage(event.target.value);
          }
        }}
        aria-label={t('einstell_language')}
        className="progeo-control"
        data-testid="einstell-language-select"
      >
        {LOCATION_LANGUAGES.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
};

/** The location's devices, which config editors are open, and "PE geschaltet". */
const useDeviceConfigs = (
  location: LocationProps['location'],
  locationId: number,
) => {
  const auth = useAuth();
  // A failed read just ends the spinner (no snackbar).
  const {
    data: loadedDevices,
    loading: devicesLoading,
    setData: setDevices,
  } = useRequest<Device[]>(`/v1/location/${locationId}/devices/`, {
    auth,
    transform: (body) => (body?.devices || []) as Device[],
  });
  // Device ids whose config/device_config.lua editor is expanded.
  const [configOpen, setConfigOpen] = useState<Record<number, boolean>>({});
  // Edited (and written into each device's config) inside DeviceConfigPanel.
  const [peGeschaltet, setPeGeschaltet] = useState(
    Boolean(location?.pe_geschaltet),
  );
  return {
    devices: loadedDevices ?? [],
    devicesLoading,
    isOpen: (id: number) => Boolean(configOpen[id]),
    toggle: (id: number) =>
      setConfigOpen((prev) => ({ ...prev, [id]: !prev[id] })),
    peGeschaltet,
    setPeGeschaltet,
    setPullResistance: (id: number, value: number | null) =>
      setDevices((prev) =>
        (prev ?? []).map((d) =>
          d.id === id ? { ...d, pull_resistance: value } : d,
        ),
      ),
  };
};

type DeviceConfigs = ReturnType<typeof useDeviceConfigs>;

/** One device: its name and the expandable config/device_config.lua editor. */
const DeviceCard = ({
  device,
  configs,
  locationId,
  canEditDevices,
}: {
  device: Device;
  configs: DeviceConfigs;
  locationId: number;
  canEditDevices: boolean;
}) => {
  const { t } = useTranslation();
  const open = configs.isOpen(device.id);
  return (
    <div
      className="einstell-card"
      {...repeatedTestId('einstell-device', device.id)}
    >
      <div
        className="einstell-device-title"
        {...repeatedTestId('einstell-device-title', device.id)}
      >
        {device.hardware || `#${device.id}`}
      </div>
      <button
        type="button"
        onClick={() => configs.toggle(device.id)}
        aria-expanded={open}
        {...repeatedTestId('einstell-config-toggle', device.id)}
        className={`einstell-config-toggle${open ? ' einstell-config-toggle--open' : ''}`}
      >
        {open ? t('einstell_config_hide') : t('einstell_config_show')}
      </button>
      {open && device.legacy_gprs && (
        <LegacyGprsConfigPanel
          testId={testId('legacy-config', device.id)}
          deviceId={device.id}
          locationId={locationId}
          canEdit={canEditDevices}
        />
      )}
      {open && !device.legacy_gprs && (
        <DeviceConfigPanel
          testId={testId('device-config', device.id)}
          device={device}
          canEdit={canEditDevices}
          locationId={locationId}
          peSwitched={configs.peGeschaltet}
          onPullResistanceSaved={(value) =>
            configs.setPullResistance(device.id, value)
          }
          onPeSwitchedSaved={configs.setPeGeschaltet}
        />
      )}
    </div>
  );
};

/** Every device of the location with its system config (+ the "PE geschaltet" flag). */
const DeviceConfigList = ({
  location,
  locationId,
  canEditDevices,
}: LocationProps & { canEditDevices: boolean }) => {
  const { t } = useTranslation();
  const configs = useDeviceConfigs(location, locationId);
  if (configs.devicesLoading) {
    return (
      <div
        className="d-flex justify-content-center py-3 text-muted"
        data-testid="einstell-devices-loading"
      >
        <Spinner animation="border" size="sm" />
      </div>
    );
  }
  return (
    <>
      {configs.devices.map((device) => (
        <DeviceCard
          key={device.id}
          device={device}
          configs={configs}
          locationId={locationId}
          canEditDevices={canEditDevices}
        />
      ))}
      {configs.devices.length === 0 && (
        <span className="einstell-empty" data-testid="einstell-no-devices">
          {t('einstell_no_devices')}
        </span>
      )}
    </>
  );
};

/** Systemeinstellungen: product, rain check, language and the devices' config. */
export const EinstellungenSystemPanel = ({
  location,
  locationId,
  canEdit,
  canEditDevices,
  canEditProduct,
}: LocationProps & {
  canEdit: boolean;
  canEditDevices: boolean;
  canEditProduct: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <PanelCard title={t('einstell_section_system')} testId="einstell-system">
      <div className="einstell-stack">
        <div className="einstell-card">
          <div className="einstell-grid">
            <ProductField
              location={location}
              locationId={locationId}
              canEditProduct={canEditProduct}
            />
          </div>
        </div>
        <RainCheckRow
          location={location}
          locationId={locationId}
          canEdit={canEdit}
        />
        <LanguageRow
          location={location}
          locationId={locationId}
          canEdit={canEdit}
        />
        <DeviceConfigList
          location={location}
          locationId={locationId}
          canEditDevices={canEditDevices}
        />
      </div>
    </PanelCard>
  );
};
