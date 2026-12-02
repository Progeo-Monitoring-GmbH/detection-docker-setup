/** Rows, KPIs and access rules of the Verwaltung (LocationVerwaltungView). */
import type { Severity } from '../components/ui/kit/SeverityBadge';

export type VerwaltungRow = {
  /** verwaltungRowKey - DataTable's keyField. */
  key?: string;
  id: number;
  account_id: number;
  nr: number | null;
  name: string | null;
  city: string | null;
  owner: string | null;
  status: Severity | 'ok';
  // Same query as the rest (LocationViewSet.ADMIN_OVERVIEW_EXTRA_FIELDS).
  plz?: string | null;
  address?: string | null;
  project_type?: number | null;
  purgeable?: boolean | null;
  notifications_disabled?: boolean | null;
  readiness_score?: number | null;
  customer_project_nr?: string | null;
};

/** Location ids are only unique within one account database. */
export const verwaltungRowKey = (
  row: Pick<VerwaltungRow, 'account_id' | 'id'>,
) => `${row.account_id}-${row.id}`;

type Kpis = { ok: number; beobachten: number; alarm: number; kritisch: number };

/** Rows per admin_overview request: the first chunk shows at once, the rest follows. */
export const VERWALTUNG_CHUNK_SIZE = 200;

/** The KPI tiles over the rows loaded so far. */
export const verwaltungKpis = (
  rows: ReadonlyArray<Pick<VerwaltungRow, 'status'>>,
): Kpis => {
  const kpis: Kpis = { ok: 0, beobachten: 0, alarm: 0, kritisch: 0 };
  rows.forEach((row) => {
    kpis[row.status] += 1;
  });
  return kpis;
};

/** Sort order of the status column: worst first when descending. */
export const STATUS_RANK: Record<VerwaltungRow['status'], number> = {
  ok: 0,
  beobachten: 1,
  alarm: 2,
  kritisch: 3,
};

export type VerwaltungAccess = {
  id: number;
  user?: number | null;
  user_name?: string | null;
  user_email?: string | null;
  is_staff?: boolean;
  transport?: number | null;
};

export type AccessUser = {
  id: number;
  username: string;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
};

/** Answer of POST access/invite (backend helper/location_invites.py). */
export type InviteStatus = 'granted' | 'invited' | 'already' | 'staff';

export const INVITE_MESSAGE_KEYS: Record<InviteStatus, string> = {
  granted: 'rechte_invite_granted',
  invited: 'rechte_invite_invited',
  already: 'rechte_invite_already',
  staff: 'rechte_invite_staff',
};

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "First Last (mail)" - the username when the name is empty. */
export const accessUserLabel = (user: AccessUser): string => {
  const name =
    [user.first_name, user.last_name].filter(Boolean).join(' ').trim() ||
    user.username;
  return user.email && user.email !== name ? `${name} (${user.email})` : name;
};

/** The picker's users without access yet, narrowed by `filter` (name, username, mail). */
export const pickableUsers = (
  users: AccessUser[],
  rules: Array<{ user?: number | null }>,
  filter: string,
) => {
  const needle = filter.trim().toLowerCase();
  return users.filter(
    (user) =>
      !rules.some((rule) => rule.user === user.id) &&
      (!needle ||
        [user.username, user.first_name, user.last_name, user.email].some(
          (value) => (value || '').toLowerCase().includes(needle),
        )),
  );
};

export const STATUS_FILTERS: Array<{ value: string; labelKey: string }> = [
  { value: 'Alle', labelKey: 'verwaltung_filter_all' },
  { value: 'kritisch', labelKey: 'ui_severity_kritisch' },
  { value: 'alarm', labelKey: 'ui_severity_alarm' },
  { value: 'beobachten', labelKey: 'ui_severity_beobachten' },
  { value: 'ok', labelKey: 'verwaltung_filter_ok' },
];
