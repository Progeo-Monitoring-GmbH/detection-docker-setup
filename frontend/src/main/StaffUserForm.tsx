import { type ComponentProps, useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import { Key } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import HoverDetails from '../components/ui/kit/HoverDetails';
import PasswordStrengthMeter, {
  evaluatePasswordStrength,
} from '../components/ui/PasswordStrengthMeter';
import { childTestId, repeatedTestId } from '../testIds';
import {
  applyPermissionPreset,
  copyPermissions,
  grantablePermissionGroups,
  selectedPermissionPreset,
} from './staffPermissions';
import {
  AccountPicker,
  initialNewUserAccounts,
  type UserAccount,
} from './staffAccounts';
import {
  DEFAULT_NEW_USER_PERMISSIONS,
  isValidEmail,
  permissionLabelOf,
  rowPermissions,
  type PermissionDef,
  type StaffUser,
} from './staffAdminData';

/* The dialog that creates or edits a user (StaffAdmin.tsx). */

/** What the dialog offers to pick from. */
export type UserFormChoices = {
  grantableCodes: string[];
  permissionDefs: PermissionDef[];
  /** The accounts the editor may hand out (account_choices: staff all, a customer admin their own). */
  accountChoices: UserAccount[];
  accountColorOf: (id: number) => string;
  /** The users whose permissions can be copied ("Berechtigungen übernehmen von"). */
  users: StaffUser[];
};

/** What the editor may set here. */
export type UserFormRights = {
  /** The staff switch - not for customer admins, who manage customers only. */
  staffFields: boolean;
  /** "Send invitation" (module_user_invitable). */
  canInvite: boolean;
  /** The active switch (module_user_disability) - without it the flag stays as it is. */
  canDisable: boolean;
  /** The editor is a customer admin: a new user needs one of their accounts, a user
   * without any drops out of their list. */
  customerAdmin: boolean;
  /** Why the accounts can't be changed here (another customer admin's) - null: they can. */
  accountsLocked: string | null;
};

type UserFormModalProps = {
  show: boolean;
  onHide: () => void;
  title: string;
  user: StaffUser | null;
  isNew: boolean;
  onSave: (data: Record<string, unknown>) => void;
  onGeneratePassword?: (user: StaffUser) => void;
  choices: UserFormChoices;
  rights: UserFormRights;
  /** data-testid of the dialog; its fields and buttons are "<testId>-<name>". */
  testId: string;
};

/** What the dialog asks before it goes on. */
type Ask =
  | { kind: 'password' }
  | { kind: 'deactivate'; payload: Record<string, unknown> }
  | null;

/**
 * The form's fields - from the user (or a new user's defaults) when the form
 * mounts: UserFormModal mounts a new form with every opening (useFormKey).
 */
const useUserFormState = ({
  user,
  grantableCodes,
  accountChoices,
  customerAdmin,
}: {
  user: StaffUser | null;
  grantableCodes: string[];
  accountChoices: UserAccount[];
  customerAdmin: boolean;
}) => {
  const [email, setEmail] = useState(user?.email || '');
  const [password, setPassword] = useState('');
  const [isStaff, setIsStaff] = useState(Boolean(user?.is_staff));
  const [isActive, setIsActive] = useState(
    user ? Boolean(user.is_active) : true,
  );
  const [sendInvite, setSendInvite] = useState(false);
  const [selectedPerms, setSelectedPerms] = useState<string[]>(() =>
    user
      ? rowPermissions(user)
      : DEFAULT_NEW_USER_PERMISSIONS.filter((code) =>
          grantableCodes.includes(code),
        ),
  );
  // A customer admin's new user: their accounts without a location (their only one).
  const [selectedAccounts, setSelectedAccounts] = useState<number[]>(() =>
    user
      ? (user.accounts ?? []).map((account) => account.id)
      : initialNewUserAccounts(accountChoices, customerAdmin),
  );
  // The user whose permissions were copied in - told until saved.
  const [copied, setCopied] = useState<{
    username: string;
    skipped: string[];
  } | null>(null);
  // Asked first (a ConfirmDialog inside this modal): a new password, or
  // saving with "active" switched off - the payload waits meanwhile.
  const [ask, setAsk] = useState<Ask>(null);

  return {
    email,
    setEmail,
    password,
    setPassword,
    isStaff,
    setIsStaff,
    isActive,
    setIsActive,
    sendInvite,
    setSendInvite,
    selectedPerms,
    setSelectedPerms,
    selectedAccounts,
    setSelectedAccounts,
    copied,
    setCopied,
    ask,
    setAsk,
  };
};
type UserFormState = ReturnType<typeof useUserFormState>;

/** The checkboxes of some permissions. */
const PermissionChecks = ({
  definitions,
  selected,
  onToggle,
  testId,
}: {
  definitions: PermissionDef[];
  selected: string[];
  onToggle: (code: string) => void;
  testId: string;
}) => (
  <div className="staff-permission-options">
    {definitions.map((def) => (
      <Form.Check
        key={def.code}
        type="checkbox"
        id={`perm-${def.code}`}
        label={def.label}
        checked={selected.includes(def.code)}
        onChange={() => onToggle(def.code)}
        {...repeatedTestId(`${testId}-permission`, def.code)}
      />
    ))}
  </div>
);

type PermissionGroup = ReturnType<
  typeof grantablePermissionGroups<PermissionDef>
>['groups'][number];

/** A permission group: its preset, what is selected and the checkboxes to customize it. */
const PermissionGroupBox = ({
  group,
  selected,
  onSelected,
  onToggle,
  grantableCodes,
  testId,
}: {
  group: PermissionGroup;
  selected: string[];
  onSelected: (update: (current: string[]) => string[]) => void;
  onToggle: (code: string) => void;
  grantableCodes: string[];
  testId: string;
}) => {
  const { t } = useTranslation();
  const selectedLabels = group.definitions
    .filter((def) => selected.includes(def.code))
    .map((def) => def.label);
  const preset = selectedPermissionPreset(selected, group, grantableCodes);
  return (
    <div className="col-12 col-md-6">
      <section
        className={`staff-permission-group staff-permission-group--${group.id}`}
        data-testid={childTestId(testId, `permission-group-${group.id}`)}
      >
        <div className="d-flex align-items-center justify-content-between gap-2">
          <strong>{t(group.labelKey)}</strong>
          <Form.Select
            size="sm"
            aria-label={t('staff_permission_preset_label', {
              group: t(group.labelKey),
            })}
            value={preset}
            onChange={(event) =>
              onSelected((current) =>
                applyPermissionPreset(
                  current,
                  group,
                  event.target.value,
                  grantableCodes,
                ),
              )
            }
            data-testid={childTestId(testId, `permission-preset-${group.id}`)}
          >
            {preset === 'custom' && (
              <option value="custom">{t('staff_permission_custom')}</option>
            )}
            {Object.keys(group.presets).map((presetKey) => (
              <option key={presetKey} value={presetKey}>
                {t(`staff_permission_preset_${presetKey}`)}
              </option>
            ))}
          </Form.Select>
        </div>
        <div
          className="staff-permission-summary"
          title={selectedLabels.join(', ')}
        >
          {selectedLabels.length
            ? selectedLabels.join(', ')
            : t('staff_permissions_none')}
        </div>
        <HoverDetails
          className="staff-permission-details"
          summary={t('staff_permission_customize')}
          testId={childTestId(testId, `permission-details-${group.id}`)}
        >
          <PermissionChecks
            definitions={group.definitions}
            selected={selected}
            onToggle={onToggle}
            testId={testId}
          />
        </HoverDetails>
      </section>
    </div>
  );
};

/** The permission groups - only what the editor may grant; a group without any is left out. */
const PermissionsBox = ({
  form,
  permissionDefs,
  grantableCodes,
  testId,
}: {
  form: UserFormState;
  permissionDefs: PermissionDef[];
  grantableCodes: string[];
  testId: string;
}) => {
  const { t } = useTranslation();
  const { shown, groups, ungrouped } = grantablePermissionGroups(
    permissionDefs,
    grantableCodes,
  );
  if (shown.length === 0) {
    return (
      <small className="text-muted">{t('staff_no_grantable_permissions')}</small>
    );
  }
  const togglePermission = (code: string) => {
    if (!grantableCodes.includes(code)) {
      return;
    }
    form.setSelectedPerms((current) =>
      current.includes(code)
        ? current.filter((item) => item !== code)
        : [...current, code],
    );
  };
  return (
    <div
      className="staff-permissions-box mb-2"
      data-testid={childTestId(testId, 'permissions')}
    >
      <div className="row g-2">
        {groups.map((group) => (
          <PermissionGroupBox
            key={group.id}
            group={group}
            selected={form.selectedPerms}
            onSelected={form.setSelectedPerms}
            onToggle={togglePermission}
            grantableCodes={grantableCodes}
            testId={testId}
          />
        ))}
        {ungrouped.length > 0 && (
          <OtherPermissions
            definitions={ungrouped}
            selected={form.selectedPerms}
            onToggle={togglePermission}
            testId={testId}
          />
        )}
      </div>
    </div>
  );
};

/** The permissions outside every group. */
const OtherPermissions = (props: ComponentProps<typeof PermissionChecks>) => {
  const { t } = useTranslation();
  return (
    <div className="col-12 col-md-6">
      <section className="staff-permission-group staff-permission-group--other">
        <strong>{t('staff_permission_group_other')}</strong>
        <PermissionChecks {...props} />
      </section>
    </div>
  );
};

/** "Copy permissions from" another user - and what was copied (or skipped). */
const PermissionCopy = ({
  form,
  user,
  users,
  permissionDefs,
  grantableCodes,
  testId,
}: {
  form: UserFormState;
  user: StaffUser | null;
  users: StaffUser[];
  permissionDefs: PermissionDef[];
  grantableCodes: string[];
  testId: string;
}) => {
  const { t } = useTranslation();
  // Everyone but the edited user, by name.
  const copySources = users
    .filter((other) => other.id !== user?.id)
    .sort((a, b) => a.username.localeCompare(b.username));
  const copyFrom = (sourceId: string) => {
    const source = copySources.find((other) => String(other.id) === sourceId);
    if (!source) {
      return;
    }
    const result = copyPermissions(
      form.selectedPerms,
      rowPermissions(source),
      grantableCodes,
    );
    form.setSelectedPerms(result.permissions);
    form.setCopied({ username: source.username, skipped: result.skipped });
  };
  const { copied } = form;
  return (
    <>
      <div className="d-flex flex-wrap align-items-end justify-content-between gap-2 mb-1">
        <Form.Label className="mb-0">
          {t('staff_field_permissions')}{' '}
          <small className="text-muted">{t('staff_field_permissions_hint')}</small>
        </Form.Label>
        {copySources.length > 0 && grantableCodes.length > 0 && (
          <Form.Select
            size="sm"
            className="staff-permission-copy"
            aria-label={t('staff_permission_copy_from')}
            // Always back to the prompt: picking the same user again copies again.
            value=""
            onChange={(event) => copyFrom(event.target.value)}
            data-testid={childTestId(testId, 'permission-copy')}
          >
            <option value="">{t('staff_permission_copy_from')}</option>
            {copySources.map((other) => (
              <option key={other.id} value={other.id}>
                {t('staff_permission_copy_option', {
                  username: other.username,
                  count: rowPermissions(other).length,
                })}
              </option>
            ))}
          </Form.Select>
        )}
      </div>
      {copied && (
        <div
          className="small text-muted mb-2"
          data-testid={childTestId(testId, 'permission-copied')}
        >
          {t('staff_permission_copied', { username: copied.username })}
          {copied.skipped.length > 0 &&
            ` ${t('staff_permission_copy_skipped', {
              codes: copied.skipped
                .map((code) => permissionLabelOf(permissionDefs, code))
                .join(', '),
            })}`}
        </div>
      )}
    </>
  );
};

/** The new user's password. */
const PasswordField = ({
  form,
  testId,
}: {
  form: UserFormState;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <Form.Group className="mb-3">
      <Form.Label>{t('staff_field_password')}</Form.Label>
      <Form.Control
        type="text"
        value={form.password}
        onChange={(event) => form.setPassword(event.target.value)}
        placeholder={t('staff_field_password_placeholder')}
        data-testid={childTestId(testId, 'password')}
      />
      {/* Empty: the server generates one - typed: it has to be a good one. */}
      {form.password && (
        <div className="mt-2">
          <PasswordStrengthMeter
            password={form.password}
            testId={childTestId(testId, 'password')}
          />
        </div>
      )}
    </Form.Group>
  );
};

/** The accounts of the user - with a warning when a customer admin picks none of theirs. */
const AccountsField = ({
  form,
  accountChoices,
  accountsLocked,
  accountColorOf,
  warning,
  testId,
}: {
  form: UserFormState;
  accountChoices: UserAccount[];
  accountsLocked: string | null;
  accountColorOf: (id: number) => string;
  /** The warning shown below, if any. */
  warning: string | null;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <Form.Group className="mb-3">
      <Form.Label>
        {t('staff_field_accounts')}{' '}
        <small className="text-muted">{t('staff_field_accounts_hint')}</small>
      </Form.Label>
      <AccountPicker
        choices={accountChoices}
        selected={form.selectedAccounts}
        onChange={form.setSelectedAccounts}
        locked={accountsLocked}
        colorOf={accountColorOf}
        testId={`${testId}-accounts`}
      />
      {warning && (
        <small
          className="text-danger d-block mt-1"
          data-testid={childTestId(testId, 'accounts-none')}
        >
          {warning}
        </small>
      )}
    </Form.Group>
  );
};

/** The staff, active and invitation switches - each only where the editor may set it. */
const UserSwitches = ({
  form,
  staffFields,
  canDisable,
  showInvite,
  testId,
}: {
  form: UserFormState;
  staffFields: boolean;
  canDisable: boolean;
  showInvite: boolean;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <div className="staff-user-switches mb-3">
      {staffFields && (
        <Form.Check
          type="switch"
          id="staff-switch"
          label={t('staff_field_is_staff')}
          checked={form.isStaff}
          onChange={(event) => form.setIsStaff(event.target.checked)}
          data-testid={childTestId(testId, 'is-staff')}
        />
      )}
      {canDisable && (
        <Form.Check
          type="switch"
          id="active-switch"
          label={t('staff_field_is_active')}
          checked={form.isActive}
          onChange={(event) => form.setIsActive(event.target.checked)}
          data-testid={childTestId(testId, 'is-active')}
        />
      )}
      {showInvite && (
        <Form.Check
          type="switch"
          id="invite-switch"
          label={t('staff_field_send_invite')}
          title={t('staff_field_send_invite_hint')}
          checked={form.sendInvite}
          disabled={!form.email}
          onChange={(event) => form.setSendInvite(event.target.checked)}
          data-testid={childTestId(testId, 'send-invite')}
        />
      )}
    </div>
  );
};

/** The texts of the confirmation, by what is asked. */
const ASK_TEXTS = {
  deactivate: {
    title: 'staff_deactivate_confirm_title',
    body: 'staff_deactivate_confirm_body',
    yes: 'staff_deactivate_confirm_yes',
    testId: 'staff-user-deactivate-dialog',
  },
  password: {
    title: 'staff_password_confirm_title',
    body: 'staff_password_confirm_body',
    yes: 'staff_password_confirm_yes',
    testId: 'staff-user-password-dialog',
  },
};

/** Inside the modal: above it, and its focus trap leaves the buttons usable. */
const AskDialog = ({
  ask,
  user,
  onSave,
  onGeneratePassword,
  onClose,
}: {
  ask: Ask;
  user: StaffUser | null;
  onSave: (data: Record<string, unknown>) => void;
  onGeneratePassword?: (user: StaffUser) => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const texts = ASK_TEXTS[ask?.kind === 'deactivate' ? 'deactivate' : 'password'];
  const username = user?.username ?? '';
  return (
    <ConfirmDialog
      show={ask !== null && user !== null}
      title={t(texts.title)}
      message={t(texts.body, { username })}
      confirmLabel={t(texts.yes)}
      cancelLabel={t('staff_cancel')}
      onConfirm={() => {
        if (ask?.kind === 'deactivate') {
          onSave(ask.payload);
        } else if (ask?.kind === 'password' && user && onGeneratePassword) {
          onGeneratePassword(user);
        }
        onClose();
      }}
      onCancel={onClose}
      testId={texts.testId}
    />
  );
};

/** The payload of a save - only what the editor may change. */
const savePayload = (
  form: UserFormState,
  { staffFields, accountsLocked, isNew }: {
    staffFields: boolean;
    accountsLocked: string | null;
    isNew: boolean;
  },
) => {
  const payload: Record<string, unknown> = {
    email: form.email,
    is_active: form.isActive,
    permissions: form.selectedPerms,
  };
  if (staffFields) {
    payload.is_staff = form.isStaff;
  }
  // The wanted accounts (within the editor's choices) - not where they can't be changed.
  if (!accountsLocked) {
    payload.accounts = form.selectedAccounts;
  }
  // A new user's login name is their email address (the server derives it).
  if (isNew) {
    if (form.password) {
      payload.password = form.password;
    }
    payload.send_invite = form.sendInvite;
  }
  return payload;
};

/** A new user can't be saved: no valid address, a weak typed password or none of a customer admin's accounts. */
const newUserIncomplete = (form: UserFormState, missingAccount: boolean) =>
  !isValidEmail(form.email) ||
  (form.password !== '' && !evaluatePasswordStrength(form.password).valid) ||
  missingAccount;

/** Saving would switch an active user off - asked first. */
const deactivates = (
  user: StaffUser | null,
  isActive: boolean,
  mayDisable: boolean,
) => mayDisable && Boolean(user?.is_active) && !isActive;

/**
 * None of the editor's accounts picked: a customer admin's new user would be
 * invisible to them, an existing one drops out of their list. `missing`:
 * a customer admin picked none; `warningKey`: what to tell them, if anything.
 */
const accountsCheck = (
  choices: UserAccount[],
  selected: number[],
  {
    customerAdmin,
    accountsLocked,
    isNew,
  }: { customerAdmin: boolean; accountsLocked: string | null; isNew: boolean },
) => {
  const noAccount = !choices.some((account) => selected.includes(account.id));
  const missing = customerAdmin && noAccount;
  let warningKey: string | null = null;
  if (missing && !accountsLocked) {
    warningKey = isNew ? 'staff_accounts_required' : 'staff_accounts_leave_hint';
  }
  return { missing, warningKey };
};

/** A new password (existing users, staff), cancel and save. */
const UserFormFooter = ({
  offerPassword,
  onAskPassword,
  onCancel,
  onSave,
  saveDisabled,
  testId,
}: {
  offerPassword: boolean;
  onAskPassword: () => void;
  onCancel: () => void;
  onSave: () => void;
  saveDisabled: boolean;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <Modal.Footer>
      {offerPassword && (
        <>
          <small className="text-muted me-auto staff-invite-hint">
            {t('staff_password_invite_hint')}
          </small>
          <Button
            variant="outline-warning"
            onClick={onAskPassword}
            data-testid={childTestId(testId, 'generate-password')}
          >
            <Key className="me-1" />
            {t('staff_generate_password')}
          </Button>
        </>
      )}
      <Button
        variant="secondary"
        onClick={onCancel}
        data-testid={childTestId(testId, 'cancel')}
      >
        {t('staff_cancel')}
      </Button>
      <Button
        variant="primary"
        onClick={onSave}
        disabled={saveDisabled}
        data-testid={childTestId(testId, 'save')}
      >
        {t('staff_save')}
      </Button>
    </Modal.Footer>
  );
};

type UserFormFieldsProps = {
  form: UserFormState;
  isNew: boolean;
  user: StaffUser | null;
  choices: UserFormChoices;
  rights: UserFormRights;
  accountsWarning: string | null;
  testId: string;
};

/** The fields of the dialog: address, password (new users), accounts, switches, permissions. */
const UserFormFields = ({
  form,
  isNew,
  user,
  choices,
  rights,
  accountsWarning,
  testId,
}: UserFormFieldsProps) => {
  const { accountChoices } = choices;
  const { t } = useTranslation();
  return (
    <Form>
      <Form.Group className="mb-3">
        <Form.Label>{t('staff_field_email')}</Form.Label>
        <Form.Control
          type="email"
          value={form.email}
          onChange={(event) => form.setEmail(event.target.value)}
          placeholder="email"
          data-testid={childTestId(testId, 'email')}
        />
      </Form.Group>
      {isNew && <PasswordField form={form} testId={testId} />}

      {accountChoices.length > 0 && (
        <AccountsField
          form={form}
          accountChoices={accountChoices}
          accountsLocked={rights.accountsLocked}
          accountColorOf={choices.accountColorOf}
          warning={accountsWarning}
          testId={testId}
        />
      )}

      <UserSwitches
        form={form}
        staffFields={rights.staffFields}
        canDisable={rights.canDisable}
        showInvite={isNew && rights.canInvite}
        testId={testId}
      />

      <PermissionsSection form={form} user={user} choices={choices} testId={testId} />
    </Form>
  );
};

/** The permissions: copied from another user, then picked one by one. */
const PermissionsSection = ({
  form,
  user,
  choices,
  testId,
}: Pick<UserFormFieldsProps, 'form' | 'user' | 'choices' | 'testId'>) => (
  <>
    <PermissionCopy
      form={form}
      user={user}
      users={choices.users}
      permissionDefs={choices.permissionDefs}
      grantableCodes={choices.grantableCodes}
      testId={testId}
    />
    <PermissionsBox
      form={form}
      permissionDefs={choices.permissionDefs}
      grantableCodes={choices.grantableCodes}
      testId={testId}
    />
  </>
);

/**
 * The dialog's form state, the accounts check (warning, what a new user still
 * misses) and saving - asking first when the user would be deactivated.
 */
const useUserFormSubmit = ({
  user,
  isNew,
  onSave,
  choices,
  rights,
}: Pick<UserFormModalProps, 'user' | 'isNew' | 'onSave' | 'choices' | 'rights'>) => {
  const { t } = useTranslation();
  const form = useUserFormState({
    user,
    grantableCodes: choices.grantableCodes,
    accountChoices: choices.accountChoices,
    customerAdmin: rights.customerAdmin,
  });

  const handleSubmit = () => {
    const payload = savePayload(form, { ...rights, isNew });
    if (deactivates(user, form.isActive, !isNew && rights.canDisable)) {
      form.setAsk({ kind: 'deactivate', payload });
      return;
    }
    onSave(payload);
  };

  const accounts = accountsCheck(choices.accountChoices, form.selectedAccounts, {
    ...rights,
    isNew,
  });
  const accountsWarning = accounts.warningKey ? t(accounts.warningKey) : null;
  return { form, handleSubmit, accounts, accountsWarning };
};

/** The form of one opening: its fields, the buttons and what it asks first. */
const UserForm = ({
  onHide,
  user,
  isNew,
  onSave,
  onGeneratePassword,
  choices,
  rights,
  testId,
}: Omit<UserFormModalProps, 'show' | 'title'>) => {
  const { form, handleSubmit, accounts, accountsWarning } = useUserFormSubmit({
    user,
    isNew,
    onSave,
    choices,
    rights,
  });

  return (
    <>
      <Modal.Body>
        <UserFormFields
          form={form}
          isNew={isNew}
          user={user}
          choices={choices}
          rights={rights}
          accountsWarning={accountsWarning}
          testId={testId}
        />
      </Modal.Body>
      <UserFormFooter
        offerPassword={!isNew && Boolean(onGeneratePassword && user)}
        onAskPassword={() => form.setAsk({ kind: 'password' })}
        onCancel={onHide}
        onSave={handleSubmit}
        saveDisabled={isNew && newUserIncomplete(form, accounts.missing)}
        testId={testId}
      />
      <AskDialog
        ask={form.ask}
        user={user}
        onSave={onSave}
        onGeneratePassword={onGeneratePassword}
        onClose={() => form.setAsk(null)}
      />
    </>
  );
};

/**
 * A key that changes with every opening of the dialog, and when what it edits
 * changes while it is open - not on closing: the form stays as it is while
 * the dialog fades out.
 */
const useFormKey = (show: boolean, edited: string) => {
  const [seen, setSeen] = useState({ show, edited, key: 0 });
  if (seen.show !== show || (show && seen.edited !== edited)) {
    setSeen({
      show,
      edited: show ? edited : seen.edited,
      key: show ? seen.key + 1 : seen.key,
    });
  }
  return seen.key;
};

const UserFormModal = ({ show, title, ...form }: UserFormModalProps) => {
  // Fresh fields with every opening: the form is mounted anew (its state
  // starts from the user), never reset.
  const key = useFormKey(
    show,
    `${form.user?.id ?? 'new'}:${form.choices.grantableCodes.join(',')}`,
  );
  return (
    <Modal
      show={show}
      onHide={form.onHide}
      centered
      size="xl"
      data-testid={form.testId}
    >
      <Modal.Header closeButton>
        <Modal.Title>{title}</Modal.Title>
      </Modal.Header>
      <UserForm key={key} {...form} />
    </Modal>
  );
};

export default UserFormModal;
