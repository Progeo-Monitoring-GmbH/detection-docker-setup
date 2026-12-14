/**
 * The inventory of the measuring modules (backend werk/modules.py): every
 * module the backend has heard of - by a site measurement, a QR code, a
 * reservation or a production entry - and those staff added before their
 * first use. The ID is the module's (last 3 bytes of its MAC: XIAO-R-A1B2C3).
 */

export const MEASURING_MODULES_URL = '/v1/werk/messmodule/';
export const measuringModuleUrl = (modul: string) => `${MEASURING_MODULES_URL}${encodeURIComponent(modul)}/`;

export const MODULE_USES = ['werk', 'baustelle'] as const;
export type ModuleUse = (typeof MODULE_USES)[number] | '';

/** A row of GET /v1/werk/messmodule/. */
export type MeasuringModule = {
  modul: string;
  name: string;
  hardware: string;
  einsatz: ModuleUse;
  notizen: string;
  firmware: string | null;
  akku_mv: number | null;
  zuerst_gesehen: string | null;
  zuletzt_gesehen: string | null;
  zuletzt_von: string | null;
  messungen: number;
  letzte_messung: string | null;
  /** Who holds it now (reservation) - null: free. */
  verbunden_mit: string | null;
  /** Whose account its QR code logs in - null: none. */
  qr_code_fuer: string | null;
  ausgemustert_am: string | null;
  /** Registered by the backend on first contact, not added by staff. */
  automatisch: boolean;
  angelegt_am: string | null;
};

export type MeasuringModules = { module: MeasuringModule[] };

/** What staff set (POST adds `modul`, PATCH adds `ausgemustert`). */
export type ModuleFields = {
  name: string;
  hardware: string;
  einsatz: ModuleUse;
  notizen: string;
};

export type ModuleStatus = 'aktiv' | 'neu' | 'ausgemustert';

/** Retired; else "neu" while an auto-registered module has no name yet. */
export const moduleStatus = (module: MeasuringModule): ModuleStatus => {
  if (module.ausgemustert_am) {
    return 'ausgemustert';
  }
  return module.automatisch && !module.name ? 'neu' : 'aktiv';
};

/** 3712 -> "3,71 V" (de) - the battery as the module reported it last. */
export const formatBattery = (mv: number | null, language: string): string =>
  mv == null
    ? '–'
    : `${(mv / 1000).toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} V`;
