import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import PillButton from '../components/ui/kit/PillButton';
import LabeledInput from '../components/ui/kit/LabeledInput';
import PhoneInput from '../components/ui/PhoneInput';
import { formatDate } from './dateFormat';
import { repeatedTestId } from '../testIds';
import {
  CHANNEL_OPTIONS,
  MESSENGER_LABELS,
  TRANSPORT_EMAIL,
  TRANSPORT_MESSENGER,
  TRANSPORT_SMS,
  TYPE_OPTIONS,
  channelBits,
  displayName,
  initialsOf,
  memberLocks,
  missingContactFields,
  showsRevoke,
} from './locationRechteModel';
import type {
  Access,
  ContactEdit,
  Member,
  RechteViewer,
} from './locationRechteModel';
import type { RechteActions } from './useRechteActions';

/** The colours per scope: .location-rechte-badge--<scope> in LocationRechteTab.css. */
const ScopeBadge = ({ scope, label }: { scope: Access; label: string }) => (
  <span className={`location-rechte-badge location-rechte-badge--${scope}`}>
    {label}
  </span>
);

type MemberCardProps = {
  member: Member;
  viewer: RechteViewer;
  accessLabel: (access: Access) => string;
  actions: RechteActions;
  defaultDial: string;
};

/** The phone input for the mobile number, a plain one for the email address. */
const ContactInput = ({
  editing,
  label,
  onChange,
  defaultDial,
}: {
  editing: ContactEdit;
  label: string;
  onChange: (edit: ContactEdit) => void;
  defaultDial: string;
}) =>
  editing.field === 'mobile' ? (
    <PhoneInput
      testId="rechte-contact-input"
      label={label}
      value={editing.value}
      onChange={(value) => onChange({ ...editing, value })}
      defaultDial={defaultDial}
    />
  ) : (
    <LabeledInput
      testId="rechte-contact-input"
      label={label}
      value={editing.value}
      onChange={(value) => onChange({ ...editing, value })}
    />
  );

/** One missing contact field: its input while being edited, else an "add" button. */
const ContactFixField = ({
  member,
  field,
  label,
  add,
  actions,
  defaultDial,
}: {
  member: Member;
  field: ContactEdit['field'];
  label: string;
  add: string;
  actions: RechteActions;
  defaultDial: string;
}) => {
  const { t } = useTranslation();
  const { contactEdit, setContactEdit } = actions;
  const editing =
    contactEdit &&
    contactEdit.userId === member.user_id &&
    contactEdit.field === field
      ? contactEdit
      : null;
  if (!editing) {
    return (
      <PillButton
        testId="rechte-contact-add"
        testKey={`${member.user_id}-${field}`}
        variant="ghost"
        label={t(add)}
        onClick={() =>
          setContactEdit({ userId: member.user_id, field, value: '' })
        }
      />
    );
  }
  return (
    <div className="location-rechte-contact-edit">
      <ContactInput
        editing={editing}
        label={t(label)}
        onChange={setContactEdit}
        defaultDial={defaultDial}
      />
      <PillButton
        testId="rechte-contact-save"
        label={t('rechte_save')}
        onClick={actions.saveContact}
      />
    </div>
  );
};

/** The add/edit buttons for the member's missing email and mobile. */
const ContactFix = ({
  member,
  gaps,
  actions,
  defaultDial,
}: {
  member: Member;
  gaps: ReturnType<typeof missingContactFields>;
  actions: RechteActions;
  defaultDial: string;
}) => (
  <div
    className="location-rechte-contact-fix"
    {...repeatedTestId('rechte-contact-fix', member.user_id)}
  >
    {gaps.map((gap) => (
      <ContactFixField
        key={gap.field}
        member={member}
        {...gap}
        actions={actions}
        defaultDial={defaultDial}
      />
    ))}
  </div>
);

/** Name, scope badge(s) and email of a member. */
const MemberIdentity = ({
  member,
  isStaff,
  accessLabel,
}: {
  member: Member;
  isStaff: boolean;
  accessLabel: (access: Access) => string;
}) => {
  const { t } = useTranslation();
  return (
    <div className="location-rechte-member-info">
      <div className="location-rechte-member-name-row">
        <span
          className="location-rechte-member-name"
          {...repeatedTestId('rechte-member-name', member.user_id)}
        >
          {displayName(member)}
        </span>
        <ScopeBadge scope={member.access} label={accessLabel(member.access)} />
        {isStaff && member.rule?.objektleitung && (
          <ScopeBadge scope="account" label={t('rechte_objektleitung')} />
        )}
      </div>
      <div
        className="location-rechte-member-email"
        {...repeatedTestId('rechte-member-email', member.user_id)}
      >
        {member.email || '–'}
      </div>
    </div>
  );
};

const LastLogin = ({ member }: { member: Member }) => {
  const { t } = useTranslation();
  return (
    <div className="location-rechte-last-login">
      <div className="location-rechte-label location-rechte-label--tight">
        {t('rechte_last_login')}
      </div>
      <div
        className="location-rechte-last-login-value"
        {...repeatedTestId('rechte-member-last-login', member.user_id)}
      >
        {member.last_login
          ? formatDate(member.last_login)
          : t('rechte_never_logged_in')}
      </div>
    </div>
  );
};

const RevokeButton = ({
  member,
  locked,
  hint,
  onRevoke,
}: {
  member: Member;
  locked: boolean;
  hint: string;
  onRevoke: (member: Member) => void;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => onRevoke(member)}
      {...repeatedTestId('rechte-revoke', member.user_id)}
      disabled={locked}
      title={locked ? hint : t('rechte_revoke')}
      className={
        locked
          ? 'location-rechte-revoke location-rechte-revoke--locked'
          : 'location-rechte-revoke'
      }
    >
      {t('rechte_revoke')}
    </button>
  );
};

const ChannelTrack = ({
  member,
  disabled,
  onTransport,
}: {
  member: Member;
  disabled: boolean;
  onTransport: (member: Member, value: number) => void;
}) => {
  const { t } = useTranslation();
  const transport = channelBits(member.rule?.transport ?? 0);
  const available: Record<number, boolean> = {
    [TRANSPORT_EMAIL]: Boolean(member.email?.trim()),
    [TRANSPORT_SMS]: Boolean(member.mobile?.trim()),
    [TRANSPORT_MESSENGER]: Boolean(member.messenger),
  };
  return (
    <div>
      <div className="location-rechte-label">{t('rechte_channel')}</div>
      <div className="location-rechte-track">
        <PillButton
          testId="rechte-channel"
          testKey={`${member.user_id}-0`}
          label={t('rechte_transport_silent')}
          active={transport === 0}
          disabled={disabled}
          onClick={() => onTransport(member, 0)}
        />
        {CHANNEL_OPTIONS.map((option) => {
          const active = (transport & option.value) !== 0;
          const isMessenger = option.value === TRANSPORT_MESSENGER;
          return (
            <PillButton
              key={option.value}
              testId="rechte-channel"
              testKey={`${member.user_id}-${option.value}`}
              label={
                isMessenger && member.messenger
                  ? MESSENGER_LABELS[member.messenger]
                  : t(option.labelKey)
              }
              active={active}
              // An active channel can always be switched off.
              disabled={disabled || (!active && !available[option.value])}
              title={
                isMessenger && !member.messenger
                  ? t('rechte_messenger_missing')
                  : undefined
              }
              onClick={() => onTransport(member, transport ^ option.value)}
            />
          );
        })}
      </div>
    </div>
  );
};

const TypeTrack = ({
  member,
  disabled,
  onToggleType,
}: {
  member: Member;
  disabled: boolean;
  onToggleType: (member: Member, bit: number) => void;
}) => {
  const { t } = useTranslation();
  const type = member.rule?.type ?? 0;
  const silent = channelBits(member.rule?.transport ?? 0) === 0;
  return (
    <div>
      <div className="location-rechte-label">{t('rechte_type')}</div>
      <div className="location-rechte-track">
        {TYPE_OPTIONS.map((option) => (
          <PillButton
            key={option.value}
            testId="rechte-type"
            testKey={`${member.user_id}-${option.value}`}
            label={t(option.labelKey)}
            active={(type & option.value) !== 0}
            disabled={disabled || silent}
            onClick={() => onToggleType(member, option.value)}
          />
        ))}
      </div>
    </div>
  );
};

/** Avatar, identity, last login and (for who may revoke) the revoke button. */
const MemberHead = ({
  member,
  isStaff,
  accessLabel,
  revokeButton,
}: {
  member: Member;
  isStaff: boolean;
  accessLabel: (access: Access) => string;
  revokeButton: ReactNode;
}) => (
  <div className="location-rechte-member-head">
    <div className="location-rechte-avatar">
      {initialsOf(displayName(member))}
    </div>
    <MemberIdentity
      member={member}
      isStaff={isStaff}
      accessLabel={accessLabel}
    />
    <LastLogin member={member} />
    {revokeButton}
  </div>
);

/** The member's notification rule: channels and types. */
const RuleSettings = ({
  member,
  locked,
  actions,
}: {
  member: Member;
  locked: boolean;
  actions: RechteActions;
}) => (
  <div className="location-rechte-settings">
    <ChannelTrack
      member={member}
      disabled={locked}
      onTransport={actions.setTransport}
    />
    <TypeTrack
      member={member}
      disabled={locked}
      onToggleType={actions.toggleType}
    />
  </div>
);

/** One person with access: head (name, scope, revoke), channels, types, contact fix. */
export const RechteMemberCard = ({
  member,
  viewer,
  accessLabel,
  actions,
  defaultDial,
}: MemberCardProps) => {
  const { t } = useTranslation();
  const { isStaff, revokeLocked, ruleLocked, hintKey } = memberLocks(
    member,
    viewer,
  );
  const lockedHint = t(hintKey);
  // Locked (with the reason) also without module_user_revokable - see showsRevoke.
  const revokeShown = showsRevoke(viewer);
  const contactGaps = missingContactFields(member);
  return (
    <div
      className="location-rechte-member"
      {...repeatedTestId('rechte-member', member.user_id)}
    >
      <MemberHead
        member={member}
        isStaff={isStaff}
        accessLabel={accessLabel}
        revokeButton={
          revokeShown && (
            <RevokeButton
              member={member}
              locked={revokeLocked}
              hint={lockedHint}
              onRevoke={actions.setRevokeTarget}
            />
          )
        }
      />

      <RuleSettings member={member} locked={ruleLocked} actions={actions} />

      {!isStaff && viewer.canEdit && contactGaps.length > 0 && (
        <ContactFix
          member={member}
          gaps={contactGaps}
          actions={actions}
          defaultDial={defaultDial}
        />
      )}

      {revokeLocked && revokeShown && (
        <div
          className="location-rechte-locked-hint"
          {...repeatedTestId('rechte-locked-hint', member.user_id)}
        >
          {lockedHint}
        </div>
      )}
    </div>
  );
};
