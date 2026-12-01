import type { TFunction } from 'i18next';
import { type ConfigSection, type SectionValues, maskedSecret } from './ConfigSectionCards';
import { bundleVersionLabel, type FirmwareBundle } from './firmwareBundle';
import {
  modelForFormat,
  type Option,
  type ProvisionLocation,
  type ProvisionPreview,
  type ProvisionSettings,
  type QrCode,
} from './deviceProvision';
import { repeatedTestId } from '../../testIds';

/** What the config cards of "Gerät hinzufügen" are built from. */
export type SectionContext = {
  t: TFunction;
  settings: ProvisionSettings;
  preview: ProvisionPreview | null;
  isM5: boolean;
  isStaff: boolean;
  location: ProvisionLocation | null;
  /** The location's own model (ASCII). */
  locationModel: string;
  models: string[];
  m5Model: string;
  resistances: Option[];
  bundles: FirmwareBundle[];
  firmwareFallback: string;
  /** A section's dialog was saved. */
  apply: (patch: Partial<ProvisionSettings>) => void;
};

const PortalQrCode = ({ title, caption, code }: { title: string; caption: string; code: QrCode }) => (
  <figure className="m-0 text-center" {...repeatedTestId('device-provision-portal-qr', caption)}>
    <img src={code.image} alt={title} width={110} height={110} className="device-provision-qr" />
    <figcaption className="device-provision-caption">
      <strong>{title}</strong>
      <br />
      <code>{caption}</code>
    </figcaption>
  </figure>
);

// "v1.0.0 (FW: v1.6.1) · latest in stable" - the full bundle id on hover.
const bundleOption = (t: TFunction, bundle: FirmwareBundle) =>
  [
    bundleVersionLabel(bundle),
    bundle.latest_in.length
      ? t('provision_firmware_latest', { channels: bundle.latest_in.join(', ') })
      : bundle.channels.join(', '),
  ]
    .filter(Boolean)
    .join(' · ');

// What only the backend knows: shown once the config is generated.
const generated = (t: TFunction, value: string | undefined, testId?: string) =>
  value ? (
    <code data-testid={testId}>{value}</code>
  ) : (
    <span className="device-provision-pending">{t('provision_generated_later')}</span>
  );

const routerSection = ({ settings, apply }: SectionContext): ConfigSection => ({
  name: 'router',
  tone: 'cyan',
  rows: [
    { key: 'user', value: settings.router_user },
    { key: 'pwd', value: maskedSecret(settings.router_pwd) },
  ],
  fields: [
    { key: 'user', kind: 'text', testId: 'device-provision-router-user' },
    { key: 'pwd', kind: 'password', testId: 'device-provision-router-pwd' },
  ],
  values: { user: settings.router_user, pwd: settings.router_pwd },
  // An empty section would not be written into the config.
  valid: (values) => String(values.user).trim() !== '' || String(values.pwd) !== '',
  onSave: (values) => apply({ router: true, router_user: String(values.user).trim(), router_pwd: String(values.pwd) }),
  onRemove: () => apply({ router: false, router_user: '', router_pwd: '' }),
});

const wifiSection = ({ settings, apply }: SectionContext): ConfigSection => ({
  name: 'wifi',
  tone: 'blue',
  rows: [
    { key: 'ssid', value: settings.wifi_ssid },
    { key: 'pwd', value: maskedSecret(settings.wifi_pwd) },
  ],
  fields: [
    { key: 'ssid', kind: 'text', testId: 'device-provision-wifi-ssid' },
    { key: 'pwd', kind: 'password', testId: 'device-provision-wifi-pwd' },
  ],
  values: { ssid: settings.wifi_ssid, pwd: settings.wifi_pwd },
  onSave: (values) => apply({ wifi_ssid: String(values.ssid).trim(), wifi_pwd: String(values.pwd) }),
});

/** The firmware version on the card: the generated one, the chosen bundle's, or the built-in fallback. */
const firmwareVersion = ({ t, preview, settings, bundles, firmwareFallback }: SectionContext) => {
  const chosenBundle = bundles.find((bundle) => bundle.id === settings.firmware);
  return (
    preview?.firmware_version ||
    chosenBundle?.firmware ||
    (bundles.length === 0 ? t('provision_firmware_none', { version: firmwareFallback }) : '')
  );
};

const firmwareSection = (context: SectionContext): ConfigSection => {
  const { t, preview, settings, bundles, apply } = context;
  return {
    name: 'firmware',
    tone: 'green',
    rows: [
      { key: 'version', value: firmwareVersion(context) },
      ...(bundles.length ? [{ key: 'bundle', value: preview?.firmware_bundle || settings.firmware }] : []),
    ],
    // No bundle on the server: the config gets the built-in version.
    fields: bundles.length
      ? [
          {
            key: 'bundle',
            kind: 'select',
            testId: 'device-provision-firmware',
            options: bundles.map((bundle) => ({ value: bundle.id, label: bundleOption(t, bundle), title: bundle.id })),
          },
        ]
      : [],
    values: { bundle: settings.firmware },
    onSave: (values) => apply({ firmware: String(values.bundle) }),
  };
};

const deviceSection = ({ t, settings, preview, isM5, isStaff, location, locationModel, models, m5Model, apply }: SectionContext): ConfigSection => ({
  name: 'device',
  tone: 'teal',
  rows: [
    { key: 'model', value: settings.model },
    { key: 'project_id', value: location ? String(location.project_id) : '' },
    { key: 'device_hash', value: generated(t, preview?.device_hash, 'device-provision-hash') },
    {
      key: 'config_format',
      label: t('provision_config_format'),
      value: (
        <span data-testid="device-provision-config-format">
          {t(isM5 ? 'provision_config_format_m5' : 'provision_config_format_lua')}
        </span>
      ),
    },
  ],
  fields: [
    {
      key: 'config_format',
      label: t('provision_config_format'),
      kind: 'select',
      testId: 'device-provision-config-format-select',
      options: [
        { value: 'lua', label: t('provision_config_format_lua') },
        ...(isStaff ? [{ value: 'm5', label: t('provision_config_format_m5') }] : []),
      ],
    },
  ],
  // The model itself: the "Gerätetyp" select above the cards.
  values: { config_format: isM5 ? 'm5' : 'lua' },
  onSave: (values) => {
    const format = String(values.config_format);
    if (format !== (isM5 ? 'm5' : 'lua')) {
      apply({ model: modelForFormat(format, locationModel, models, m5Model) });
    }
  },
});

const measurementRows = ({ t, settings, isM5, resistances }: SectionContext): ConfigSection['rows'] => {
  const resistanceLabel =
    resistances.find((option) => String(option.value) === settings.pulldown_resistance)?.label ?? '';
  return [
    {
      key: 'pulldown_resistance',
      value: resistanceLabel ? `${resistanceLabel} (${settings.pulldown_resistance})` : settings.pulldown_resistance,
    },
    { key: 'interval_sec', value: settings.interval_sec },
    ...(isM5
      ? [
          {
            key: 'threshold_mv',
            label: t('provision_threshold_mv'),
            value: <span data-testid="device-provision-threshold">{settings.threshold_mv}</span>,
          },
          { key: 'poll_sec', label: t('provision_poll_sec'), value: settings.poll_sec },
        ]
      : [
          { key: 'sensors', value: settings.sensors },
          { key: 'protective_earth', value: settings.protective_earth ? '1' : '0' },
        ]),
  ];
};

const measurementFields = ({ t, isM5, resistances }: SectionContext): ConfigSection['fields'] => [
  {
    key: 'pulldown_resistance',
    kind: 'select',
    testId: 'device-provision-resistance',
    // The M5 has no pulldown 8.
    options: (isM5 ? resistances.filter((option) => option.value !== 8) : resistances).map((option) => ({
      value: String(option.value),
      label: `${option.label} (${option.value})`,
    })),
  },
  { key: 'interval_sec', kind: 'number', min: 10, max: 86400, testId: 'device-provision-interval' },
  ...(isM5
    ? [
        { key: 'threshold_mv', label: t('provision_threshold_mv'), kind: 'number' as const, min: 1, max: 999, testId: 'device-provision-threshold-input' },
        { key: 'poll_sec', label: t('provision_poll_sec'), kind: 'number' as const, min: 60, max: 86400, testId: 'device-provision-poll' },
      ]
    : [
        { key: 'sensors', kind: 'number' as const, min: 1, testId: 'device-provision-sensors' },
        { key: 'protective_earth', kind: 'switch' as const, testId: 'device-provision-protective-earth' },
      ]),
];

/** The measurement dialog's values as settings - per config type. */
const measurementPatch = (values: SectionValues, { settings, isM5 }: SectionContext): Partial<ProvisionSettings> => {
  if (!isM5) {
    return {
      sensors: String(values.sensors).trim(),
      protective_earth: values.protective_earth === true,
    };
  }
  const threshold = String(values.threshold_mv).trim();
  return {
    poll_sec: String(values.poll_sec).trim(),
    // A value changed by hand is kept when the pulldown changes.
    ...(threshold !== settings.threshold_mv ? { threshold_mv: threshold, threshold_touched: true } : {}),
  };
};

const measurementSection = (context: SectionContext): ConfigSection => {
  const { settings, apply } = context;
  return {
    name: 'measurement',
    tone: 'purple',
    rows: measurementRows(context),
    fields: measurementFields(context),
    values: {
      pulldown_resistance: settings.pulldown_resistance,
      interval_sec: settings.interval_sec,
      sensors: settings.sensors,
      protective_earth: settings.protective_earth,
      threshold_mv: settings.threshold_mv,
      poll_sec: settings.poll_sec,
    },
    onSave: (values) =>
      apply({
        pulldown_resistance: String(values.pulldown_resistance),
        interval_sec: String(values.interval_sec).trim(),
        ...measurementPatch(values, context),
      }),
  };
};

const rs485Section = ({ t, settings, apply }: SectionContext): ConfigSection => ({
  name: 'rs485',
  title: t('provision_rs485_title'),
  tone: 'green',
  rows: [
    {
      key: 'rs485_enabled',
      label: t('provision_rs485_enabled'),
      value: settings.rs485_enabled ? 'true' : 'false',
    },
    ...(settings.rs485_enabled
      ? [
          {
            key: 'rs485_project_id',
            label: t('provision_rs485_project_id'),
            // Empty: the climate values go to the M5's own object.
            value: settings.rs485_project_id.trim() || t('provision_rs485_project_default'),
          },
        ]
      : []),
  ],
  fields: [
    {
      key: 'rs485_enabled',
      label: t('provision_rs485_enabled'),
      kind: 'switch',
      testId: 'device-provision-rs485-enabled',
    },
    // Shown while enabled (the dialog's draft decides, see ConfigSectionCards.showWhen).
    {
      key: 'rs485_project_id',
      label: t('provision_rs485_project_id'),
      kind: 'number',
      min: 1,
      optional: true,
      hint: t('provision_rs485_project_hint'),
      testId: 'device-provision-rs485-project',
      showWhen: 'rs485_enabled',
    },
  ],
  values: {
    rs485_enabled: settings.rs485_enabled,
    rs485_project_id: settings.rs485_project_id,
  },
  onSave: (values) =>
    apply({
      rs485_enabled: values.rs485_enabled === true,
      rs485_project_id: String(values.rs485_project_id ?? '').trim(),
    }),
});

const controlSection = ({ t, settings, preview, isM5, apply }: SectionContext): ConfigSection => ({
  name: 'control',
  tone: 'amber',
  rows: [
    { key: 'url', value: generated(t, preview?.url) },
    { key: 'token', value: generated(t, preview?.token, 'device-provision-token') },
    ...(isM5 ? [] : [{ key: 'rpi', value: settings.rpi ? 'true' : 'false' }]),
  ],
  fields: isM5 ? [] : [{ key: 'rpi', kind: 'switch', testId: 'device-provision-rpi' }],
  values: { rpi: settings.rpi },
  onSave: (values) => apply({ rpi: values.rpi === true }),
});

// The controller's setup network - the same for every device.
const portalSection = (portal: NonNullable<ProvisionPreview['portal']>): ConfigSection => ({
  name: 'portal',
  tone: 'grey',
  rows: [],
  body: (
    <div className="device-provision-portal">
      <PortalQrCode title="Setup portal Wi-Fi" caption={portal.wifi.ssid} code={portal.wifi} />
      <PortalQrCode title="Controller" caption={portal.frontend.url} code={portal.frontend} />
    </div>
  ),
});

/** The cards in their order: Lua with wifi, router, firmware and portal - the M5 with RS485 instead. */
export const provisionSections = (context: SectionContext): ConfigSection[] => {
  const { settings, preview, isM5 } = context;
  const lua = !isM5;
  return [
    ...(lua ? [wifiSection(context)] : []),
    ...(settings.router && lua ? [routerSection(context)] : []),
    deviceSection(context),
    measurementSection(context),
    ...(isM5 ? [rs485Section(context)] : []),
    controlSection(context),
    ...(lua ? [firmwareSection(context)] : []),
    ...(preview?.portal ? [portalSection(preview.portal)] : []),
  ];
};

/** The optional sections not in the config yet: the router (Lua only). */
export const addableSections = (context: SectionContext): ConfigSection[] =>
  context.settings.router || context.isM5 ? [] : [routerSection(context)];
