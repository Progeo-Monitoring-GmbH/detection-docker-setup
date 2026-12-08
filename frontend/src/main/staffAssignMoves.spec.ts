import { describe, expect, it } from 'vitest';

import type { StaffUser } from './staffAdminData';
import {
  assignableUsers,
  filterAssignable,
  holderCount,
  moveUsers,
  NO_ASSIGN_FILTERS,
  NO_MOVES,
  pruneMoves,
  splitByPermission,
} from './staffAssignMoves';

const CODE = 'module_vault_enabled';

const user = (
  id: number,
  holds: boolean,
  extra: Partial<StaffUser> = {},
): StaffUser => ({
  id,
  username: `nutzer${id}@progeo.com`,
  email: `nutzer${id}@progeo.com`,
  is_staff: false,
  is_superuser: false,
  is_active: true,
  permissions: holds ? { [CODE]: true } : {},
  grantable: {},
  ...extra,
});

const ids = (rows: { id: number }[]) => rows.map((row) => row.id);

describe('assignableUsers', () => {
  it('leaves out superusers and inactive users', () => {
    const users = [
      user(1, false),
      user(2, true, { is_superuser: true }),
      user(3, false, { is_active: false }),
    ];
    expect(ids(assignableUsers(users))).toEqual([1]);
  });
});

describe('splitByPermission / moveUsers', () => {
  const users = [user(1, false), user(2, true), user(3, true)];

  it('splits by the saved state without moves', () => {
    const { without, holders } = splitByPermission(users, CODE, NO_MOVES);
    expect(ids(without)).toEqual([1]);
    expect(ids(holders)).toEqual([2, 3]);
    expect(holders.every((row) => !row.moved)).toBe(true);
    expect(holderCount(users, CODE)).toBe(2);
  });

  it('moves users across and marks them as moved', () => {
    let moves = moveUsers(users, CODE, NO_MOVES, [1], true);
    moves = moveUsers(users, CODE, moves, [3], false);
    expect([...moves.grant]).toEqual([1]);
    expect([...moves.revoke]).toEqual([3]);

    const { without, holders } = splitByPermission(users, CODE, moves);
    expect(ids(without)).toEqual([3]);
    expect(ids(holders)).toEqual([1, 2]);
    expect(without[0].moved).toBe(true);
    expect(holders.find((row) => row.id === 1)?.moved).toBe(true);
    expect(holders.find((row) => row.id === 2)?.moved).toBe(false);
  });

  it('cancels a move when the user goes back where they were', () => {
    let moves = moveUsers(users, CODE, NO_MOVES, [1, 3], true);
    expect([...moves.grant]).toEqual([1]);
    moves = moveUsers(users, CODE, moves, [1], false);
    moves = moveUsers(users, CODE, moves, [3], false);
    moves = moveUsers(users, CODE, moves, [3], true);
    expect(moves.grant.size).toBe(0);
    expect(moves.revoke.size).toBe(0);
  });
});

describe('pruneMoves', () => {
  it('drops the moves a reload shows as done', () => {
    const moves = { grant: new Set([1, 2]), revoke: new Set([3, 4]) };
    // 1 got it meanwhile, 4 lost it, 2 is gone from the list.
    const reloaded = [user(1, true), user(3, true), user(4, false)];
    const pruned = pruneMoves(reloaded, CODE, moves);
    expect([...pruned.grant]).toEqual([]);
    expect([...pruned.revoke]).toEqual([3]);
  });

  it('keeps the same object when nothing changed', () => {
    const moves = { grant: new Set([1]), revoke: new Set<number>() };
    expect(pruneMoves([user(1, false)], CODE, moves)).toBe(moves);
  });
});

describe('filterAssignable', () => {
  const users = [
    user(1, false, { accounts: [{ id: 7, name: 'Dachbau Falkenhain' }] }),
    user(2, false, { is_staff: true }),
    user(3, false),
  ];

  it('filters by text (also account names), role and account', () => {
    expect(ids(filterAssignable(users, NO_ASSIGN_FILTERS))).toEqual([1, 2, 3]);
    expect(
      ids(filterAssignable(users, { ...NO_ASSIGN_FILTERS, text: 'falken' })),
    ).toEqual([1]);
    expect(
      ids(filterAssignable(users, { ...NO_ASSIGN_FILTERS, role: 'staff' })),
    ).toEqual([2]);
    expect(
      ids(filterAssignable(users, { ...NO_ASSIGN_FILTERS, role: 'user' })),
    ).toEqual([1, 3]);
    expect(
      ids(filterAssignable(users, { ...NO_ASSIGN_FILTERS, account: '7' })),
    ).toEqual([1]);
  });
});
