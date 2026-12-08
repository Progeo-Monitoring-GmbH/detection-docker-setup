import { matchesAccountFilter } from './staffAccounts';
import type { StaffUser } from './staffAdminData';

/*
 * "Rechte vergeben" of /staff/ (StaffPermissionAssign.tsx, superusers): one
 * permission, the users without and with it, moved between the two lists
 * and saved at once. Pure helpers.
 */

/** The moves not saved yet: user ids that get the permission / lose it. */
export type PendingMoves = {
  grant: ReadonlySet<number>;
  revoke: ReadonlySet<number>;
};

export const NO_MOVES: PendingMoves = { grant: new Set(), revoke: new Set() };

export const hasMoves = (moves: PendingMoves) =>
  moves.grant.size > 0 || moves.revoke.size > 0;

/**
 * The users whose permissions are handed out here: active ones without
 * superuser - inactive users hold no permission (the backend says false
 * for all of them), superusers hold every one anyway.
 */
export const assignableUsers = (users: StaffUser[]) =>
  users.filter((user) => user.is_active && !user.is_superuser);

/** How many of `users` hold `code` now (saved state). */
export const holderCount = (users: StaffUser[], code: string) =>
  users.filter((user) => Boolean(user.permissions?.[code])).length;

/** Does `user` hold `code` once the moves are saved? */
export const holdsAfter = (
  user: StaffUser,
  code: string,
  moves: PendingMoves,
) =>
  moves.grant.has(user.id) ||
  (Boolean(user.permissions?.[code]) && !moves.revoke.has(user.id));

export type AssignRow = {
  /** The user's id - DataTable's keyField. */
  id: number;
  user: StaffUser;
  /** On this side only after saving: granted (right) or taken away (left). */
  moved: boolean;
};

/** The users without (`without`) and with (`holders`) `code`, the moves applied. */
export const splitByPermission = (
  users: StaffUser[],
  code: string,
  moves: PendingMoves,
) => {
  const without: AssignRow[] = [];
  const holders: AssignRow[] = [];
  for (const user of users) {
    if (holdsAfter(user, code, moves)) {
      holders.push({ id: user.id, user, moved: moves.grant.has(user.id) });
    } else {
      without.push({ id: user.id, user, moved: moves.revoke.has(user.id) });
    }
  }
  return { without, holders };
};

/**
 * The moves after moving `ids` to the holders (`toHolders`) or away from
 * them. Moving a user back where they were saved cancels their move.
 */
export const moveUsers = (
  users: StaffUser[],
  code: string,
  moves: PendingMoves,
  ids: Iterable<number>,
  toHolders: boolean,
): PendingMoves => {
  const grant = new Set(moves.grant);
  const revoke = new Set(moves.revoke);
  const byId = new Map(users.map((user) => [user.id, user]));
  for (const id of ids) {
    const user = byId.get(id);
    if (!user) {
      continue;
    }
    const heldBefore = Boolean(user.permissions?.[code]);
    if (toHolders) {
      revoke.delete(id);
      if (!heldBefore) {
        grant.add(id);
      }
    } else {
      grant.delete(id);
      if (heldBefore) {
        revoke.add(id);
      }
    }
  }
  return { grant, revoke };
};

/**
 * The moves that still change something once `users` were reloaded: a grant
 * already held, a removal already gone (half saved, or saved elsewhere) and
 * users no longer listed drop out.
 */
export const pruneMoves = (
  users: StaffUser[],
  code: string,
  moves: PendingMoves,
): PendingMoves => {
  const held = new Map(
    users.map((user) => [user.id, Boolean(user.permissions?.[code])]),
  );
  const grant = [...moves.grant].filter((id) => held.get(id) === false);
  const revoke = [...moves.revoke].filter((id) => held.get(id) === true);
  return grant.length === moves.grant.size && revoke.length === moves.revoke.size
    ? moves
    : { grant: new Set(grant), revoke: new Set(revoke) };
};

export type AssignFilters = {
  text: string;
  /** '' = all, an account id or NO_ACCOUNT (staffAccounts.tsx). */
  account: string;
  role: '' | 'staff' | 'user';
};

export const NO_ASSIGN_FILTERS: AssignFilters = {
  text: '',
  account: '',
  role: '',
};

/** The users the filters let through - the text in the login name, address and account names. */
export const filterAssignable = (users: StaffUser[], filters: AssignFilters) => {
  const needle = filters.text.trim().toLowerCase();
  return users.filter(
    (user) =>
      matchesAccountFilter(user, filters.account) &&
      (!filters.role || (filters.role === 'staff') === user.is_staff) &&
      (!needle ||
        [user.username, user.email, ...(user.accounts ?? []).map((a) => a.name)]
          .join(' ')
          .toLowerCase()
          .includes(needle)),
  );
};
