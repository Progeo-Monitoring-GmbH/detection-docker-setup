/** Types and pure rules of "Gerät hinzufügen" (DeviceProvisionPanel). */

/** A location of /v1/device/provision/locations/ (model: its default device.model). */
export type ProvisionLocation = {
  id: number;
  project_id: number;
  name: string | null;
  project_type: string;
  model: string;
  /** Alarm threshold of the location in mV (M5: compared with the device's). */
  alarm_threshold?: number | null;
};

/** defaults.m5 of the locations endpoint (JSON object keys are strings). */
export type M5Defaults = {
  sensors: number;
  interval_sec: number;
  poll_sec: number;
  threshold_mv: Record<string, number>;
  rs485_enabled?: boolean;
};

export const DEFAULT_M5_MODEL = 'M5 AIN4';

export type Option = { value: number; label: string };

export type ProvisionSettings = {
  model: string;
  /** Bundle id; '' while the server holds none (the config gets the fallback version). */
  firmware: string;
  sensors: string;
  interval_sec: string;
  pulldown_resistance: string;
  protective_earth: boolean;
  /** control.rpi of the config: the controller runs on a Raspberry Pi. */
  rpi: boolean;
  wifi_ssid: string;
  wifi_pwd: string;
  /** The optional router section: the login of the site's router. */
  router: boolean;
  router_user: string;
  router_pwd: string;
  /** M5 only: threshold in mV (1..999, -1 = sensor off) and the command poll interval. */
  threshold_mv: string;
  /** The threshold was typed by hand: a new pulldown no longer resets it. */
  threshold_touched: boolean;
  poll_sec: string;
  /** M5 only: the RS485 climate sensors (XY-MD04) - by default into the M5's
   * project (its location's Klima tab), or a smartex io project of their own. */
  rs485_enabled: boolean;
  rs485_project_id: string;
};

export type QrCode = { payload: string; image: string };

export type ProvisionPreview = {
  device_hash: string;
  project_id: number;
  model: string;
  firmware_version: string;
  firmware_bundle: string | null;
  token: string;
  url: string;
  config: string;
  /** 'lua' (default) or 'm5' (config.py of the M5's MicroPython firmware). */
  config_format?: 'lua' | 'm5';
  config_filename?: string;
  /** The config as a PNG QR code (data URI). Lua: config.lua itself; M5: the
   *  compact config.py ("# progeo:m5-config:1") for the ProGeo flasher app. */
  config_qr?: string;
  /** M5 only: the text inside config_qr (the compact config.py). */
  config_qr_text?: string;
  signed: string;
  /** Lua only. */
  portal?: {
    wifi: QrCode & { ssid: string };
    frontend: QrCode & { url: string };
  };
};

/** The device a confirmed config created (the overview shows its test measurements). */
export type ProvisionedDevice = {
  id: number;
  location: number;
  raw_hash: string;
  is_m5?: boolean;
};

/** A user staff can give the new device's LUA Flasher profile (provision/locations: flasher_users). */
export type FlasherUser = { id: number; username: string; name: string };

/** The LUA Flasher profile provision/confirm stored for the new device. */
export type ProvisionedProfile = {
  id: string;
  name: string;
  assigned_to: string[];
};

/** Where the upload of a confirmed config to Airtable stands (provision/airtable). */
export type AirtableUploadState =
  'queued' | 'retrying' | 'done' | 'failed' | 'skipped';

export type AirtableUpload = {
  state: AirtableUploadState;
  at?: string;
  /** retrying: the attempt that failed, of max_attempts. */
  attempt?: number;
  max_attempts?: number;
  /** retrying, failed, skipped: unreachable | http | no_project | not_configured | not_queued | other. */
  error?: string;
  http_status?: number;
  detail?: string;
  /** done: the document's Airtable record. */
  record_id?: string;
};

/** The upload is still under way (the page keeps asking). */
export const airtableUploadRunning = (state: AirtableUploadState): boolean =>
  state === 'queued' || state === 'retrying';

/** The app profile of the device being added: who may get it, whom staff picked, what was stored. */
export type ProfileAssignment = {
  /** The LUA Flasher module is on: confirm stores the device as a profile of the app. */
  enabled: boolean;
  /** Staff only (empty for anyone else: the profile goes to themselves alone). */
  users: FlasherUser[];
  assignTo: number | null;
  onAssignTo: (userId: number | null) => void;
  profile: ProvisionedProfile | null;
};

export const EMPTY_SETTINGS: ProvisionSettings = {
  model: '',
  firmware: '',
  sensors: '32',
  interval_sec: '1800',
  pulldown_resistance: '136',
  protective_earth: false,
  rpi: false,
  wifi_ssid: '',
  wifi_pwd: '',
  router: false,
  router_user: '',
  router_pwd: '',
  threshold_mv: '',
  threshold_touched: false,
  poll_sec: '300',
  rs485_enabled: false,
  rs485_project_id: '',
};

/** ASCII only, like the backend's ascii_model: "smartex® mx-va" -> "smartex mx-va". */
export const asciiModel = (label: string) =>
  label
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Whether `model` is the M5 (an empty model never is). */
export const isM5Model = (model: string, m5Model: string) =>
  model !== '' && model === m5Model;

/** M5: the threshold must be 1..999 mV - an empty field is never sent as 0. */
export const thresholdValid = (value: string) =>
  /^\d+$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= 999;

/** M5: with RS485 on, a climate project id of its own is a positive
 * integer - or empty: the M5's project (its location's Klima tab). */
const rs485Valid = (value: ProvisionSettings) => {
  const project = value.rs485_project_id.trim();
  return (
    !value.rs485_enabled ||
    project === '' ||
    (/^\d+$/.test(project) && Number(project) >= 1)
  );
};

/** M5 settings the backend would refuse: no config is generated for them. */
export const m5SettingsInvalid = (value: ProvisionSettings) =>
  !thresholdValid(value.threshold_mv) || !rs485Valid(value);

/** A config can be generated: a model is chosen, and an M5's settings are valid. */
export const canGenerate = (value: ProvisionSettings, isM5: boolean) =>
  value.model !== '' && !(isM5 && m5SettingsInvalid(value));

/** M5: the factory threshold of a pulldown (defaults.m5.threshold_mv has string keys). */
const defaultThreshold = (m5Defaults: M5Defaults, pulldown: string) => {
  const value = m5Defaults.threshold_mv?.[pulldown];
  return value == null ? '' : String(value);
};

/** What the M5 defaults depend on (the locations endpoint). */
type M5DefaultsContext = {
  m5Model: string;
  m5Defaults: M5Defaults | null;
  /** The location defaults of the Lua box: what leaving the M5 restores. */
  luaDefaults: Partial<ProvisionSettings>;
};

/** Leaving the M5: its 4 sensors / 300 s must not stay on a Lua box. */
const withLuaDefaults = (
  next: ProvisionSettings,
  luaDefaults: Partial<ProvisionSettings>,
): ProvisionSettings => ({
  ...next,
  ...Object.fromEntries(
    Object.entries(luaDefaults).filter(([, value]) => value !== ''),
  ),
  protective_earth: false,
  rpi: false,
  router: false,
});

/** Entering the M5: its own sensors, intervals and RS485 - and a pulldown it has. */
const enterM5 = (
  next: ProvisionSettings,
  m5Defaults: M5Defaults,
): ProvisionSettings => {
  const pulldownKept =
    next.pulldown_resistance !== '8' &&
    next.pulldown_resistance in m5Defaults.threshold_mv;
  return {
    ...next,
    sensors: String(m5Defaults.sensors),
    interval_sec: String(m5Defaults.interval_sec),
    poll_sec: String(m5Defaults.poll_sec),
    rs485_enabled: m5Defaults.rs485_enabled ?? false,
    rs485_project_id: '',
    protective_earth: false,
    rpi: false,
    router: false,
    threshold_touched: false,
    pulldown_resistance: pulldownKept ? next.pulldown_resistance : '136',
  };
};

/** A change of model or pulldown: the M5 starts from its own defaults. */
export const withM5Defaults = (
  previous: ProvisionSettings,
  next: ProvisionSettings,
  { m5Model, m5Defaults, luaDefaults }: M5DefaultsContext,
): ProvisionSettings => {
  const wasM5 = isM5Model(previous.model, m5Model);
  const nowM5 = isM5Model(next.model, m5Model);
  if (wasM5 && next.model !== previous.model && !nowM5) {
    return withLuaDefaults(next, luaDefaults);
  }
  if (!nowM5 || !m5Defaults) {
    return next;
  }
  const result =
    previous.model !== next.model ? enterM5(next, m5Defaults) : { ...next };
  if (!result.threshold_touched) {
    result.threshold_mv = defaultThreshold(
      m5Defaults,
      result.pulldown_resistance,
    );
  }
  return result;
};

/** The M5 part of a preview request. */
const m5PreviewFields = (next: ProvisionSettings) => ({
  threshold_mv: Number(next.threshold_mv),
  poll_sec: Number(next.poll_sec),
  rs485_enabled: next.rs485_enabled,
  ...(next.rs485_project_id.trim() !== ''
    ? { rs485_project_id: Number(next.rs485_project_id) }
    : {}),
});

/** The M5 has no earth, Pi, wifi or router. */
const M5_LUA_FIELDS = {
  protective_earth: 0,
  rpi: false,
  wifi_ssid: '',
  wifi_pwd: '',
  router_user: '',
  router_pwd: '',
};

/** The Lua part of a preview request: the router only while its section is on. */
const luaPreviewFields = (next: ProvisionSettings) => ({
  protective_earth: next.protective_earth ? 1 : 0,
  rpi: next.rpi,
  wifi_ssid: next.wifi_ssid,
  wifi_pwd: next.wifi_pwd,
  router_user: next.router ? next.router_user : '',
  router_pwd: next.router ? next.router_pwd : '',
});

/** The body of POST /v1/device/provision/preview/. */
export const previewRequest = (
  next: ProvisionSettings,
  locationId: number,
  m5Model: string,
) => {
  const m5 = isM5Model(next.model, m5Model);
  return {
    config_format: m5 ? 'm5' : 'lua',
    ...(m5 ? m5PreviewFields(next) : {}),
    location: locationId,
    model: asciiModel(next.model),
    // '': the backend's default bundle (or its fallback version without any).
    firmware: next.firmware,
    sensors: Number(next.sensors),
    interval_sec: Number(next.interval_sec),
    pulldown_resistance: Number(next.pulldown_resistance),
    ...(m5 ? M5_LUA_FIELDS : luaPreviewFields(next)),
  };
};

/** The device types (models) on offer: the location's own first - even one
 * the list lacks - then the others; the M5 for staff only. */
export const modelChoices = (
  locationModel: string,
  model: string,
  models: string[],
  m5Model: string,
  isStaff: boolean,
) => [
  ...new Set([
    ...(locationModel ? [locationModel] : []),
    ...(model ? [model] : []),
    ...models.filter((entry) => isStaff || entry !== m5Model),
  ]),
];

/** The model for a config type: the M5's, or for Lua the location's own (any non-M5 one if that is the M5). */
export const modelForFormat = (
  format: string,
  locationModel: string,
  models: string[],
  m5Model: string,
) => {
  if (format === 'm5') {
    return m5Model;
  }
  return locationModel && locationModel !== m5Model
    ? locationModel
    : (models.find((name) => name !== m5Model) ?? locationModel);
};
