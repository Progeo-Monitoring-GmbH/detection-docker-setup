import { useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import type { AuthContextType } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { revokeBody, ruleBody } from './locationRechteModel';
import type {
  AccessAnswer,
  MemberAccess,
  ContactEdit,
  Member,
} from './locationRechteModel';

type SetAccess = Dispatch<SetStateAction<AccessAnswer | null>>;

type ActionDeps = {
  auth: AuthContextType | undefined;
  locationId: number;
};

/** Patches one loaded member in place (after a saved rule or contact). */
const patchMember = (
  setAccess: SetAccess,
  userId: number,
  patch: Partial<Member>,
) =>
  setAccess(
    (prev) =>
      prev && {
        ...prev,
        members: prev.members.map((m) =>
          m.user_id === userId ? { ...m, ...patch } : m,
        ),
      },
  );

/** The notification rule's channels and types. */
const useRuleActions = ({
  auth,
  locationId,
  setAccess,
}: ActionDeps & { setAccess: SetAccess }) => {
  const { enqueueSnackbar } = useSnackbar();

  // Updates the member's rule, or creates one (account members without a
  // rule are silent by default).
  const saveRule = (member: Member, transport: number, type: number) => {
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/access/`,
      ruleBody(member, transport, type),
      (response) => {
        const saved = response?.data?.access as MemberAccess | undefined;
        if (saved) {
          patchMember(setAccess, member.user_id, { rule: saved });
        }
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not update', error);
      },
    );
  };

  const setTransport = (member: Member, value: number) =>
    saveRule(member, value, member.rule?.type ?? (value ? 1 : 0));

  const toggleType = (member: Member, bit: number) => {
    const current = member.rule?.type ?? 0;
    saveRule(
      member,
      member.rule?.transport ?? 0,
      current & bit ? current & ~bit : current | bit,
    );
  };

  return { setTransport, toggleType };
};

/** The revoke confirmation: whom, and POST access/delete/. */
const useRevokeAction = ({
  auth,
  locationId,
  load,
}: ActionDeps & { load: () => void }) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [revokeTarget, setRevokeTarget] = useState<Member | null>(null);
  const [revoking, setRevoking] = useState(false);

  const revoke = () => {
    if (!revokeTarget) {
      return;
    }
    const body = revokeBody(revokeTarget);
    if (!body) {
      return;
    }
    setRevoking(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/access/delete/`,
      body,
      () => {
        showSuccessBar(enqueueSnackbar, t('rechte_removed'));
        setRevoking(false);
        setRevokeTarget(null);
        load();
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not remove access', error);
        setRevoking(false);
      },
    );
  };

  return { revokeTarget, setRevokeTarget, revoking, revoke };
};

/** A missing email/mobile being filled in, and POST access/user/. */
const useContactAction = ({
  auth,
  locationId,
  setAccess,
}: ActionDeps & { setAccess: SetAccess }) => {
  const { enqueueSnackbar } = useSnackbar();
  const [contactEdit, setContactEdit] = useState<ContactEdit | null>(null);

  const saveContact = () => {
    if (!contactEdit) {
      return;
    }
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/access/user/`,
      {
        user_id: contactEdit.userId,
        [contactEdit.field]: contactEdit.value.trim(),
      },
      (response) => {
        const updated = response?.data?.user as
          | { id: number; email?: string | null; mobile?: string | null }
          | undefined;
        if (updated) {
          patchMember(setAccess, updated.id, {
            email: updated.email,
            mobile: updated.mobile,
          });
        }
        setContactEdit(null);
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          'Could not update contact data',
          error,
        );
      },
    );
  };

  return { contactEdit, setContactEdit, saveContact };
};

/**
 * The Rechte tab's changes: notification rules, missing contact data and
 * revoking access. Rules and contact data patch the loaded members in place;
 * a revoke reloads.
 */
export const useRechteActions = (
  deps: ActionDeps & { setAccess: SetAccess; load: () => void },
) => ({
  ...useRuleActions(deps),
  ...useRevokeAction(deps),
  ...useContactAction(deps),
});

export type RechteActions = ReturnType<typeof useRechteActions>;
