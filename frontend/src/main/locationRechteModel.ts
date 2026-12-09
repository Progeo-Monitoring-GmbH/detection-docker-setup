// Types, constants and pure rules of the Rechte tab (LocationRechteTab.tsx).

export type MemberAccess = {
  id: number;
  user?: number | null;
  transport?: number | null;
  type?: number | null;
  /** Assigned as Objektleitung (Einstellungen) - the only staff customers see. */
  objektleitung?: boolean;
};

type UserContact = {
  user_id: number;
  username: string;
  full_name?: string | null;
  email?: string | null;
  mobile?: string | null;
  /** The user's messenger when it has an address (profile). */
  messenger?: 'signal' | 'whatsapp' | 'matrix' | null;
  last_login?: string | null;
};

export type Scope = 'single' | 'account';

/** "staff" = ProGeo team: sees every object; managed in Einstellungen. */
export type Access = Scope | 'staff';

/**
 * One person with access to this object: "account" = member of the
 * object's Account (multi-access, all its objects), "single" = only a
 * ProgeoAccess row for this object. `rule` is their notification rule for
 * this object, if any (account members may have none = silent).
 */
export type Member = UserContact & {
  access: Access;
  /** An account member holding the customer admin permission - only staff take them out. */
  customer_admin?: boolean;
  single: boolean;
  rule: MemberAccess | null;
};

/** The location's account - "All objects of <name> (n objects)". */
export type AccountInfo = { id: number; name: string; location_count: number };

/** GET access/: the people and what the viewer may do with them. */
export type AccessAnswer = {
  members: Member[];
  canGrantAccount: boolean;
  /** can_grant_account without the staff shortcut (mayGrantAccount). */
  canGrantAccountAsCustomer: boolean;
  canInvite: boolean;
  canRevokeAccount: boolean;
  account: AccountInfo | null;
};

/** The contact field being filled in for a member without email/mobile. */
export type ContactEdit = {
  userId: number;
  field: 'email' | 'mobile';
  value: string;
};

export const ACCESS_LABEL_KEYS: Record<Access, string> = {
  single: 'rechte_scope_single',
  account: 'rechte_scope_account',
  staff: 'rechte_scope_staff',
};

// ProgeoAccess.NotifiTrans / NotifiTypes bit values. The channels combine;
// 4 is the legacy "E-Mail + SMS" value, read as (and saved as) 1 | 2.
export const TRANSPORT_EMAIL = 1;
export const TRANSPORT_SMS = 2;
const TRANSPORT_LEGACY_BOTH = 4;
export const TRANSPORT_MESSENGER = 8;
export const CHANNEL_OPTIONS = [
  { value: TRANSPORT_EMAIL, labelKey: 'rechte_transport_email' },
  { value: TRANSPORT_SMS, labelKey: 'rechte_transport_sms' },
  { value: TRANSPORT_MESSENGER, labelKey: 'rechte_transport_messenger' },
];
export const MESSENGER_LABELS = {
  signal: 'Signal',
  whatsapp: 'WhatsApp',
  matrix: 'Matrix',
};
export const channelBits = (transport: number) =>
  transport & TRANSPORT_LEGACY_BOTH
    ? (transport & ~TRANSPORT_LEGACY_BOTH) | TRANSPORT_EMAIL | TRANSPORT_SMS
    : transport;
export const TYPE_OPTIONS = [
  { value: 1, labelKey: 'rechte_type_alarm' },
  { value: 2, labelKey: 'rechte_type_timeout' },
  { value: 4, labelKey: 'rechte_type_news' },
];

export const initialsOf = (name?: string | null) =>
  (name || '?')
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || '?';

export const displayName = (user: UserContact) =>
  user.full_name || user.username;

/** Answer of POST access/invite (backend helper/location_invites.py). */
export type InviteStatus = 'granted' | 'invited' | 'already' | 'staff';

export const INVITE_MESSAGE_KEYS: Record<InviteStatus, string> = {
  granted: 'rechte_invite_granted',
  invited: 'rechte_invite_invited',
  already: 'rechte_invite_already',
  staff: 'rechte_invite_staff',
};

export const isValidInviteEmail = (email: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

/** The member's rule body for POST access/: update it, or create one. */
export const ruleBody = (member: Member, transport: number, type: number) =>
  member.rule
    ? { id: member.rule.id, transport, type }
    : { user_id: member.user_id, transport, type };

/** POST access/delete/ body: account members leave the account; single access loses its rule. */
export const revokeBody = (member: Member) =>
  member.access === 'account'
    ? { user_id: member.user_id, scope: 'account' }
    : member.rule
      ? { id: member.rule.id }
      : null;

/** The contact fields a member still lacks (email, mobile) with their labels. */
export const missingContactFields = (member: Member) =>
  [
    !member.email?.trim() && {
      field: 'email' as const,
      label: 'rechte_field_email',
      add: 'rechte_add_email',
    },
    !member.mobile?.trim() && {
      field: 'mobile' as const,
      label: 'rechte_field_mobile',
      add: 'rechte_add_mobile',
    },
  ].filter(Boolean) as {
    field: 'email' | 'mobile';
    label: string;
    add: string;
  }[];

/**
 * May the viewer change this member's notification rule? Their own always;
 * other people's with module_notifications_edit - a staff member's only as
 * staff.
 */
export const mayEditRule = ({
  canEdit,
  viewerIsStaff,
  memberIsStaff,
  isOwn,
}: {
  canEdit: boolean;
  viewerIsStaff: boolean;
  memberIsStaff: boolean;
  isOwn: boolean;
}) => isOwn || (canEdit && (!memberIsStaff || viewerIsStaff));

/**
 * May the viewer revoke this member's access here? Single access with
 * module_notifications_edit or as a customer admin of the account (backend:
 * can_revoke_account); account members only as such a customer admin (or
 * staff) - it takes them out of the account, so never oneself, and another
 * customer admin only staff (helper/account_members.py). ProGeo staff see
 * every object anyway: nothing to revoke.
 */
export const mayRevoke = ({
  access,
  isOwn,
  canEdit,
  canRevokeAccount,
  memberIsCustomerAdmin = false,
  viewerIsStaff = false,
}: {
  access: Access;
  isOwn: boolean;
  canEdit: boolean;
  canRevokeAccount: boolean;
  memberIsCustomerAdmin?: boolean;
  viewerIsStaff?: boolean;
}) => {
  if (access === 'single') {
    return canEdit || canRevokeAccount;
  }
  return (
    access === 'account' &&
    canRevokeAccount &&
    !isOwn &&
    (!memberIsCustomerAdmin || viewerIsStaff)
  );
};

/**
 * May the viewer add people here at all? A Kundenadmin (role, from
 * module_locations_edit) or a customer admin (module_customer_admin_enabled -
 * they manage their account's users anyway; backend _is_customer_admin) -
 * never a Kundennutzer. The button also needs module_notifications_add and
 * module_user_invitable.
 */
export const mayAddPeople = ({
  role,
  isCustomerAdmin,
}: {
  role: string;
  isCustomerAdmin: boolean;
}) => role !== 'nutzer' || isCustomerAdmin;

/**
 * May the viewer invite with the account scope ("All objects of <account>")?
 * Staff and customer admins who are members of the account (backend
 * _may_manage_account). In "view as normal user" the backend still answers
 * as staff, so a viewer without the staff flags (viewerIsStaff, the UI's)
 * gets `can_grant_account_as_customer` - the rule without the staff
 * shortcut; an older backend without it grants nothing.
 */
export const mayGrantAccount = ({
  viewerIsStaff,
  canGrantAccount,
  canGrantAccountAsCustomer,
}: {
  viewerIsStaff: boolean;
  canGrantAccount: boolean;
  canGrantAccountAsCustomer?: boolean;
}) => (viewerIsStaff ? canGrantAccount : Boolean(canGrantAccountAsCustomer));

/** What the viewer may do on the tab (shared by every member card). */
export type RechteViewer = {
  viewerId: number | null;
  viewerIsStaff: boolean;
  canEdit: boolean;
  /** module_user_revokable - revoking at all. */
  revokable: boolean;
  canRevoke: boolean;
  canRevokeAccount: boolean;
  /**
   * Manages the members of the location's account (staff, customer admins
   * of it - mayGrantAccount) - with or without module_user_revokable.
   */
  managesAccount: boolean;
};

/**
 * Does the viewer see the revoke buttons at all? Who may revoke - and who
 * manages this location (module_notifications_edit, or the account's
 * members) but lacks module_user_revokable: locked, with the hint naming the
 * permission. Everyone else sees none.
 */
export const showsRevoke = (viewer: RechteViewer) =>
  viewer.canRevoke ||
  (!viewer.revokable &&
    (viewer.canEdit || viewer.canRevokeAccount || viewer.managesAccount));

/** Per member: may the viewer revoke them / change their rule, and why not (i18n key). */
export const memberLocks = (member: Member, viewer: RechteViewer) => {
  const {
    viewerId,
    viewerIsStaff,
    canEdit,
    revokable,
    canRevokeAccount,
    managesAccount,
  } = viewer;
  // A staff member's notifications only staff can change (customers see
  // staff only as Objektleitung).
  const isStaff = member.access === 'staff';
  const isOwn = viewerId != null && member.user_id === viewerId;
  const revokeRule = {
    access: member.access,
    isOwn,
    memberIsCustomerAdmin: Boolean(member.customer_admin),
    viewerIsStaff,
  };
  const revokeLocked = !mayRevoke({
    ...revokeRule,
    canEdit: revokable && canEdit,
    canRevokeAccount: revokable && canRevokeAccount,
  });
  // Without module_user_revokable: would the viewer revoke this member with it?
  // (can_revoke_account already needs it - managesAccount does not.)
  const accountManager = canRevokeAccount || managesAccount;
  const permissionMissing =
    !revokable &&
    mayRevoke({ ...revokeRule, canEdit, canRevokeAccount: accountManager });
  const ruleLocked = !mayEditRule({
    canEdit,
    viewerIsStaff,
    memberIsStaff: isStaff,
    isOwn,
  });
  const hintKey = permissionMissing
    ? 'rechte_revoke_permission_hint'
    : lockedHintKey({
        isStaff,
        viewerIsStaff,
        isOwn,
        access: member.access,
        canRevokeAccount: accountManager,
      });
  return { isStaff, revokeLocked, ruleLocked, hintKey };
};

/** Why the revoke button is locked for this member (i18n key) - the permission aside. */
const lockedHintKey = ({
  isStaff,
  viewerIsStaff,
  isOwn,
  access,
  canRevokeAccount,
}: {
  isStaff: boolean;
  viewerIsStaff: boolean;
  isOwn: boolean;
  access: Access;
  canRevokeAccount: boolean;
}) => {
  if (isStaff) {
    return viewerIsStaff ? 'rechte_staff_hint_staff' : 'rechte_staff_hint';
  }
  return isOwn && access === 'account' && canRevokeAccount
    ? 'rechte_revoke_own_hint'
    : 'rechte_account_revoke_hint';
};
