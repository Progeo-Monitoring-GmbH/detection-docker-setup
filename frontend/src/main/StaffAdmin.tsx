import { useCallback, useMemo, useState } from 'react';
import { Card, Container, Spinner } from 'react-bootstrap';
import SearchableDataTable from '../components/ui/kit/SearchableDataTable';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider';
import StaffAdminTabs from './StaffAdminTabs';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { staffFlags, useAccess } from './access';
import { AccountLegend, accountLegend } from './staffAccounts';
import {
  filterUsers,
  NO_FILTERS,
  roleOf,
  USER_ACTIONS,
  userSearchText,
  type Filters,
  type Role,
  type StaffUser,
  type UserAction,
  type UsersResponse,
} from './staffAdminData';
import StaffBulkPermissions from './StaffBulkPermissions';
import StaffPermissionAssign from './StaffPermissionAssign';
import UserFormModal, {
  type UserFormChoices,
  type UserFormRights,
} from './StaffUserForm';
import { useStaffUserColumns } from './StaffUserColumns';
import {
  PasswordResultModal,
  StaffAccessRequired,
  StaffUserFilters,
  StaffUsersHeader,
} from './StaffAdminParts';
import {
  useBulkPermissions,
  useQrCodeExport,
  useStaffUsers,
  useUserSelection,
} from './useStaffUsers';
import './StaffAdmin.css';

/** The row action waiting for its ConfirmDialog (USER_ACTIONS). */
const PendingActionDialog = ({
  pending,
  onRun,
  onClose,
}: {
  pending: { kind: UserAction; user: StaffUser } | null;
  onRun: (kind: UserAction, user: StaffUser) => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const action = pending ? USER_ACTIONS[pending.kind] : null;
  return (
    <ConfirmDialog
      show={pending !== null}
      title={action ? t(action.title) : ''}
      message={
        pending && action
          ? t(action.message, {
              username: pending.user.username,
              email: pending.user.email || '-',
            })
          : ''
      }
      confirmLabel={action ? t(action.confirm) : ''}
      cancelLabel={t('staff_cancel')}
      danger={action ? action.danger : true}
      onConfirm={() => {
        if (pending) {
          onRun(pending.kind, pending.user);
        }
        onClose();
      }}
      onCancel={onClose}
      testId={`staff-user-${pending?.kind ?? 'action'}-dialog`}
    />
  );
};

const ROLE_LABELS: Record<Role, string> = {
  superuser: 'staff_badge_superuser',
  staff: 'staff_badge_staff',
  user: 'staff_badge_user',
};

/** The users the filters let through - the text searched in what their row shows. */
const useFilteredUsers = (
  response: UsersResponse,
  filters: Filters,
  roleLabel: (role: Role) => string,
) => {
  const { t } = useTranslation();
  return useMemo(() => {
    const searchText = (user: StaffUser) =>
      userSearchText(user, response.all_permission_defs, {
        role: roleLabel(roleOf(user)),
        active: user.is_active
          ? t('staff_badge_active')
          : t('staff_badge_inactive'),
        twoFactor: t('staff_badge_two_factor'),
        loggedIn: t('staff_filter_logged_in'),
      });
    return filterUsers(response.users, filters, searchText);
  }, [response.users, response.all_permission_defs, filters, roleLabel, t]);
};

/** The filters of the table - every change goes back to page 1. */
const useUserFilters = () => {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  // Toggled with every filter change: a shorter list may have fewer pages
  // than the one shown - back to page 1.
  const [resetPage, setResetPage] = useState(false);
  const updateFilters = (next: Filters) => {
    setFilters(next);
    setResetPage((current) => !current);
  };
  const setFilter = <K extends keyof Filters>(key: K, value: Filters[K]) =>
    updateFilters({ ...filters, [key]: value });
  return {
    filters,
    resetPage,
    setFilter,
    clearFilters: () => updateFilters(NO_FILTERS),
  };
};

/** Colours of the accounts: by name over all users, so a filter keeps them. */
const useAccountColors = (users: StaffUser[]) => {
  const legend = useMemo(() => accountLegend(users), [users]);
  const withoutAccount = useMemo(
    () => users.filter((user) => !user.accounts?.length).length,
    [users],
  );
  const accountColorOf = useMemo(() => {
    const colors = new Map(legend.map((entry) => [entry.id, entry.color]));
    return (id: number) => colors.get(id) ?? '#b8b0b0';
  }, [legend]);
  return { legend, withoutAccount, accountColorOf };
};

/** Who may do what here - staff, customer admins and the single user actions. */
const useStaffRights = () => {
  const auth = useAuth();
  const authUser = auth?.user as { user_id?: number | string } | null;
  // Staff or superuser, like the route (access.ts) and the backend.
  const { isStaffOrSuperuser: isStaff, isSuperuser } = staffFlags(auth?.user);
  // Customer admins (module_customer_admin_enabled, no staff): the users of their
  // own account - only this table, only what the backend lets them do.
  const { hasPermission } = useAccess();
  const isCustomerAdmin =
    !isStaff && hasPermission('module_customer_admin_enabled');
  const isSelf = (user: StaffUser) =>
    String(user.id) === String(authUser?.user_id);
  return {
    isStaff,
    isSuperuser,
    isCustomerAdmin,
    canManageUsers: isStaff || isCustomerAdmin,
    // The user actions, each with its own permission (backend: holds_permission).
    canAddUser: hasPermission('module_user_add'),
    canInviteUser: hasPermission('module_user_invitable'),
    canDisableUser: hasPermission('module_user_disability'),
    canDeleteUser: hasPermission('module_user_erasability'),
    // Permissions of several ticked users at once - whoever edits a single user's.
    canEditPermissions: isStaff || isCustomerAdmin,
    // Superusers: the QR code sheet - the backend gives no code to inactive users or other superusers.
    qrPossible: (user: StaffUser) =>
      isSuperuser && user.is_active && (!user.is_superuser || isSelf(user)),
    // Superusers hold every permission anyway; only superusers change them (backend skips them).
    bulkPossible: (user: StaffUser) =>
      (isStaff || isCustomerAdmin) && (isSuperuser || !user.is_superuser),
    canImpersonate: (user: StaffUser) =>
      isSuperuser && !user.is_superuser && user.is_active && !isSelf(user),
  };
};

/** What the user dialogs offer to pick from. */
const formChoices = (
  response: UsersResponse,
  accountColorOf: (id: number) => string,
): UserFormChoices => ({
  grantableCodes: response.grantable_codes,
  permissionDefs: response.all_permission_defs,
  accountChoices: response.account_choices ?? [],
  accountColorOf,
  users: response.users,
});

/** The user dialogs: create, edit, the confirmation of a row action and a new password. */
const StaffUserDialogs = ({
  staffUsers,
  choices,
  rights,
  isStaff,
  pending,
  onPendingClose,
}: {
  staffUsers: ReturnType<typeof useStaffUsers>;
  choices: UserFormChoices;
  rights: UserFormRights;
  isStaff: boolean;
  pending: { kind: UserAction; user: StaffUser } | null;
  onPendingClose: () => void;
}) => {
  const { t } = useTranslation();
  const { editUser, passwordResult } = staffUsers;
  return (
    <>
      <UserFormModal
        show={staffUsers.showCreate}
        onHide={() => staffUsers.setShowCreate(false)}
        title={t('staff_add_user')}
        user={null}
        isNew
        onSave={staffUsers.handleSave(null, true)}
        choices={choices}
        rights={rights}
        testId="staff-user-create"
      />

      <UserFormModal
        show={editUser != null}
        onHide={() => staffUsers.setEditUser(null)}
        title={t('staff_edit_user_title', {
          username: editUser?.username || '',
        })}
        user={editUser}
        isNew={false}
        onSave={staffUsers.handleSave(editUser, false)}
        onGeneratePassword={
          isStaff ? staffUsers.handleGeneratePassword : undefined
        }
        choices={choices}
        rights={{
          ...rights,
          // Another customer admin's accounts only staff change (helper/account_members.py).
          accountsLocked:
            rights.customerAdmin &&
            editUser?.permissions?.module_customer_admin_enabled
              ? t('staff_accounts_locked')
              : null,
        }}
        testId="staff-user-edit-dialog"
      />

      <PendingActionDialog
        pending={pending}
        onRun={(kind, user) => staffUsers.runAction[kind](user)}
        onClose={onPendingClose}
      />

      <PasswordResultModal
        show={passwordResult != null}
        onHide={() => staffUsers.setPasswordResult(null)}
        username={passwordResult?.username || ''}
        password={passwordResult?.password || ''}
      />
    </>
  );
};

const StaffAdmin = () => {
  const { t } = useTranslation();
  const rights = useStaffRights();
  const { isStaff, isSuperuser, isCustomerAdmin, canManageUsers } = rights;
  const staffUsers = useStaffUsers(canManageUsers);
  const { response } = staffUsers;
  // The ticked rows: the QR code sheet takes those it can, "Assign permissions" too.
  const selection = useUserSelection();
  const qr = useQrCodeExport(selection.clear);
  const bulk = useBulkPermissions(staffUsers.fetchUsers, selection.clear);
  const qrUsers = selection.selected.filter(rights.qrPossible);
  const bulkUsers = selection.selected.filter(rights.bulkPossible);
  const { filters, resetPage, setFilter, clearFilters } = useUserFilters();
  // A row action waiting for its ConfirmDialog (USER_ACTIONS).
  const [pending, setPending] = useState<{
    kind: UserAction;
    user: StaffUser;
  } | null>(null);

  const roleLabel = useCallback((role: Role) => t(ROLE_LABELS[role]), [t]);
  const filteredUsers = useFilteredUsers(response, filters, roleLabel);

  const { legend, withoutAccount, accountColorOf } = useAccountColors(
    response.users,
  );

  const allColumns = useStaffUserColumns({
    busyId: staffUsers.busyId,
    roleLabel,
    isSuperuser,
    isCustomerAdmin,
    rights,
    accountColorOf,
    permissionDefs: response.all_permission_defs,
    onEdit: staffUsers.setEditUser,
    onAction: (kind, user) => setPending({ kind, user }),
  });

  if (!canManageUsers) {
    return <StaffAccessRequired />;
  }

  const choices = formChoices(response, accountColorOf);
  const formRights: UserFormRights = {
    staffFields: isStaff,
    canInvite: rights.canInviteUser,
    canDisable: rights.canDisableUser,
    customerAdmin: isCustomerAdmin,
    accountsLocked: null,
  };

  const usersCard = (
    <Card className="border-0 shadow-sm my-4 p-3" data-testid="staff-users">
      <Card.Body>
        <StaffUsersHeader
          isCustomerAdmin={isCustomerAdmin}
          isSuperuser={isSuperuser}
          canAddUser={rights.canAddUser}
          canEditPermissions={rights.canEditPermissions}
          qrCount={qrUsers.length}
          qrBusy={qr.qrBusy}
          bulkCount={bulkUsers.length}
          onRefresh={staffUsers.fetchUsers}
          onExportQrCodes={() => qr.handleExportQrCodes(qrUsers)}
          onBulkPermissions={() => bulk.setShowBulk(true)}
          onAdd={() => staffUsers.setShowCreate(true)}
        />

        <StaffUserFilters
          filters={filters}
          onFilter={setFilter}
          onClear={clearFilters}
          isCustomerAdmin={isCustomerAdmin}
          permissionDefs={response.all_permission_defs}
          shown={filteredUsers.length}
          total={response.users.length}
        />

        <AccountLegend
          entries={legend}
          withoutAccount={withoutAccount}
          selected={filters.account}
          onSelect={(value) => setFilter('account', value)}
        />

        <SearchableDataTable
          columns={allColumns}
          // Phones: the address in the row, everything else (the actions too) in its expander.
          mobileColumns={['email']}
          data={filteredUsers}
          hideSearch
          selectableRows={isSuperuser || rights.canEditPermissions}
          selectableRowDisabled={(user) =>
            !rights.qrPossible(user) && !rights.bulkPossible(user)
          }
          onSelectedRowsChange={({ selectedRows }) =>
            selection.setSelected(selectedRows)
          }
          clearSelectedRows={selection.clearToggle}
          defaultSortFieldId="email"
          pagination
          paginationResetDefaultPage={resetPage}
          paginationPerPage={15}
          paginationRowsPerPageOptions={[10, 15, 25, 50]}
          progressPending={staffUsers.loading}
          progressComponent={
            <div
              className="d-flex align-items-center gap-2 text-muted py-4"
              data-testid="staff-users-loading"
            >
              <Spinner size="sm" animation="border" />
              {t('staff_loading')}
            </div>
          }
          highlightOnHover
          pointerOnHover
          dense
        />
      </Card.Body>
    </Card>
  );

  return (
    <Container fluid data-testid="page-staff">
      {/* Staff: the panels grouped into tabs; customer admins only see their users. */}
      {isStaff ? (
        <StaffAdminTabs
          users={usersCard}
          permissions={
            isSuperuser ? (
              <StaffPermissionAssign
                users={response.users}
                permissionDefs={response.all_permission_defs}
                grantableCodes={response.grantable_codes}
                loading={staffUsers.loading}
                legend={legend}
                withoutAccount={withoutAccount}
                accountColorOf={accountColorOf}
                fetchUsers={staffUsers.fetchUsers}
              />
            ) : undefined
          }
          onRequestsChanged={staffUsers.fetchUsers}
        />
      ) : (
        usersCard
      )}

      <StaffUserDialogs
        staffUsers={staffUsers}
        choices={choices}
        rights={formRights}
        isStaff={isStaff}
        pending={pending}
        onPendingClose={() => setPending(null)}
      />

      <StaffBulkPermissions
        show={bulk.showBulk}
        onHide={() => bulk.setShowBulk(false)}
        users={bulkUsers}
        permissionDefs={response.all_permission_defs}
        grantableCodes={response.grantable_codes}
        busy={bulk.bulkBusy}
        onApply={(grant, revoke) => bulk.applyBulk(bulkUsers, grant, revoke)}
      />
    </Container>
  );
};

export default StaffAdmin;
