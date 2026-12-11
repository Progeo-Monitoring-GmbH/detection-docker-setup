import { useMemo, useState } from 'react';
import { Badge, Button, Card, Form, Spinner } from 'react-bootstrap';
import { PeopleFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import SearchableDataTable, {
  ROW_CLICK,
  type SearchableColumn,
} from '../components/ui/kit/SearchableDataTable';
import { childTestId } from '../testIds';
import {
  AccountBoxes,
  AccountLegend,
  type AccountLegendEntry,
} from './staffAccounts';
import type { PermissionDef, StaffUser } from './staffAdminData';
import {
  assignableUsers,
  changeCounts,
  changeOf,
  changeRequests,
  changesPerCode,
  filterAssignable,
  hasChanges,
  holdsAfter,
  holdsNow,
  holderCount,
  NO_ASSIGN_FILTERS,
  NO_CHANGES,
  pruneChanges,
  setHolding,
  toggleHolding,
  type AssignFilters,
  type PendingChanges,
} from './staffAssignMoves';
import { grantablePermissionGroups } from './staffPermissions';
import {
  CellToggle,
  PermissionHeader,
  PermissionPicker,
  StateLegend,
  type CellState,
  type PickerSection,
} from './StaffPermissionAssignParts';
import { useAssignPermission } from './useStaffUsers';
import './StaffPermissionAssign.css';

/*
 * "Rechte vergeben" of /staff/ (superusers): the permissions ticked above
 * become the columns of a matrix of users. A click on a cell switches one
 * user's permission, a column's buttons all target users' at once - every
 * change is collected and all of them saved together.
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

type MatrixRow = { id: number; user: StaffUser };

/** The permission groups, "Other" last - like the permission editor; each its own colour. */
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
      ...groups.map((group, index) => ({
        id: group.id,
        label: t(group.labelKey),
        definitions: group.definitions,
        tone: index,
      })),
      ...(ungrouped.length
        ? [
            {
              id: 'ungrouped',
              label: t('staff_permission_group_other'),
              definitions: ungrouped,
              tone: groups.length,
            },
          ]
        : []),
    ];
  }, [permissionDefs, grantableCodes, t]);
};

const cellState = (
  user: StaffUser,
  code: string,
  changes: PendingChanges,
): CellState => {
  const change = changeOf(changes, user.id, code);
  if (change) {
    return change;
  }
  return holdsNow(user, code) ? 'held' : 'none';
};

/** Text, role, "only changed" and Kunde (the account legend) - whether the users hold a permission or not. */
const AssignFilterBar = ({
  filters,
  onChange,
  changedUsers,
  legend,
  withoutAccount,
}: {
  filters: AssignFilters;
  onChange: (next: AssignFilters) => void;
  changedUsers: number;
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
          onChange={(event) =>
            onChange({ ...filters, text: event.target.value })
          }
          data-testid={childTestId(TEST_ID, 'filter-text')}
        />
        <Form.Select
          size="sm"
          aria-label={t('staff_filter_all_roles')}
          value={filters.role}
          onChange={(event) =>
            onChange({
              ...filters,
              role: event.target.value as AssignFilters['role'],
            })
          }
          data-testid={childTestId(TEST_ID, 'filter-role')}
        >
          <option value="">{t('staff_filter_all_roles')}</option>
          <option value="staff">{t('staff_badge_staff')}</option>
          <option value="user">{t('staff_badge_user')}</option>
        </Form.Select>
        <Form.Check
          type="switch"
          id="staff-assign-changed-only"
          className="staff-assign-changed-only"
          label={t('staff_assign_changed_only', { count: changedUsers })}
          checked={filters.changedOnly}
          onChange={(event) =>
            onChange({ ...filters, changedOnly: event.target.checked })
          }
          data-testid={childTestId(TEST_ID, 'filter-changed')}
        />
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

/** The matrix's columns: the user, their accounts, one per picked permission. */
const useMatrixColumns = ({
  definitions,
  toneOf,
  changes,
  total,
  holdersAfter,
  onToggle,
  onAll,
  accountColorOf,
}: {
  definitions: PermissionDef[];
  /** The colour of a permission's group. */
  toneOf: (code: string) => number;
  changes: PendingChanges;
  total: number;
  holdersAfter: (code: string) => number;
  onToggle: (user: StaffUser, code: string) => void;
  onAll: (code: string, wanted: boolean) => void;
  accountColorOf: (id: number) => string;
}) => {
  const { t } = useTranslation();
  return useMemo<SearchableColumn<MatrixRow>[]>(
    () => [
      {
        id: 'username',
        name: t('staff_assign_col_user'),
        selector: (row) => row.user.username.toLowerCase(),
        sortable: true,
        minWidth: '200px',
        cell: (row) => (
          <span className="staff-assign-user" {...ROW_CLICK}>
            <span
              className={changes.has(row.id) ? 'fw-bold' : undefined}
              {...ROW_CLICK}
            >
              {row.user.username}
            </span>
            {changes.has(row.id) && (
              <Badge pill bg="warning" text="dark">
                {t('staff_assign_changed')}
              </Badge>
            )}
          </span>
        ),
      },
      {
        id: 'accounts',
        name: t('staff_col_accounts'),
        selector: (row) => (row.user.accounts?.[0]?.name ?? '').toLowerCase(),
        sortable: true,
        minWidth: '140px',
        cell: (row) => (
          <AccountBoxes
            userId={row.id}
            accounts={row.user.accounts ?? []}
            singleAccess={row.user.single_access ?? 0}
            colorOf={accountColorOf}
          />
        ),
      },
      ...definitions.map((definition): SearchableColumn<MatrixRow> => ({
        id: definition.code,
        name: (
          <PermissionHeader
            definition={definition}
            tone={toneOf(definition.code)}
            holders={holdersAfter(definition.code)}
            total={total}
            onAll={(wanted) => onAll(definition.code, wanted)}
          />
        ),
        // Sorted: the holders (once saved) first or last.
        selector: (row) =>
          holdsAfter(row.user, definition.code, changes) ? 1 : 0,
        sortable: true,
        center: true,
        width: '128px',
        cell: (row) => (
          <CellToggle
            state={cellState(row.user, definition.code, changes)}
            label={`${row.user.username}: ${definition.label}`}
            onToggle={() => onToggle(row.user, definition.code)}
            testKey={`${row.id}-${definition.code}`}
          />
        ),
      })),
    ],
    [
      t,
      definitions,
      toneOf,
      changes,
      total,
      holdersAfter,
      onToggle,
      onAll,
      accountColorOf,
    ],
  );
};

/** Discard and save, with what is pending. */
const AssignFooter = ({
  changes,
  busy,
  onDiscard,
  onSave,
}: {
  changes: PendingChanges;
  busy: boolean;
  onDiscard: () => void;
  onSave: () => void;
}) => {
  const { t } = useTranslation();
  const counts = changeCounts(changes);
  const disabled = !hasChanges(changes) || busy;
  return (
    <footer className="staff-assign-footer">
      <span className="me-auto" data-testid={childTestId(TEST_ID, 'summary')}>
        {hasChanges(changes)
          ? t('staff_assign_summary', counts)
          : t('staff_assign_nothing_pending')}
      </span>
      <Button
        variant="outline-secondary"
        onClick={onDiscard}
        disabled={disabled}
        data-testid={childTestId(TEST_ID, 'discard')}
      >
        {t('staff_assign_discard')}
      </Button>
      <Button
        variant="primary"
        onClick={onSave}
        disabled={disabled}
        data-testid={childTestId(TEST_ID, 'save')}
      >
        {busy && <Spinner size="sm" animation="border" className="me-1" />}
        {t('staff_assign_save', { count: counts.grant + counts.revoke })}
      </Button>
    </footer>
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
  const { assignBusy, saveChanges } = useAssignPermission(fetchUsers);
  const sections = usePickerSections(permissionDefs, grantableCodes);
  const assignable = useMemo(() => assignableUsers(users), [users]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [rawChanges, setChanges] = useState<PendingChanges>(NO_CHANGES);
  // A reload (after saving, or changed elsewhere) drops what is already so.
  const changes = useMemo(
    () => pruneChanges(assignable, rawChanges),
    [assignable, rawChanges],
  );
  const [filters, setFilters] = useState<AssignFilters>(NO_ASSIGN_FILTERS);
  const [ticked, setTicked] = useState<Set<number>>(new Set());

  // The columns in the picker's order.
  const definitions = useMemo(
    () =>
      sections
        .flatMap((section) => section.definitions)
        .filter((def) => chosen.has(def.code)),
    [sections, chosen],
  );
  const toneOf = useMemo(() => {
    const tones = new Map(
      sections.flatMap((section) =>
        section.definitions.map((def) => [def.code, section.tone] as const),
      ),
    );
    return (code: string) => tones.get(code) ?? 0;
  }, [sections]);
  const rows = useMemo<MatrixRow[]>(
    () =>
      filterAssignable(assignable, filters, changes).map((user) => ({
        id: user.id,
        user,
      })),
    [assignable, filters, changes],
  );
  const pending = useMemo(() => changesPerCode(changes), [changes]);
  // A column's buttons: the ticked rows shown, else every row shown.
  const tickedShown = rows
    .filter((row) => ticked.has(row.id))
    .map((row) => row.id);
  const targets = tickedShown.length ? tickedShown : rows.map((row) => row.id);

  const holdersAfter = useMemo(
    () => (code: string) =>
      assignable.filter((user) => holdsAfter(user, code, changes)).length,
    [assignable, changes],
  );
  const columns = useMatrixColumns({
    definitions,
    toneOf,
    changes,
    total: assignable.length,
    holdersAfter,
    onToggle: (user, code) =>
      setChanges(toggleHolding(assignable, changes, user, code)),
    onAll: (code, wanted) =>
      setChanges(setHolding(assignable, changes, targets, code, wanted)),
    accountColorOf,
  });

  const save = () => {
    const { grant, revoke } = changeCounts(changes);
    saveChanges(changeRequests(changes), { grant, revoke }, () => {
      setChanges(NO_CHANGES);
      setTicked(new Set());
    });
  };

  return (
    <div data-testid={TEST_ID}>
      <PermissionPicker
        sections={sections}
        chosen={chosen}
        onChange={setChosen}
        holdersOf={(code) => holderCount(assignable, code)}
        total={assignable.length}
        pendingOf={(code) => pending.get(code) ?? 0}
        testId={childTestId(TEST_ID, 'picker') ?? ''}
      />

      <Card
        className="border-0 shadow-sm my-4 p-3"
        data-testid={childTestId(TEST_ID, 'panel')}
      >
        <Card.Body className="staff-assign">
          <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
            <h5 className="mb-0">
              <PeopleFill className="me-2 text-warning" aria-hidden="true" />
              {t('staff_assign_users_title', {
                count: rows.length,
                total: assignable.length,
              })}
            </h5>
            <StateLegend />
          </div>

          <AssignFilterBar
            filters={filters}
            onChange={setFilters}
            changedUsers={changes.size}
            legend={legend}
            withoutAccount={withoutAccount}
          />

          <small
            className="text-muted"
            data-testid={childTestId(TEST_ID, 'target-hint')}
          >
            {tickedShown.length
              ? t('staff_assign_target_ticked', { count: tickedShown.length })
              : t('staff_assign_target_shown', { count: rows.length })}
          </small>

          {loading && (
            <div className="d-flex align-items-center gap-2 text-muted py-4">
              <Spinner size="sm" animation="border" />
              {t('staff_loading')}
            </div>
          )}
          {!loading && definitions.length === 0 && (
            <div
              className="staff-assign-empty"
              data-testid={childTestId(TEST_ID, 'no-columns')}
            >
              {t('staff_assign_pick_hint')}
            </div>
          )}
          {!loading && definitions.length > 0 && (
            <SearchableDataTable
              columns={columns}
              data={rows}
              hideSearch
              selection={{
                rowKey: (row: MatrixRow) => row.id,
                selected: ticked,
                onChange: setTicked,
              }}
              labels={{
                selectAll: t('staff_assign_select_all'),
                selectRow: t('staff_assign_select_row'),
              }}
              noDataComponent={
                <small className="text-muted py-3">
                  {t('staff_assign_empty')}
                </small>
              }
              defaultSortFieldId="username"
              // Phones: the login name and the permissions in the row, the accounts in its expander.
              mobileColumns={[
                'username',
                ...definitions.map((def) => def.code),
              ]}
              fixedHeader
              fixedHeaderScrollHeight="60vh"
              testId={childTestId(TEST_ID, 'matrix')}
              highlightOnHover
              dense
            />
          )}

          <small className="text-muted">{t('staff_assign_hint')}</small>

          <AssignFooter
            changes={changes}
            busy={assignBusy}
            onDiscard={() => setChanges(NO_CHANGES)}
            onSave={save}
          />
        </Card.Body>
      </Card>
    </div>
  );
};

export default StaffPermissionAssign;
