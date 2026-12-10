import { describe, expect, it } from 'vitest';

import type { StaffUser } from './staffAdminData';
import {
  assignableUsers,
  changeCounts,
  changeOf,
  changeRequests,
  changesPerCode,
  filterAssignable,
  holderCount,
  holdsAfter,
  NO_ASSIGN_FILTERS,
  NO_CHANGES,
  pruneChanges,
  setHolding,
  toggleHolding,
} from './staffAssignMoves';

const VAULT = 'module_vault_enabled';
const BUG = 'module_bugreport_enabled';

const user = (id: number, codes: string[], extra: Partial<StaffUser> = {}): StaffUser => ({
  id,
  username: `nutzer${id}@progeo.com`,
  email: `nutzer${id}@progeo.com`,
  is_staff: false,
  is_superuser: false,
  is_active: true,
  permissions: Object.fromEntries(codes.map((code) => [code, true])),
  grantable: {},
  ...extra,
});

const USERS = [user(1, []), user(2, [VAULT]), user(3, [VAULT, BUG])];

describe('assignableUsers', () => {
  it('leaves out superusers and inactive users', () => {
    const users = [user(1, []), user(2, [VAULT], { is_superuser: true }), user(3, [], { is_active: false })];
    expect(assignableUsers(users).map((entry) => entry.id)).toEqual([1]);
    expect(holderCount(USERS, VAULT)).toBe(2);
  });
});

describe('collecting changes', () => {
  it('collects changes of several permissions and users', () => {
    let changes = toggleHolding(USERS, NO_CHANGES, USERS[0], VAULT);
    changes = toggleHolding(USERS, changes, USERS[2], BUG);
    changes = setHolding(USERS, changes, [1, 2], BUG, true);

    expect(changeOf(changes, 1, VAULT)).toBe('grant');
    expect(changeOf(changes, 3, BUG)).toBe('revoke');
    expect(changeOf(changes, 2, BUG)).toBe('grant');
    expect(changeOf(changes, 2, VAULT)).toBeNull();
    expect(holdsAfter(USERS[0], BUG, changes)).toBe(true);
    expect(changeCounts(changes)).toEqual({ grant: 3, revoke: 1, users: 3 });
    expect([...changesPerCode(changes)]).toEqual([[VAULT, 1], [BUG, 3]]);
  });

  it('drops a change set back to the saved state', () => {
    const granted = toggleHolding(USERS, NO_CHANGES, USERS[0], VAULT);
    expect(toggleHolding(USERS, granted, USERS[0], VAULT).size).toBe(0);
    // Setting what a user holds anyway is no change.
    expect(setHolding(USERS, NO_CHANGES, [2, 3], VAULT, true).size).toBe(0);
  });

  it('prunes what a reload shows as done, else keeps the same object', () => {
    const changes = setHolding(USERS, NO_CHANGES, [1], VAULT, true);
    expect(pruneChanges(USERS, changes)).toBe(changes);

    const reloaded = [user(1, [VAULT]), USERS[1], USERS[2]];
    expect(pruneChanges(reloaded, changes).size).toBe(0);
    expect(pruneChanges([USERS[1]], changes).size).toBe(0);
  });

  it('turns the changes into the backend batch - users with equal changes share an entry', () => {
    let changes = setHolding(USERS, NO_CHANGES, [1, 2], BUG, true);
    changes = setHolding(USERS, changes, [3], VAULT, false);

    expect(changeRequests(changes)).toEqual([
      { user_ids: [1, 2], grant: [BUG], revoke: [] },
      { user_ids: [3], grant: [], revoke: [VAULT] },
    ]);
  });
});

describe('filterAssignable', () => {
  it('filters by text, role and changes - whatever the users hold', () => {
    const users = [
      user(1, [], { accounts: [{ id: 7, name: 'Bauhof Nord' }] }),
      user(2, [VAULT], { is_staff: true }),
      user(3, []),
    ];
    const ids = (filters: Partial<typeof NO_ASSIGN_FILTERS>, changes = NO_CHANGES) =>
      filterAssignable(users, { ...NO_ASSIGN_FILTERS, ...filters }, changes).map((entry) => entry.id);

    expect(ids({})).toEqual([1, 2, 3]);
    expect(ids({ text: 'bauhof' })).toEqual([1]);
    expect(ids({ role: 'staff' })).toEqual([2]);
    expect(ids({ role: 'user' })).toEqual([1, 3]);
    expect(ids({ changedOnly: true }, setHolding(users, NO_CHANGES, [3], VAULT, true))).toEqual([3]);
  });
});
