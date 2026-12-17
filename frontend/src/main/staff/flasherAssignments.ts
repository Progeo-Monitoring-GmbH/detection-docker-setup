/**
 * /staff/flasher/ - which device profiles and routers of the LUA Flasher app
 * staff assigned to which user (progeo/flasher/assignments.py). The user's
 * app loads them on its own (GET /v1/flasher/assigned/).
 */

export const ASSIGNMENTS_URL = '/v1/flasher/assignments/';
export const REMOVE_ASSIGNMENTS_URL = '/v1/flasher/assignments/remove/';

export type FlasherUser = {
  id: number;
  username: string;
  name: string;
  email: string;
  staff: boolean;
  superuser: boolean;
  /** Holds module_flasher_enabled: may also upload from the app. */
  flasher: boolean;
  /** Holds module_routers_credentials: reads every router's credentials. */
  credentials: boolean;
};

/** A profile without its configuration - no secret reaches the portal. */
export type FlasherProfileRow = {
  id: string;
  name: string;
  kind: 'lua' | 'm5' | 'lcd349';
  project_id: string;
  device_hash: string | null;
  version: number;
  updated_at: string | null;
};

export type FlasherRouterRow = {
  serial: string;
  model: string | null;
  ssid: string | null;
  note: string | null;
  last_seen: string | null;
  has_credentials: boolean;
};

export type FlasherAssignment = {
  id: number;
  user: number;
  username: string;
  kind: 'profile' | 'router';
  profile_id: string | null;
  profile_name: string | null;
  profile_kind: 'lua' | 'm5' | 'lcd349' | null;
  project_id: string | null;
  profile_deleted: boolean;
  serial: string | null;
  router_model: string | null;
  include_credentials: boolean;
  assigned_at: string | null;
  assigned_by: string | null;
};

export type AssignmentsOverview = {
  assignments: FlasherAssignment[];
  users: FlasherUser[];
  profiles: FlasherProfileRow[];
  routers: FlasherRouterRow[];
};

export type AssignRequest = {
  user: number;
  profiles: string[];
  routers: string[];
  include_credentials: boolean;
};

/** How many assignments each user has. */
export const assignmentCounts = (assignments: FlasherAssignment[]) => {
  const counts = new Map<number, number>();
  for (const row of assignments) {
    counts.set(row.user, (counts.get(row.user) ?? 0) + 1);
  }
  return counts;
};

/** The profiles and routers not yet assigned to `userId` - what can be added. */
export const assignable = (overview: AssignmentsOverview, userId: number) => {
  const mine = overview.assignments.filter((row) => row.user === userId);
  const profileIds = new Set(mine.map((row) => row.profile_id));
  const serials = new Set(mine.map((row) => row.serial));
  return {
    profiles: overview.profiles.filter((row) => !profileIds.has(row.id)),
    routers: overview.routers.filter((row) => !serials.has(row.serial)),
  };
};

/** What an assignment points to, as one line ("7011-01" / "6009511745"). */
export const assignmentTarget = (row: FlasherAssignment) =>
  row.kind === 'profile' ? (row.profile_name ?? '') : (row.serial ?? '');
