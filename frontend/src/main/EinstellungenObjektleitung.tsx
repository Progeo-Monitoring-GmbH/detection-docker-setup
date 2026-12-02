import { useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import { repeatedTestId } from '../testIds';
import { useRequest } from '../hooks/useRequest';

type AccessRule = {
  id: number;
  user?: number | null;
  user_name?: string | null;
  user_email?: string | null;
  is_staff?: boolean;
  objektleitung?: boolean;
  transport?: number | null;
  type?: number | null;
};

type StaffUser = {
  id: number;
  username: string;
  email?: string | null;
};

/** The assigned Objektleitung and the staff who could be assigned. */
const useStaffAccess = (locationId: number) => {
  const auth = useAuth();
  const {
    data: staffAccess,
    loading: staffLoading,
    setData: setStaffAccess,
  } = useRequest<{ rules: AccessRule[]; candidates: StaffUser[] }>(
    `/v1/location/${locationId}/access/`,
    {
      auth,
      transform: (body) => ({
        // Only assigned Objektleitung - a staff member's own notification
        // rule (set on the Rechte tab) is no assignment.
        rules: ((body?.access || []) as AccessRule[]).filter(
          (rule) => rule.objektleitung,
        ),
        candidates: (body?.staff_users || []) as StaffUser[],
      }),
    },
  );
  const staffRules = staffAccess?.rules ?? [];
  const staffCandidates = staffAccess?.candidates ?? [];
  const setStaffRules = (update: (rules: AccessRule[]) => AccessRule[]) =>
    setStaffAccess((prev) => ({
      rules: update(prev?.rules ?? []),
      candidates: prev?.candidates ?? [],
    }));
  const availableStaff = staffCandidates.filter(
    (staff) => !staffRules.some((rule) => rule.user === staff.id),
  );
  return { staffLoading, staffRules, setStaffRules, availableStaff };
};

type SetStaffRules = ReturnType<typeof useStaffAccess>['setStaffRules'];

/** Assigning one of the staff from the list. */
const useAssignFromList = (
  locationId: number,
  setStaffRules: SetStaffRules,
) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [addStaffId, setAddStaffId] = useState('');

  const addStaff = () => {
    if (!addStaffId) {
      return;
    }
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/access/`,
      {
        user_id: Number(addStaffId),
        transport: 1,
        type: 1,
        objektleitung: true,
      },
      (response) => {
        const saved = response?.data?.access as AccessRule | undefined;
        if (saved) {
          setStaffRules((prev) => [...prev, saved]);
        }
        setAddStaffId('');
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not assign staff', error);
      },
    );
  };

  return { addStaffId, setAddStaffId, addStaff };
};

// Objektleitung by email: the backend reuses the account with that email
// or creates one (no password), so alarm emails reach that address via
// the usual ProgeoAccess rule.
const useAssignByEmail = (locationId: number, setStaffRules: SetStaffRules) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [addEmail, setAddEmail] = useState('');
  const [addingEmail, setAddingEmail] = useState(false);

  const addByEmail = () => {
    const email = addEmail.trim();
    if (!email) {
      return;
    }
    setAddingEmail(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/access/`,
      { email, transport: 1, type: 1 },
      (response) => {
        const saved = response?.data?.access as AccessRule | undefined;
        if (saved) {
          setStaffRules((prev) => [
            ...prev.filter((rule) => rule.id !== saved.id),
            saved,
          ]);
        }
        setAddEmail('');
        setAddingEmail(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not assign email', error);
        setAddingEmail(false);
      },
    );
  };

  return { addEmail, setAddEmail, addingEmail, addByEmail };
};

/** The Objektleitung whose access waits for the confirmation to be revoked. */
const useRemoveStaff = (locationId: number, setStaffRules: SetStaffRules) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [removeTarget, setRemoveTarget] = useState<AccessRule | null>(null);
  const [removing, setRemoving] = useState(false);

  const removeStaff = () => {
    if (!removeTarget) {
      return;
    }
    const rule = removeTarget;
    setRemoving(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/access/delete/`,
      { id: rule.id },
      () => {
        setStaffRules((prev) => prev.filter((r) => r.id !== rule.id));
        setRemoving(false);
        setRemoveTarget(null);
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not remove staff', error);
        setRemoving(false);
      },
    );
  };

  return { removeTarget, setRemoveTarget, removing, removeStaff };
};

const StaffRow = ({
  rule,
  canRemove,
  onRemove,
}: {
  rule: AccessRule;
  canRemove: boolean;
  onRemove: (rule: AccessRule) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div
      className="einstell-staff-row"
      {...repeatedTestId('einstell-staff', rule.id)}
    >
      <div className="einstell-row-text einstell-row-text--narrow">
        <div className="einstell-row-title">{rule.user_name}</div>
        <div className="einstell-row-hint">{rule.user_email}</div>
      </div>
      {canRemove && (
        <PillButton
          testId="einstell-staff-remove"
          testKey={String(rule.id)}
          variant="ghost"
          label={t('rechte_revoke')}
          onClick={() => onRemove(rule)}
        />
      )}
    </div>
  );
};

const StaffSelectRow = ({
  assign,
  availableStaff,
}: {
  assign: ReturnType<typeof useAssignFromList>;
  availableStaff: StaffUser[];
}) => {
  const { t } = useTranslation();
  return (
    <div className="einstell-add-row">
      <select
        value={assign.addStaffId}
        onChange={(event) => assign.setAddStaffId(event.target.value)}
        className="einstell-add-input"
        data-testid="einstell-staff-select"
      >
        <option value="">{t('einstell_select_staff')}</option>
        {availableStaff.map((staff) => (
          <option key={staff.id} value={staff.id}>
            {staff.username}
          </option>
        ))}
      </select>
      <PillButton
        testId="einstell-staff-assign"
        label={t('einstell_assign')}
        onClick={assign.addStaff}
      />
    </div>
  );
};

const EmailAssignForm = ({
  assign,
}: {
  assign: ReturnType<typeof useAssignByEmail>;
}) => {
  const { t } = useTranslation();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        assign.addByEmail();
      }}
      className="einstell-add-row"
      data-testid="einstell-email-form"
    >
      <input
        type="email"
        required
        value={assign.addEmail}
        placeholder={t('einstell_objektleitung_email')}
        aria-label={t('einstell_objektleitung_email')}
        onChange={(event) => assign.setAddEmail(event.target.value)}
        className="einstell-add-input"
        data-testid="einstell-email-input"
      />
      <PillButton
        testId="einstell-email-assign"
        label={t('einstell_assign')}
        onClick={assign.addByEmail}
        disabled={assign.addingEmail}
      />
      <span className="einstell-add-hint">
        {t('einstell_objektleitung_email_hint')}
      </span>
    </form>
  );
};

type StaffAccess = ReturnType<typeof useStaffAccess>;

/** The assigned Objektleitung, then (with the permission) the ways to add one. */
const StaffList = ({
  staff,
  fromList,
  byEmail,
  canAssignStaff,
  canRemoveStaff,
  canAssignByEmail,
  onRemove,
}: {
  staff: StaffAccess;
  fromList: ReturnType<typeof useAssignFromList>;
  byEmail: ReturnType<typeof useAssignByEmail>;
  canAssignStaff: boolean;
  canRemoveStaff: boolean;
  canAssignByEmail: boolean;
  onRemove: (rule: AccessRule) => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      {staff.staffRules.map((rule) => (
        <StaffRow
          key={rule.id}
          rule={rule}
          canRemove={canRemoveStaff}
          onRemove={onRemove}
        />
      ))}
      {staff.staffRules.length === 0 && (
        <span
          className="einstell-empty"
          data-testid="einstell-objektleitung-empty"
        >
          {t('einstell_objektleitung_empty')}
        </span>
      )}
      {canAssignStaff && (
        <StaffSelectRow
          assign={fromList}
          availableStaff={staff.availableStaff}
        />
      )}
      {canAssignStaff && canAssignByEmail && (
        <EmailAssignForm assign={byEmail} />
      )}
    </>
  );
};

const RemoveStaffDialog = ({
  remove,
}: {
  remove: ReturnType<typeof useRemoveStaff>;
}) => {
  const { t } = useTranslation();
  const { removeTarget } = remove;
  return (
    <ConfirmDialog
      testId="einstell-staff-remove-dialog"
      show={removeTarget !== null}
      title={t('rechte_revoke_title')}
      message={t('rechte_revoke_message', {
        name: removeTarget
          ? removeTarget.user_name || removeTarget.user_email || ''
          : '',
      })}
      confirmLabel={t('rechte_revoke')}
      cancelLabel={t('rechte_cancel')}
      confirming={remove.removing}
      onCancel={() => remove.setRemoveTarget(null)}
      onConfirm={remove.removeStaff}
    />
  );
};

/**
 * Objektleitung: responsible ProGeo staff, reusing ProgeoAccess/the same
 * access endpoints as Rechte, filtered to staff users - no separate
 * relation needed.
 */
export const EinstellungenObjektleitung = ({
  locationId,
  canAssignStaff,
  canRemoveStaff,
  canAssignByEmail,
}: {
  locationId: number;
  canAssignStaff: boolean;
  canRemoveStaff: boolean;
  canAssignByEmail: boolean;
}) => {
  const { t } = useTranslation();
  const staff = useStaffAccess(locationId);
  const fromList = useAssignFromList(locationId, staff.setStaffRules);
  const byEmail = useAssignByEmail(locationId, staff.setStaffRules);
  const remove = useRemoveStaff(locationId, staff.setStaffRules);
  return (
    <>
      <PanelCard
        title={t('einstell_section_objektleitung')}
        testId="einstell-objektleitung"
      >
        <div className="einstell-stack">
          {staff.staffLoading ? (
            <div
              className="d-flex justify-content-center py-3 text-muted"
              data-testid="einstell-staff-loading"
            >
              <Spinner animation="border" size="sm" />
            </div>
          ) : (
            <StaffList
              staff={staff}
              fromList={fromList}
              byEmail={byEmail}
              canAssignStaff={canAssignStaff}
              canRemoveStaff={canRemoveStaff}
              canAssignByEmail={canAssignByEmail}
              onRemove={remove.setRemoveTarget}
            />
          )}
        </div>
      </PanelCard>
      <RemoveStaffDialog remove={remove} />
    </>
  );
};
