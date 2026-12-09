import { useMemo } from 'react';
import { useOutletContext } from 'react-router';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import usePermissions from '../../hooks/usePermissions';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import { dialForLanguage } from '../components/ui/phone';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import type { PortalOutletContext } from './LocationPortalLayout';
import { staffFlags } from './access';
import { useProgeoRole } from './roleModel';
import { useRequest } from '../hooks/useRequest';
import {
  ACCESS_LABEL_KEYS,
  displayName,
  mayAddPeople,
  mayGrantAccount,
} from './locationRechteModel';
import type {
  Access,
  AccessAnswer,
  AccountInfo,
  Member,
  RechteViewer,
} from './locationRechteModel';
import { RechteMemberCard } from './LocationRechteMember';
import { PlusIcon, RechteAddForm, useInviteForm } from './LocationRechteAdd';
import type { InviteForm } from './LocationRechteAdd';
import { useRechteActions } from './useRechteActions';
import type { RechteActions } from './useRechteActions';
import './LocationRechteTab.css';

// The pure rules live in locationRechteModel.ts (tested via this module).
export {
  mayAddPeople,
  mayEditRule,
  mayGrantAccount,
  mayRevoke,
} from './locationRechteModel';

/** GET access/ and what the viewer gets to see of it. */
const useAccessList = (locationId: number) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  // Staff set their own and other staff's notifications here; customers
  // only ever see staff assigned as Objektleitung (read-only for them).
  const viewerIsStaff = staffFlags(auth?.user).isStaffOrSuperuser;
  const {
    data: access,
    loading,
    reload,
    setData: setAccess,
  } = useRequest<AccessAnswer>(`/v1/location/${locationId}/access/`, {
    auth,
    transform: (body) => ({
      members: (body?.members || []) as Member[],
      canGrantAccount: Boolean(body?.can_grant_account),
      // Missing in an older backend: no account scope without the staff flags.
      canGrantAccountAsCustomer: Boolean(body?.can_grant_account_as_customer),
      canInvite: Boolean(body?.can_invite),
      canRevokeAccount: Boolean(body?.can_revoke_account),
      account: (body?.account as AccountInfo | undefined) ?? null,
    }),
    onError: (error) =>
      showRequestError(enqueueSnackbar, 'Could not load access rules', error),
  });
  // ProGeo staff are for staff eyes only (the backend sends them to nobody
  // else - this keeps it so with an older backend, too).
  const loadedMembers = access?.members;
  const members = useMemo(
    () =>
      viewerIsStaff
        ? (loadedMembers ?? [])
        : (loadedMembers ?? []).filter((member) => member.access !== 'staff'),
    [loadedMembers, viewerIsStaff],
  );
  return {
    viewerIsStaff,
    members,
    loading,
    // A reload after a change (invite, revoke).
    load: () => void reload(),
    setAccess,
    // The account scope of the invite form: staff and customer admins of the
    // account - in "view as normal user" (no staff flags in the UI, the
    // backend still answers as staff) the rule without the staff shortcut.
    canGrantAccount: mayGrantAccount({
      viewerIsStaff,
      canGrantAccount: access?.canGrantAccount ?? false,
      canGrantAccountAsCustomer: access?.canGrantAccountAsCustomer,
    }),
    // Staff and customer admins of the account: take members out of it (Revoke) -
    // never themselves, another customer admin only staff.
    canRevokeAccount: access?.canRevokeAccount ?? false,
    canInvite: access?.canInvite ?? false,
    account: access?.account ?? null,
  };
};

/** What the viewer may do here: edit rules, add people, revoke whom. */
const useRechteViewer = ({
  viewerIsStaff,
  canInvite,
  canRevokeAccount,
  canGrantAccount,
}: {
  viewerIsStaff: boolean;
  canInvite: boolean;
  canRevokeAccount: boolean;
  canGrantAccount: boolean;
}) => {
  const auth = useAuth();
  const { hasPermission } = usePermissions();
  const role = useProgeoRole();
  const canEdit = hasPermission('module_notifications_edit');
  // The backend decides (`can_invite`); the role check keeps the button
  // hidden in "view as normal user", where the backend still answers as staff.
  const canAdd =
    canInvite &&
    mayAddPeople({
      role,
      isCustomerAdmin: hasPermission('module_customer_admin_enabled'),
    }) &&
    hasPermission('module_notifications_add') &&
    hasPermission('module_user_invitable');
  // Everyone sets their own notifications (the backend allows it without
  // module_notifications_edit) - only other people's need the permission.
  const viewerId = (auth?.user as { user_id?: number } | null)?.user_id ?? null;

  // Revoking at all needs module_user_revokable (the backend checks the
  // same) - which members it unlocks: mayRevoke. Who manages the location
  // without it sees the buttons locked, with the reason (showsRevoke).
  const revokable = hasPermission('module_user_revokable');
  const canRevoke = revokable && (canEdit || canRevokeAccount);
  const viewer: RechteViewer = {
    viewerId,
    viewerIsStaff,
    canEdit,
    revokable,
    canRevoke,
    canRevokeAccount,
    // can_revoke_account needs module_user_revokable; the account scope
    // (same backend rule, _may_manage_account) does not.
    managesAccount: canGrantAccount,
  };
  return { viewer, canAdd };
};

/** The scope labels - the account one names the account when the backend sends it. */
const useAccessLabels = (account: AccountInfo | null) => {
  const { t } = useTranslation();
  // "All objects of Muster GmbH (12 objects)" - plain without the account (older backend).
  const accountScopeLabel = account
    ? t('rechte_scope_account_named', {
        account: account.name,
        count: account.location_count,
      })
    : t('rechte_scope_account');
  const accessLabel = (access: Access) =>
    access === 'account' ? accountScopeLabel : t(ACCESS_LABEL_KEYS[access]);
  return { accountScopeLabel, accessLabel };
};

type AccessList = ReturnType<typeof useAccessList>;

const RechteLoading = () => (
  <div
    className="d-flex justify-content-center py-4 text-muted"
    data-testid="rechte-loading"
  >
    <Spinner animation="border" size="sm" />
  </div>
);

/** "Rechte" plus the per-scope head count. */
const RechteTitle = ({
  members,
  viewerIsStaff,
}: {
  members: Member[];
  viewerIsStaff: boolean;
}) => {
  const { t } = useTranslation();
  const countOf = (access: Access) =>
    members.filter((m) => m.access === access).length;
  return (
    <span className="location-rechte-title">
      {t('rechte_title')}
      <span className="location-rechte-summary" data-testid="rechte-summary">
        {/* ProGeo staff are listed (and counted) for staff only - the backend sends them to nobody else. */}
        {t(viewerIsStaff ? 'rechte_summary' : 'rechte_summary_customer', {
          account: countOf('account'),
          single: countOf('single'),
          staff: countOf('staff'),
        })}
      </span>
    </span>
  );
};

type AccessLabels = ReturnType<typeof useAccessLabels>;

/** The add form (when open), every member card and the "own only" hint. */
const RechteList = ({
  accessList,
  invite,
  viewer,
  canAdd,
  labels,
  defaultDial,
  actions,
}: {
  accessList: AccessList;
  invite: InviteForm;
  viewer: RechteViewer;
  canAdd: boolean;
  labels: AccessLabels;
  defaultDial: string;
  actions: RechteActions;
}) => {
  const { t } = useTranslation();
  const { members } = accessList;
  return (
    <div className="location-rechte-list" data-testid="rechte-list">
      {invite.open && (
        <RechteAddForm
          form={invite}
          canGrantAccount={accessList.canGrantAccount}
          accountScopeLabel={labels.accountScopeLabel}
        />
      )}

      {members.length === 0 && (
        <div className="location-rechte-empty" data-testid="rechte-empty">
          {t('rechte_empty')}
        </div>
      )}

      {members.map((member) => (
        <RechteMemberCard
          key={member.user_id}
          member={member}
          viewer={viewer}
          accessLabel={labels.accessLabel}
          actions={actions}
          defaultDial={defaultDial}
        />
      ))}

      {!viewer.canEdit && !canAdd && (
        <span
          className="location-rechte-no-permission"
          data-testid="rechte-no-permission"
        >
          {t('rechte_own_only')}
        </span>
      )}
    </div>
  );
};

const RevokeDialog = ({
  actions,
  accountScopeLabel,
}: {
  actions: RechteActions;
  accountScopeLabel: string;
}) => {
  const { t } = useTranslation();
  const { revokeTarget } = actions;
  return (
    <ConfirmDialog
      testId="rechte-revoke-dialog"
      show={revokeTarget !== null}
      title={t('rechte_revoke_title')}
      message={
        revokeTarget?.access === 'account'
          ? t('rechte_revoke_account_message', {
              name: displayName(revokeTarget),
              scope: accountScopeLabel,
            })
          : t('rechte_revoke_message', {
              name: revokeTarget ? displayName(revokeTarget) : '',
            })
      }
      confirmLabel={t('rechte_revoke')}
      cancelLabel={t('rechte_cancel')}
      confirming={actions.revoking}
      onCancel={() => actions.setRevokeTarget(null)}
      onConfirm={actions.revoke}
    />
  );
};

/**
 * Rechte (Berechtigungen): everyone who can see this object and how they are
 * notified. Access comes from two sources (see backend
 * progeo/helper/location_access.py):
 *
 * - Account membership (multi-access): sees every object of the account.
 *   Can't be revoked here, since that would affect all of the account's
 *   objects - shown with a hint instead.
 * - A ProgeoAccess row (single-access): sees only this object. Revoking
 *   deletes the row.
 *
 * The ProgeoAccess row doubles as the notification rule, so account members
 * get one created on demand the first time their notifications are changed.
 *
 * New people are added by email address (access/invite) - only by customer
 * admins and ProGeo staff, never by Kundennutzer. There is deliberately no
 * user picker: it listed the users of every customer sharing the account.
 */
const LocationRechteTab = () => {
  const { locationId, location } = useOutletContext<PortalOutletContext>();
  const auth = useAuth();
  const { t } = useTranslation();
  const accessList = useAccessList(locationId);
  const { viewer, canAdd } = useRechteViewer(accessList);
  const invite = useInviteForm({ auth, locationId, onAdded: accessList.load });
  const actions = useRechteActions({
    auth,
    locationId,
    setAccess: accessList.setAccess,
    load: accessList.load,
  });

  const labels = useAccessLabels(accessList.account);

  return (
    <>
      <PanelCard
        testId="page-location-rechte"
        title={
          <RechteTitle
            members={accessList.members}
            viewerIsStaff={viewer.viewerIsStaff}
          />
        }
        actions={
          canAdd && (
            <PillButton
              variant="accent"
              onClick={invite.toggle}
              testId="rechte-add-button"
              icon={<PlusIcon />}
              label={t('rechte_add_user')}
            />
          )
        }
      >
        {accessList.loading ? (
          <RechteLoading />
        ) : (
          <RechteList
            accessList={accessList}
            invite={invite}
            viewer={viewer}
            canAdd={canAdd}
            labels={labels}
            defaultDial={dialForLanguage(location?.language)}
            actions={actions}
          />
        )}
      </PanelCard>
      <RevokeDialog
        actions={actions}
        accountScopeLabel={labels.accountScopeLabel}
      />
    </>
  );
};

export default LocationRechteTab;
