import { useMemo, type ReactNode } from 'react';
import { Badge, Button } from 'react-bootstrap';
import {
  Envelope,
  Incognito,
  Key,
  PencilSquare,
  ShieldLock,
  ShieldX,
  Trash,
} from 'react-bootstrap-icons';
import type { TableColumn } from 'react-data-table-component';
import { useTranslation } from 'react-i18next';

import { repeatedTestId } from '../testIds';
import { formatDate, formatRelativeTime } from './dateFormat';
import { AccountBoxes } from './staffAccounts';
import {
  permissionLabelOf,
  ROLE_RANK,
  roleOf,
  rowPermissions,
  type PermissionDef,
  type Role,
  type StaffUser,
  type UserAction,
} from './staffAdminData';

/* The columns of the user table (StaffAdmin.tsx). */

/** Small dot before the username: green while logged in, a grey ring if not. */
const SessionDot = ({ user }: { user: StaffUser }) => {
  const { t } = useTranslation();
  const title = user.logged_in
    ? t('staff_session_logged_in', { time: formatDate(user.last_activity) })
    : t('staff_session_logged_out');
  return (
    <span
      role="img"
      aria-label={title}
      title={title}
      className={`d-inline-block rounded-circle me-2 flex-shrink-0 staff-session-dot${user.logged_in ? ' staff-session-dot--on' : ''}`}
      {...repeatedTestId('staff-user-session', user.id)}
    />
  );
};

// The email address is the login name - no column of its own for the
// username. Older users without an address show it, muted.
const EmailCell = ({ row }: { row: StaffUser }) => {
  const { t } = useTranslation();
  return (
    <span
      className="d-inline-flex align-items-center"
      {...repeatedTestId('staff-user-email', row.id)}
    >
      <SessionDot user={row} />
      {row.email ? (
        row.email
      ) : (
        <span className="text-muted" title={t('staff_user_without_email')}>
          {row.username}
        </span>
      )}
      {row.is_superuser && (
        <ShieldLock className="ms-2 text-warning" size={14} />
      )}
    </span>
  );
};

/** The first three permissions as badges, the rest counted. */
const PermissionBadges = ({
  row,
  defs,
}: {
  row: StaffUser;
  defs: PermissionDef[];
}) => {
  const { t } = useTranslation();
  const enabled = rowPermissions(row);
  if (enabled.length === 0) {
    return (
      <span
        className="text-muted small"
        {...repeatedTestId('staff-user-permissions', row.id)}
      >
        {t('staff_permissions_none')}
      </span>
    );
  }
  return (
    <span
      className="d-flex flex-wrap gap-1"
      {...repeatedTestId('staff-user-permissions', row.id)}
    >
      {enabled.slice(0, 3).map((code) => (
        <Badge key={code} bg="info" pill text="dark">
          {permissionLabelOf(defs, code)}
        </Badge>
      ))}
      {enabled.length > 3 && (
        <Badge bg="secondary" pill>
          +{enabled.length - 3}
        </Badge>
      )}
    </span>
  );
};

/** What the viewer may do with the rows. */
type RowRights = {
  isStaff: boolean;
  canInviteUser: boolean;
  canDeleteUser: boolean;
  canImpersonate: (user: StaffUser) => boolean;
};

/** One small outlined icon button of the actions column. */
const ActionButton = ({
  variant,
  label,
  disabled,
  onClick,
  testId,
  rowId,
  children,
}: {
  variant: string;
  label: string;
  disabled: boolean;
  onClick: () => void;
  testId: string;
  rowId: number;
  children: ReactNode;
}) => (
  <Button
    size="sm"
    variant={variant}
    title={label}
    aria-label={label}
    disabled={disabled}
    onClick={onClick}
    {...repeatedTestId(testId, rowId)}
  >
    {children}
  </Button>
);

/** Edit, and the actions that ask first - each only where the viewer may. */
const RowActions = ({
  row,
  busy,
  rights,
  onEdit,
  onAction,
}: {
  row: StaffUser;
  busy: boolean;
  rights: RowRights;
  onEdit: (user: StaffUser) => void;
  onAction: (kind: UserAction, user: StaffUser) => void;
}) => {
  const { t } = useTranslation();
  const passwordLabel = `${t('staff_generate_new_password')} - ${t('staff_password_invite_hint')}`;
  const inviteLabel = row.email
    ? t('staff_send_invite')
    : t('staff_send_invite_no_email');
  return (
    <span className="d-flex gap-1">
      <ActionButton
        variant="outline-primary"
        label={t('staff_edit_user')}
        disabled={busy}
        onClick={() => onEdit(row)}
        testId="staff-user-edit"
        rowId={row.id}
      >
        <PencilSquare size={14} />
      </ActionButton>
      {rights.isStaff && (
        <ActionButton
          variant="outline-warning"
          label={passwordLabel}
          disabled={busy}
          onClick={() => onAction('password', row)}
          testId="staff-user-generate-password"
          rowId={row.id}
        >
          <Key size={14} />
        </ActionButton>
      )}
      {rights.canInviteUser && (
        <ActionButton
          variant="outline-secondary"
          label={inviteLabel}
          disabled={busy || !row.email || !row.is_active}
          onClick={() => onAction('invite', row)}
          testId="staff-user-invite"
          rowId={row.id}
        >
          <Envelope size={14} />
        </ActionButton>
      )}
      {rights.isStaff && row.two_factor_enabled && (
        <ActionButton
          variant="outline-secondary"
          label={t('staff_reset_two_factor')}
          disabled={busy}
          onClick={() => onAction('reset-two-factor', row)}
          testId="staff-user-reset-two-factor"
          rowId={row.id}
        >
          <ShieldX size={14} />
        </ActionButton>
      )}
      {rights.canImpersonate(row) && (
        <ActionButton
          variant="outline-dark"
          label={t('staff_impersonate')}
          disabled={busy}
          onClick={() => onAction('impersonate', row)}
          testId="staff-user-impersonate"
          rowId={row.id}
        >
          <Incognito size={14} />
        </ActionButton>
      )}
      {rights.isStaff && rights.canDeleteUser && (
        <ActionButton
          variant="outline-danger"
          label={t('staff_delete_user')}
          disabled={busy}
          onClick={() => onAction('delete', row)}
          testId="staff-user-delete"
          rowId={row.id}
        >
          <Trash size={14} />
        </ActionButton>
      )}
    </span>
  );
};

type ColumnsOptions = {
  busyId: number | null;
  roleLabel: (role: Role) => string;
  isSuperuser: boolean;
  isCustomerAdmin: boolean;
  rights: RowRights;
  accountColorOf: (id: number) => string;
  permissionDefs: PermissionDef[];
  onEdit: (user: StaffUser) => void;
  onAction: (kind: UserAction, user: StaffUser) => void;
};

/** The table's columns - customer admins list customers only: no role column for them. */
export const useStaffUserColumns = ({
  busyId,
  roleLabel,
  isSuperuser,
  isCustomerAdmin,
  rights,
  accountColorOf,
  permissionDefs,
  onEdit,
  onAction,
}: ColumnsOptions) => {
  const { t } = useTranslation();
  return useMemo<TableColumn<StaffUser>[]>(
    () =>
      [
        {
          id: 'email',
          name: t('staff_col_email'),
          selector: (row: StaffUser) =>
            (row.email || row.username).toLowerCase(),
          sortable: true,
          cell: (row: StaffUser) => <EmailCell row={row} />,
        },
        {
          id: 'accounts',
          name: t('staff_col_accounts'),
          // By the number of accounts, then single access, then the first account's name.
          selector: (row: StaffUser) =>
            `${String(row.accounts?.length ?? 0).padStart(4, '0')} ${String(row.single_access ?? 0).padStart(6, '0')} ${(row.accounts?.[0]?.name ?? '').toLowerCase()}`,
          sortable: true,
          cell: (row: StaffUser) => (
            <AccountBoxes
              userId={row.id}
              accounts={row.accounts ?? []}
              singleAccess={row.single_access ?? 0}
              colorOf={accountColorOf}
            />
          ),
          minWidth: '140px',
        },
        {
          id: 'role',
          name: t('staff_col_staff'),
          selector: (row: StaffUser) => ROLE_RANK[roleOf(row)],
          sortable: true,
          cell: (row: StaffUser) => {
            const role = roleOf(row);
            return (
              <Badge
                bg={role === 'user' ? 'secondary' : 'warning'}
                text={role === 'user' ? undefined : 'dark'}
                {...repeatedTestId('staff-user-role', row.id)}
              >
                {roleLabel(role)}
              </Badge>
            );
          },
          width: '120px',
        },
        {
          name: t('staff_col_active'),
          selector: (row: StaffUser) => Number(row.is_active),
          sortable: true,
          cell: (row: StaffUser) => (
            <Badge
              bg={row.is_active ? 'success' : 'danger'}
              {...repeatedTestId('staff-user-active', row.id)}
            >
              {row.is_active
                ? t('staff_badge_active')
                : t('staff_badge_inactive')}
            </Badge>
          ),
          width: '100px',
        },
        {
          name: t('staff_col_two_factor'),
          selector: (row: StaffUser) => Number(Boolean(row.two_factor_enabled)),
          sortable: true,
          cell: (row: StaffUser) =>
            row.two_factor_enabled ? (
              <Badge
                bg="success"
                {...repeatedTestId('staff-user-two-factor', row.id)}
              >
                {t('staff_badge_two_factor')}
              </Badge>
            ) : (
              <span className="text-muted small">-</span>
            ),
          width: '80px',
        },
        {
          name: t('staff_col_permissions'),
          selector: (row: StaffUser) => rowPermissions(row).length,
          sortable: true,
          cell: (row: StaffUser) => (
            <PermissionBadges row={row} defs={permissionDefs} />
          ),
        },
        {
          name: t('staff_col_date_joined'),
          selector: (row: StaffUser) => row.date_joined || '',
          format: (row: StaffUser) => formatDate(row.date_joined, 'date'),
          sortable: true,
          width: '120px',
        },
        {
          name: t('staff_col_last_login'),
          selector: (row: StaffUser) => row.last_login || '',
          // How long ago ("vor 11 Monaten und 3 Tagen"), the date in its tooltip.
          cell: (row: StaffUser) =>
            row.last_login ? (
              <span
                title={formatDate(row.last_login)}
                {...repeatedTestId('staff-user-last-login', row.id)}
              >
                {formatRelativeTime(row.last_login)}
              </span>
            ) : (
              <span className="text-muted small">-</span>
            ),
          sortable: true,
          width: '190px',
        },
        {
          name: t('staff_col_actions'),
          width: '300px',
          cell: (row: StaffUser) => (
            <RowActions
              row={row}
              busy={busyId === row.id}
              rights={rights}
              onEdit={onEdit}
              onAction={onAction}
            />
          ),
        },
      ].filter((column) => !(isCustomerAdmin && column.id === 'role')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      busyId,
      t,
      roleLabel,
      isSuperuser,
      rights.isStaff,
      isCustomerAdmin,
      accountColorOf,
      permissionDefs,
      rights.canInviteUser,
      rights.canDeleteUser,
    ],
  );
};
