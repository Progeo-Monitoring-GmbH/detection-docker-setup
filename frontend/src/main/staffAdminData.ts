import { formatDate } from './dateFormat';
import { matchesAccountFilter, type UserAccount } from './staffAccounts';

/* Types and pure helpers of the user administration (StaffAdmin.tsx). */

export type PermissionDef = {
  code: string;
  label: string;
};

export type StaffUser = {
  id: number;
  username: string;
  email: string;
  is_staff: boolean;
  is_superuser: boolean;
  is_active: boolean;
  date_joined?: string | null;
  last_login?: string | null;
  two_factor_enabled?: boolean;
  /** Holds a valid (unexpired, not logged out) refresh token somewhere. */
  logged_in?: boolean;
  /** Newest of those tokens: the last login or renewal (~hourly in an open tab). */
  last_activity?: string | null;
  permissions: Record<string, boolean>;
  grantable: Record<string, boolean>;
  /** The accounts the user is a member of - coloured boxes, see staffAccounts.tsx. */
  accounts?: UserAccount[];
  /** Objects reached by single access beyond those accounts (ProgeoAccess). */
  single_access?: number;
};

export type UsersResponse = {
  users: StaffUser[];
  grantable_codes: string[];
  all_permission_defs: PermissionDef[];
  /** "staff": every user; "customer": a customer admin's - the customers of admin_accounts. */
  scope?: 'staff' | 'customer';
  admin_accounts?: UserAccount[];
  /** The accounts the admin may hand out / take away: staff all, a customer admin their own. */
  account_choices?: UserAccount[];
};

export const EMPTY_RESPONSE: UsersResponse = {
  users: [],
  grantable_codes: [],
  all_permission_defs: [],
};

/** A plausible email address - a new user's login name. */
export const isValidEmail = (input: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim());

/** Compact human-readable label for a permission code. */
const permissionLabel = (code: string): string => {
  const cleaned = code
    .replace(/^module_/, '')
    .replace(/_enabled$/, '')
    .replace(/_/g, ' ')
    .trim();
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
};

/** The label of a permission: its definition's, else made from the code. */
export const permissionLabelOf = (defs: PermissionDef[], code: string) =>
  defs.find((def) => def.code === code)?.label ?? permissionLabel(code);

export const rowPermissions = (user: StaffUser): string[] =>
  Object.keys(user.permissions || {}).filter((code) => user.permissions[code]);

export type Role = 'superuser' | 'staff' | 'user';

export const roleOf = (user: StaffUser): Role =>
  user.is_superuser ? 'superuser' : user.is_staff ? 'staff' : 'user';

/** Sort order of the role column: users, staff, superusers. */
export const ROLE_RANK: Record<Role, number> = { user: 0, staff: 1, superuser: 2 };

export type Filters = {
  text: string;
  role: '' | Role;
  active: '' | 'active' | 'inactive';
  twoFactor: '' | 'on' | 'off';
  session: '' | 'in' | 'out';
  permission: string;
  /** '' = all, an account id, or NO_ACCOUNT (staffAccounts.tsx). */
  account: string;
};

export const NO_FILTERS: Filters = {
  text: '',
  role: '',
  active: '',
  twoFactor: '',
  session: '',
  permission: '',
  account: '',
};

/** Mirrors the backend's DEFAULT_USER_PERMISSIONS (progeo/v1/models.py) -
 * preselected for a new user; the backend applies these regardless. */
export const DEFAULT_NEW_USER_PERMISSIONS = [
  'module_navbar_enabled',
  'module_locations_enabled',
  'module_measurements_enabled',
  'module_notifications_enabled',
  'module_profile_mail_edit',
  'module_status_timeseries_enabled',
  'module_status_sus_leaks_enabled',
];

/** A yes/no filter: '' lets everything through, else the flag has to match. */
const flagMatches = (filter: string, wanted: string, flag: boolean) =>
  !filter || flag === (filter === wanted);

/** The select filters (all but the text) a user passes. */
const matchesSelects = (user: StaffUser, filters: Filters) =>
  (!filters.role || roleOf(user) === filters.role) &&
  flagMatches(filters.active, 'active', user.is_active) &&
  flagMatches(filters.twoFactor, 'on', Boolean(user.two_factor_enabled)) &&
  flagMatches(filters.session, 'in', Boolean(user.logged_in)) &&
  (!filters.permission || Boolean(user.permissions?.[filters.permission])) &&
  matchesAccountFilter(user, filters.account);

/**
 * The users the filters let through; the text is searched in what the row
 * shows (`searchText`, lower case).
 */
export const filterUsers = (
  users: StaffUser[],
  filters: Filters,
  searchText: (user: StaffUser) => string,
) => {
  const needle = filters.text.trim().toLowerCase();
  return users.filter(
    (user) =>
      matchesSelects(user, filters) &&
      (!needle || searchText(user).includes(needle)),
  );
};

/** Everything of a user the text filter searches, lower case. */
export const userSearchText = (
  user: StaffUser,
  defs: PermissionDef[],
  labels: {
    role: string;
    active: string;
    twoFactor: string;
    loggedIn: string;
  },
) => {
  const permissions = rowPermissions(user);
  return [
    String(user.id),
    user.username,
    user.email,
    labels.role,
    labels.active,
    user.two_factor_enabled ? labels.twoFactor : '',
    user.logged_in ? labels.loggedIn : '',
    ...permissions,
    ...permissions.map((code) => permissionLabelOf(defs, code)),
    ...(user.accounts ?? []).map((account) => account.name),
    user.date_joined ? formatDate(user.date_joined) : '',
    user.last_login ? formatDate(user.last_login) : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
};

/** The row actions that ask first - their ConfirmDialog ("staff-user-<action>-dialog"). */
export type UserAction =
  'password' | 'invite' | 'reset-two-factor' | 'impersonate' | 'delete';
export const USER_ACTIONS: Record<
  UserAction,
  { title: string; message: string; confirm: string; danger: boolean }
> = {
  password: {
    title: 'staff_password_confirm_title',
    message: 'staff_password_confirm_body',
    confirm: 'staff_password_confirm_yes',
    danger: true,
  },
  invite: {
    title: 'staff_invite_confirm_title',
    message: 'staff_invite_confirm',
    confirm: 'staff_send_invite',
    danger: false,
  },
  'reset-two-factor': {
    title: 'staff_reset_two_factor_confirm_title',
    message: 'staff_reset_two_factor_confirm',
    confirm: 'staff_reset_two_factor',
    danger: true,
  },
  impersonate: {
    title: 'staff_impersonate_confirm_title',
    message: 'staff_impersonate_confirm',
    confirm: 'staff_impersonate',
    danger: false,
  },
  delete: {
    title: 'staff_delete_confirm_title',
    message: 'staff_delete_confirm',
    confirm: 'staff_delete_user',
    danger: true,
  },
};
