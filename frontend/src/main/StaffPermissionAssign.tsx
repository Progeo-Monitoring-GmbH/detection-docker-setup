import { useMemo, useState } from 'react';
import { Button, Card, Form, Spinner } from 'react-bootstrap';
import { ArrowLeft, ArrowRight } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { childTestId } from '../testIds';
import { AccountLegend, type AccountLegendEntry } from './staffAccounts';
import {
  permissionLabelOf,
  type PermissionDef,
  type StaffUser,
} from './staffAdminData';
import {
  assignableUsers,
  filterAssignable,
  hasMoves,
  holderCount,
  moveUsers,
  NO_ASSIGN_FILTERS,
  NO_MOVES,
  pruneMoves,
  splitByPermission,
  type AssignFilters,
  type AssignRow,
  type PendingMoves,
} from './staffAssignMoves';
import { grantablePermissionGroups } from './staffPermissions';
import {
  AssignTable,
  PermissionPicker,
  type PickerSection,
} from './StaffPermissionAssignParts';
import { useAssignPermission } from './useStaffUsers';
import './StaffPermissionAssign.css';

/*
 * "Rechte vergeben" of /staff/ (superusers): pick one permission, move users
 * between "without" and "with" it, save all moves at once.
 */

const TEST_ID = 'staff-assign';

type Props = {
  users: StaffUser[];
  permissionDefs: PermissionDef[];
  grantableCodes: string[];
  loading: boolean;
  /** The legend of the user table - same colours, same account filter values. */
  legend: AccountLegendEntry[];
  withoutAccount: number;
  accountColorOf: (id: number) => string;
  /** Reloads the users (after saving). */
  fetchUsers: () => void;
};

/** The groups of the picker, "Other" last - like the permission editor. */
const usePickerSections = (
  permissionDefs: PermissionDef[],
  grantableCodes: string[],
): PickerSection[] => {
  const { t } = useTranslation();
  return useMemo(() => {
    const { groups, ungrouped } = grantablePermissionGroups(
      permissionDefs,
      grantableCodes,
    );
    return [
      ...groups.map((group) => ({
        id: group.id,
        label: t(group.labelKey),
        definitions: group.definitions,
      })),
      ...(ungrouped.length
        ? [{ id: 'ungrouped', label: t('staff_permission_group_other'), definitions: ungrouped }]
        : []),
    ];
  }, [permissionDefs, grantableCodes, t]);
};

/** The ticked rows of both sides; moving takes only the ticked rows shown. */
const useSideSelection = () => {
  const [without, setWithout] = useState<Set<number>>(new Set());
  const [holders, setHolders] = useState<Set<number>>(new Set());
  const clear = () => {
    setWithout(new Set());
    setHolders(new Set());
  };
  return { without, setWithout, holders, setHolders, clear };
};

const shownTicked = (rows: AssignRow[], ticked: ReadonlySet<number>) =>
  rows.filter((row) => ticked.has(row.id)).map((row) => row.id);

/** Kunde (the account legend), role and text above both lists. */
const AssignFilterBar = ({
  filters,
  onChange,
  legend,
  withoutAccount,
}: {
  filters: AssignFilters;
  onChange: (next: AssignFilters) => void;
  legend: AccountLegendEntry[];
  withoutAccount: number;
}) => {
  const { t } = useTranslation();
  return (
    <div className="staff-assign-filters">
      <div className="staff-assign-filter-row">
        <Form.Control
          size="sm"
          type="search"
          placeholder={t('staff_filter_text')}
          aria-label={t('staff_filter_text')}
          value={filters.text}
          onChange={(event) => onChange({ ...filters, text: event.target.value })}
          data-testid={childTestId(TEST_ID, 'filter-text')}
        />
        <Form.Select
          size="sm"
          aria-label={t('staff_filter_all_roles')}
          value={filters.role}
          onChange={(event) =>
            onChange({ ...filters, role: event.target.value as AssignFilters['role'] })
          }
          data-testid={childTestId(TEST_ID, 'filter-role')}
        >
          <option value="">{t('staff_filter_all_roles')}</option>
          <option value="staff">{t('staff_badge_staff')}</option>
          <option value="user">{t('staff_badge_user')}</option>
        </Form.Select>
      </div>
      <AccountLegend
        entries={legend}
        withoutAccount={withoutAccount}
        selected={filters.account}
        onSelect={(value) => onChange({ ...filters, account: value })}
      />
    </div>
  );
};

/** The move buttons between the two lists. */
const MoveButtons = ({
  grantCount,
  revokeCount,
  onGrant,
  onRevoke,
}: {
  grantCount: number;
  revokeCount: number;
  onGrant: () => void;
  onRevoke: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="staff-assign-moves">
      <Button
        variant="primary"
        onClick={onGrant}
        disabled={grantCount === 0}
        data-testid={childTestId(TEST_ID, 'grant')}
      >
        {t('staff_bulk_grant')}
        <ArrowRight className="ms-2" aria-hidden="true" />
      </Button>
      <Button
        variant="outline-danger"
        onClick={onRevoke}
        disabled={revokeCount === 0}
        data-testid={childTestId(TEST_ID, 'revoke')}
      >
        <ArrowLeft className="me-2" aria-hidden="true" />
        {t('staff_bulk_revoke')}
      </Button>
      <small className="text-muted text-center">{t('staff_assign_move_hint')}</small>
    </div>
  );
};

const StaffPermissionAssign = ({
  users,
  permissionDefs,
  grantableCodes,
  loading,
  legend,
  withoutAccount,
  accountColorOf,
  fetchUsers,
}: Props) => {
  const { t } = useTranslation();
  const { assignBusy, saveAssignment } = useAssignPermission(fetchUsers);
  const sections = usePickerSections(permissionDefs, grantableCodes);
  const assignable = useMemo(() => assignableUsers(users), [users]);
  const [picked, setPicked] = useState('');
  const code = picked || sections[0]?.definitions[0]?.code || '';
  const [rawMoves, setMoves] = useState<PendingMoves>(NO_MOVES);
  // A reload (after saving, also half saved) drops the moves already done.
  const moves = useMemo(
    () => pruneMoves(assignable, code, rawMoves),
    [assignable, code, rawMoves],
  );
  const [filters, setFilters] = useState<AssignFilters>(NO_ASSIGN_FILTERS);
  const [switchTo, setSwitchTo] = useState<string | null>(null);
  const ticked = useSideSelection();

  const shownUsers = useMemo(
    () => filterAssignable(assignable, filters),
    [assignable, filters],
  );
  const { without, holders } = useMemo(
    () => splitByPermission(shownUsers, code, moves),
    [shownUsers, code, moves],
  );
  const holdersOf = (other: string) => holderCount(assignable, other);
  const label = permissionLabelOf(permissionDefs, code);

  const pick = (next: string) => {
    setPicked(next);
    setMoves(NO_MOVES);
    ticked.clear();
  };
  const requestPick = (next: string) => {
    if (next === code) {
      return;
    }
    if (hasMoves(moves)) {
      setSwitchTo(next);
    } else {
      pick(next);
    }
  };
  const move = (ids: number[], toHolders: boolean) => {
    setMoves(moveUsers(assignable, code, moves, ids, toHolders));
    ticked.clear();
  };
  const save = () =>
    saveAssignment(code, [...moves.grant], [...moves.revoke], () => {
      setMoves(NO_MOVES);
      ticked.clear();
    });

  const toGrant = shownTicked(without, ticked.without);
  const toRevoke = shownTicked(holders, ticked.holders);

  return (
    <Card className="border-0 shadow-sm my-4" data-testid={TEST_ID}>
      <Card.Body className="staff-assign">
        <PermissionPicker
          sections={sections}
          code={code}
          holdersOf={holdersOf}
          total={assignable.length}
          onPick={requestPick}
          testId={childTestId(TEST_ID, 'picker') ?? ''}
        />
        <section className="staff-assign-main">
          <header className="staff-assign-header">
            <h5 className="mb-0" data-testid={childTestId(TEST_ID, 'label')}>
              {label}
            </h5>
            <small className="text-muted">
              <code>{code}</code>
              {' · '}
              {t('staff_assign_holders', {
                count: holdersOf(code),
                total: assignable.length,
              })}
            </small>
            <small className="text-muted d-block">{t('staff_assign_hint')}</small>
          </header>

          <AssignFilterBar
            filters={filters}
            onChange={setFilters}
            legend={legend}
            withoutAccount={withoutAccount}
          />

          {loading ? (
            <div className="d-flex align-items-center gap-2 text-muted py-4">
              <Spinner size="sm" animation="border" />
              {t('staff_loading')}
            </div>
          ) : (
            <div className="staff-assign-lists">
              <AssignTable
                title={t('staff_assign_without', { count: without.length })}
                rows={without}
                selected={ticked.without}
                onSelect={ticked.setWithout}
                movedLabel={t('staff_assign_removed')}
                movedVariant="danger"
                accountColorOf={accountColorOf}
                testId={`${TEST_ID}-without`}
              />
              <MoveButtons
                grantCount={toGrant.length}
                revokeCount={toRevoke.length}
                onGrant={() => move(toGrant, true)}
                onRevoke={() => move(toRevoke, false)}
              />
              <AssignTable
                title={t('staff_assign_with', { count: holders.length })}
                rows={holders}
                selected={ticked.holders}
                onSelect={ticked.setHolders}
                movedLabel={t('staff_assign_new')}
                movedVariant="success"
                accountColorOf={accountColorOf}
                testId={`${TEST_ID}-with`}
              />
            </div>
          )}

          <footer className="staff-assign-footer">
            <span className="me-auto" data-testid={childTestId(TEST_ID, 'summary')}>
              {t('staff_bulk_summary', {
                grant: moves.grant.size,
                revoke: moves.revoke.size,
              })}
            </span>
            <Button
              variant="outline-secondary"
              onClick={() => setMoves(NO_MOVES)}
              disabled={!hasMoves(moves) || assignBusy}
              data-testid={childTestId(TEST_ID, 'discard')}
            >
              {t('staff_assign_discard')}
            </Button>
            <Button
              variant="primary"
              onClick={save}
              disabled={!hasMoves(moves) || assignBusy}
              data-testid={childTestId(TEST_ID, 'save')}
            >
              {assignBusy && <Spinner size="sm" animation="border" className="me-1" />}
              {t('staff_save')}
            </Button>
          </footer>
        </section>
      </Card.Body>

      <ConfirmDialog
        show={switchTo !== null}
        title={t('staff_assign_switch_title')}
        message={t('staff_assign_switch_message', {
          label,
          next: switchTo ? permissionLabelOf(permissionDefs, switchTo) : '',
        })}
        confirmLabel={t('staff_assign_discard')}
        cancelLabel={t('staff_cancel')}
        danger
        onConfirm={() => {
          if (switchTo) {
            pick(switchTo);
          }
          setSwitchTo(null);
        }}
        onCancel={() => setSwitchTo(null)}
        testId={childTestId(TEST_ID, 'switch-dialog')}
      />
    </Card>
  );
};

export default StaffPermissionAssign;
