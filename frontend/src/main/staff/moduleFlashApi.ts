/**
 * The display measuring modules (ESP32S3_LCD349_Rx) on /staff/messmodule/:
 * their configurations and flashing (backend werk/module_configs.py,
 * docs/specs/messmodul_lcd349.md). Staff only, as the endpoints.
 */
import type { ModuleUse } from './measuringModules';

export const MODULE_CONFIGS_URL = '/v1/werk/modul-konfig/';
export const moduleConfigUrl = (id: number) => `${MODULE_CONFIGS_URL}${id}/`;
export const LCD349_FIRMWARE_URL = '/v1/werk/lcd349/firmware/';
export const firmwareFileUrl = (bundle: string) => `${LCD349_FIRMWARE_URL}${encodeURIComponent(bundle)}/`;
const moduleUrl = (modul: string) => `/v1/werk/messmodule/${encodeURIComponent(modul)}/`;
export const flashUrl = (modul: string) => `${moduleUrl(modul)}flash/`;
export const flashResultUrl = (modul: string, flash: number) => `${moduleUrl(modul)}flash/${flash}/ergebnis/`;
export const moduleHistoryUrl = (modul: string) => `${moduleUrl(modul)}verlauf/`;

/** The hardware the backend notes for a flashed display module. */
export const LCD349_HARDWARE = 'ESP32S3_LCD349_Rx';
/** The module's limits (firmware src/main.cpp, backend module_configs.py). */
export const MAX_NETWORKS = 5;

/** A row of GET /v1/werk/modul-konfig/ - network names only, never a password. */
export type ModuleConfig = {
  id: number;
  name: string;
  einsatz: ModuleUse;
  notizen: string;
  wlan: { ssid: string }[];
  version: number;
  archiviert_am: string | null;
  geaendert_am: string | null;
  geaendert_von: string | null;
  /** Modules whose newest successful flash used it. */
  module: number;
};

export type ModuleConfigs = { konfigurationen: ModuleConfig[] };

/** A network as sent: pwd null keeps the stored password (PATCH). */
export type NetworkInput = { ssid: string; pwd: string | null };

export type FirmwareBundle = {
  id: string;
  release: string | null;
  firmware: string | null;
  created: string | null;
  channels: string[];
  latest_in: string[];
  size: number;
  sha256: string;
  /** "<key id>:<base64 Ed25519 signature>" of the zip. */
  sig: string;
};

export type FirmwareBundles = { bundles: FirmwareBundle[]; vorgabe: string | null };

/** POST .../flash/: the line for the module's console - it holds the module's token and the passwords. */
export type FlashStart = { flash: number; modul: string; config_line: string; server: string };

export type FlashRow = {
  id: number;
  konfig: number | null;
  konfig_name: string;
  konfig_version: number;
  bundle: string;
  firmware: string;
  gemeldete_firmware: string | null;
  gestartet_am: string | null;
  gestartet_von: string | null;
  beendet_am: string | null;
  ok: boolean | null;
  fehler: string | null;
};

export type UploadRow = {
  id: string;
  gemessen_am: string | null;
  empfangen_am: string | null;
  quelle: string;
  r_ohm: number | null;
  r_status: string;
  bereich: string;
  akku_mv: number | null;
  bestanden: boolean | null;
  firmware: string;
};

export type ModuleHistory = {
  modul: string;
  uploads: UploadRow[];
  uploads_gesamt: number;
  flashes: FlashRow[];
  tokens: { angelegt_am: string | null; zuletzt_benutzt: string | null; flash: number | null }[];
};
