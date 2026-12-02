import { useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import type { AuthContextType } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import PillButton from '../components/ui/kit/PillButton';
import LabeledInput from '../components/ui/kit/LabeledInput';
import { INVITE_MESSAGE_KEYS, isValidInviteEmail } from './locationRechteModel';
import type { InviteStatus, Scope } from './locationRechteModel';

/** The invite form's fields; close() clears them. */
const useInviteFields = () => {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [scope, setScope] = useState<Scope>('single');

  const close = () => {
    setEmail('');
    setFirstName('');
    setLastName('');
    setScope('single');
    setOpen(false);
  };

  return {
    open,
    toggle: () => setOpen((current) => !current),
    close,
    email,
    setEmail,
    firstName,
    setFirstName,
    lastName,
    setLastName,
    scope,
    setScope,
  };
};

/** The "add person" form: its fields, open state and POST access/invite. */
export const useInviteForm = ({
  auth,
  locationId,
  onAdded,
}: {
  auth: AuthContextType | undefined;
  locationId: number;
  onAdded: () => void;
}) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const fields = useInviteFields();
  const [adding, setAdding] = useState(false);
  const valid = isValidInviteEmail(fields.email);

  const submit = () => {
    if (!valid) {
      return;
    }
    const email = fields.email.trim();
    setAdding(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/access/invite/`,
      {
        email,
        scope: fields.scope,
        first_name: fields.firstName.trim(),
        last_name: fields.lastName.trim(),
      },
      (response) => {
        const status = response?.data?.status as InviteStatus | undefined;
        const messageKey =
          (status && INVITE_MESSAGE_KEYS[status]) || 'rechte_added';
        showSuccessBar(enqueueSnackbar, t(messageKey, { email }));
        setAdding(false);
        fields.close();
        onAdded();
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not add user', error);
        setAdding(false);
      },
    );
  };

  return { ...fields, adding, valid, submit };
};

export type InviteForm = ReturnType<typeof useInviteForm>;

const ScopeChoice = ({
  form,
  accountScopeLabel,
}: {
  form: InviteForm;
  accountScopeLabel: string;
}) => {
  const { t } = useTranslation();
  return (
    <div>
      <div className="location-rechte-label">{t('rechte_scope')}</div>
      <div className="location-rechte-track">
        {(['single', 'account'] as Scope[]).map((scope) => (
          <PillButton
            key={scope}
            testId="rechte-scope"
            testKey={scope}
            label={
              scope === 'account' ? accountScopeLabel : t('rechte_scope_single')
            }
            title={
              scope === 'account' ? t('rechte_scope_account_hint') : undefined
            }
            active={form.scope === scope}
            onClick={() => form.setScope(scope)}
          />
        ))}
      </div>
    </div>
  );
};

/** Confirm (spinner while adding) and cancel. */
const AddFormActions = ({ form }: { form: InviteForm }) => {
  const { t } = useTranslation();
  return (
    <div className="location-rechte-add-actions">
      <PillButton
        variant="accent"
        testId="rechte-add-confirm"
        onClick={form.submit}
        disabled={!form.valid || form.adding}
        icon={
          form.adding ? <Spinner animation="border" size="sm" /> : undefined
        }
        label={t('rechte_add_confirm')}
      />
      <button
        type="button"
        className="location-rechte-revoke location-rechte-cancel"
        data-testid="rechte-add-cancel"
        onClick={form.close}
      >
        {t('rechte_cancel')}
      </button>
    </div>
  );
};

/** Invite by email address (and name); the scope choice only for who may grant account access. */
export const RechteAddForm = ({
  form,
  canGrantAccount,
  accountScopeLabel,
}: {
  form: InviteForm;
  canGrantAccount: boolean;
  accountScopeLabel: string;
}) => {
  const { t } = useTranslation();
  return (
    <div className="location-rechte-add" data-testid="rechte-add">
      <div className="location-rechte-add-user">
        <LabeledInput
          testId="rechte-invite-email"
          label={t('rechte_invite_email')}
          type="email"
          autoComplete="off"
          value={form.email}
          onChange={form.setEmail}
        />
      </div>
      <div className="location-rechte-add-name">
        <LabeledInput
          testId="rechte-invite-first-name"
          label={t('rechte_invite_first_name')}
          value={form.firstName}
          onChange={form.setFirstName}
        />
      </div>
      <div className="location-rechte-add-name">
        <LabeledInput
          testId="rechte-invite-last-name"
          label={t('rechte_invite_last_name')}
          value={form.lastName}
          onChange={form.setLastName}
        />
      </div>
      <div className="location-rechte-add-hint">{t('rechte_invite_hint')}</div>
      {canGrantAccount && (
        <ScopeChoice form={form} accountScopeLabel={accountScopeLabel} />
      )}
      <AddFormActions form={form} />
    </div>
  );
};

/** The "+" icon of the add button. */
export const PlusIcon = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
);
