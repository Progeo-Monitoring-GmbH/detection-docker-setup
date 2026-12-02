/** The ProgeoDevice fields the config file is seeded from. */
export type ConfigDevice = {
  id: number;
  raw_hash?: string | null;
  project_id?: number | string | null;
  device_ip?: string | null;
  data_interval?: number | null;
  pull_resistance?: number | null;
  /** The model - "M5 AIN4" has no pulldown 8 (off). */
  hardware?: string | null;
  is_m5?: boolean;
};

export type DeviceConfigForm = {
  wifi_ssid: string;
  wifi_pwd: string;
  device_model: string;
  device_version: string;
  device_project_id: string;
  device_hash: string;
  measurement_interval_sec: number;
  measurement_sensors: number;
  measurement_protective_earth: number;
  measurement_pulldown_resistance: number;
};

export const CONFIG_PATH = 'config/device_config.lua';

export const initialForm = (
  device: ConfigDevice,
  peSwitched: boolean,
): DeviceConfigForm => ({
  wifi_ssid: '',
  wifi_pwd: '',
  device_model: 'smart',
  device_version: '',
  device_project_id: device.project_id != null ? String(device.project_id) : '',
  device_hash: device.raw_hash || '',
  measurement_interval_sec: device.data_interval || 3600,
  measurement_sensors: 16,
  measurement_protective_earth: peSwitched ? 1 : 0,
  measurement_pulldown_resistance: device.pull_resistance ?? 136,
});

const sectionContent = (lua: string, section: string) => {
  const match = lua.match(
    new RegExp(`${section}\\s*=\\s*\\{([\\s\\S]*?)\\}`, 'i'),
  );
  return match ? match[1] : '';
};

const getStringField = (sectionBody: string, key: string) => {
  const match = sectionBody.match(new RegExp(`${key}\\s*=\\s*"([^"]*)"`, 'i'));
  return match ? match[1] : '';
};

const getNumberField = (sectionBody: string, key: string, fallback = 0) => {
  const match = sectionBody.match(new RegExp(`${key}\\s*=\\s*(-?\\d+)`, 'i'));
  if (!match) {
    return fallback;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const parseConfigContent = (
  lua: string,
  current: DeviceConfigForm,
): DeviceConfigForm => {
  const wifi = sectionContent(lua, 'wifi');
  const device = sectionContent(lua, 'device');
  const measurement = sectionContent(lua, 'measurement');

  return {
    wifi_ssid: getStringField(wifi, 'ssid') || current.wifi_ssid,
    wifi_pwd: getStringField(wifi, 'pwd') || current.wifi_pwd,
    device_model: getStringField(device, 'model') || current.device_model,
    device_version: getStringField(device, 'version') || current.device_version,
    device_project_id:
      getStringField(device, 'project_id') || current.device_project_id,
    device_hash: getStringField(device, 'device_hash') || current.device_hash,
    measurement_interval_sec: getNumberField(
      measurement,
      'interval_sec',
      current.measurement_interval_sec,
    ),
    measurement_sensors: getNumberField(
      measurement,
      'sensors',
      current.measurement_sensors,
    ),
    measurement_protective_earth: getNumberField(
      measurement,
      'protective_earth',
      current.measurement_protective_earth,
    ),
    measurement_pulldown_resistance: getNumberField(
      measurement,
      'pulldown_resistance',
      current.measurement_pulldown_resistance,
    ),
  };
};

export const toLuaConfig = (config: DeviceConfigForm) => `return {
  wifi = {
    ssid = "${config.wifi_ssid}",
    pwd = "${config.wifi_pwd}"
  },
  device = {
    model = "${config.device_model}",
    version = "${config.device_version}",
    project_id = "${config.device_project_id}",
    device_hash = "${config.device_hash}"
  },
  measurement = {
    pulldown_resistance = ${config.measurement_pulldown_resistance},
    interval_sec = ${config.measurement_interval_sec},
    sensors = ${config.measurement_sensors},
    protective_earth = ${config.measurement_protective_earth}
  }
}
`;
