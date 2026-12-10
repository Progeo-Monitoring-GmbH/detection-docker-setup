import { matchesAccountFilter } from './staffAccounts';
import type { StaffUser } from './staffAdminData';

/*
 * "Rechte vergeben" of /staff/ (StaffPermissionAssign.tsx, superusers): a
 * matrix of users and the permissions picked as its columns. Every click
 * is collected - for any permission, any user - and all of it saved at
 * once. Pure helpers.
 */

/** The changes not saved yet: per user id, per permission code whether the
 * user is to hold it (true: granted, false: taken away). Only real changes -
 * a user set back to the saved state drops out. */
export type PendingChanges = ReadonlyMap<number, ReadonlyMap<string, boolean>>;

export const NO_CHANGES: PendingChanges = new Map();

export const hasChanges = (changes: PendingChanges) => changes.size > 0;

/**
 * The users whose permissions are handed out here: active ones without
 * superuser - inactive users hold no permission (the backend says false
 * for all of them), superusers hold every one anyway.
 */
export const assignableUsers = (users: StaffUser[]) =>
  users.filter((user) => user.is_active && !user.is_superuser);

/** Does `user` hold `code` now (saved state)? */
export const holdsNow = (user: StaffUser, code: string) => Boolean(user.permissions?.[code]);

/** How many of `users` hold `code` now (saved state). */
export const holderCount = (users: StaffUser[], code: string) =>
  users.filter((user) => holdsNow(user, code)).length;

/** The pending change of one cell: 'grant', 'revoke' or null. */
export const changeOf = (changes: PendingChanges, userId: number, code: string) => {
  const wanted = changes.get(userId)?.get(code);
  if (wanted === undefined) {
    return null;
  }
  return wanted ? 'grant' : 'revoke';
};

/** Does `user` hold `code` once the changes are saved? */
export const holdsAfter = (user: StaffUser, code: string, changes: PendingChanges) =>
  changes.get(user.id)?.get(code) ?? holdsNow(user, code);

/**
 * The changes after setting `code` of the users `ids` to `wanted` - a user
 * whose saved state that is loses the change instead.
 */
export const setHolding = (
  users: StaffUser[],
  changes: PendingChanges,
  ids: Iterable<number>,
  code: string,
  wanted: boolean,
): PendingChanges => {
  const byId = new Map(users.map((user) => [user.id, user]));
  const next = new Map(changes);
  for (const id of ids) {
    const user = byId.get(id);
    if (!user) {
      continue;
    }
    const codes = new Map(next.get(id) ?? []);
    if (holdsNow(user, code) === wanted) {
      codes.delete(code);
    } else {
      codes.set(code, wanted);
    }
    if (codes.size) {
      next.set(id, codes);
    } else {
      next.delete(id);
    }
  }
  return next;
};

/** The changes after one click on a cell: the other state than shown now. */
export const toggleHolding = (users: StaffUser[], changes: PendingChanges, user: StaffUser, code: string) =>
  setHolding(users, changes, [user.id], code, !holdsAfter(user, code, changes));

/**
 * The changes that still change something once `users` were reloaded: a
 * grant already held, a removal already gone (saved elsewhere meanwhile)
 * and users no longer listed drop out. The same object if nothing dropped.
 */
export const pruneChanges = (users: StaffUser[], changes: PendingChanges): PendingChanges => {
  const byId = new Map(users.map((user) => [user.id, user]));
  let dropped = false;
  const next = new Map<number, ReadonlyMap<string, boolean>>();
  changes.forEach((codes, id) => {
    const user = byId.get(id);
    const kept = new Map([...codes].filter(([code, wanted]) => user && holdsNow(user, code) !== wanted));
    dropped ||= kept.size !== codes.size;
    if (kept.size) {
      next.set(id, kept.size === codes.size ? codes : kept);
    }
  });
  return dropped ? next : changes;
};

/** How many grants and removals are pending, for how many users. */
export const changeCounts = (changes: PendingChanges) => {
  let grant = 0;
  let revoke = 0;
  changes.forEach((codes) =>
    codes.forEach((wanted) => {
      if (wanted) {
        grant += 1;
      } else {
        revoke += 1;
      }
    }),
  );
  return { grant, revoke, users: changes.size };
};

/** Per permission code how many changes are pending (the picker's dots). */
export const changesPerCode = (changes: PendingChanges) => {
  const counts = new Map<string, number>();
  changes.forEach((codes) => codes.forEach((_, code) => counts.set(code, (counts.get(code) ?? 0) + 1)));
  return counts;
};

export type ChangeRequest = { user_ids: number[]; grant: string[]; revoke: string[] };

/**
 * The changes as the backend's batch ({changes: [...]}, saved together):
 * users with the same grants and removals share one entry.
 */
export const changeRequests = (changes: PendingChanges): ChangeRequest[] => {
  const bySignature = new Map<string, ChangeRequest>();
  changes.forEach((codes, id) => {
    const grant = [...codes].filter(([, wanted]) => wanted).map(([code]) => code).sort();
    const revoke = [...codes].filter(([, wanted]) => !wanted).map(([code]) => code).sort();
    const signature = `${grant.join(',')}|${revoke.join(',')}`;
    const entry = bySignature.get(signature) ?? { user_ids: [], grant, revoke };
    entry.user_ids.push(id);
    bySignature.set(signature, entry);
  });
  return [...bySignature.values()];
};

export type AssignFilters = {
  text: string;
  /** '' = all, an account id or NO_ACCOUNT (staffAccounts.tsx). */
  account: string;
  role: '' | 'staff' | 'user';
  /** Only the users with changes not saved yet. */
  changedOnly: boolean;
};

export const NO_ASSIGN_FILTERS: AssignFilters = {
  text: '',
  account: '',
  role: '',
  changedOnly: false,
};

/** The users the filters let through - whether they hold a permission or
 * not; the text in the login name, address and account names. */
export const filterAssignable = (
  users: StaffUser[],
  filters: AssignFilters,
  changes: PendingChanges = NO_CHANGES,
) => {
  const needle = filters.text.trim().toLowerCase();
  return users.filter(
    (user) =>
      (!filters.changedOnly || changes.has(user.id)) &&
      matchesAccountFilter(user, filters.account) &&
      (!filters.role || (filters.role === 'staff') === user.is_staff) &&
      (!needle ||
        [user.username, user.email, ...(user.accounts ?? []).map((a) => a.name)]
          .join(' ')
          .toLowerCase()
          .includes(needle)),
  );
};
