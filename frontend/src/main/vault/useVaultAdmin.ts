import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import {
  adminApi,
  type AdminMember,
  type AdminVault,
  type AuditEntry,
  type AuditFilter,
  type AuditVerification,
} from './vaultApi';
import { vaultEnvironment } from './vaultHttp';
import { codeOf, messageOf, nameOf } from './vaultMessages';

type AdminApi = ReturnType<typeof adminApi>;

const PAGE = 100;

/** A step of the administration that cannot be undone - asked for first. */
export type AdminConfirm =
  | { kind: 'remove'; vault: AdminVault; member: AdminMember }
  | { kind: 'orphan'; vault: AdminVault }
  | { kind: 'reset'; userId: number; name: string; lost: boolean }
  | { kind: 'sessions'; userId: number; name: string };

/** What the confirm dialog of a step says, the request it runs and the note when done. */
export const askedFor = (confirm: AdminConfirm, t: TFunction, api: AdminApi) => {
  switch (confirm.kind) {
    case 'remove':
      return {
        title: t('vault_member_remove_title'),
        message: t('vault_admin_remove_text', { name: nameOf(confirm.member) }),
        label: t('vault_member_remove'),
        work: () => api.removeMember(confirm.vault.id, confirm.member.user_id),
        done: t('vault_admin_removed'),
      };
    case 'orphan':
      return {
        title: t('vault_admin_orphan_title'),
        message: t('vault_admin_orphan_text', { count: confirm.vault.items }),
        label: t('vault_delete'),
        work: () => api.deleteOrphan(confirm.vault.id),
        done: t('vault_admin_deleted'),
      };
    case 'reset':
      return {
        title: t('vault_admin_reset_title', { name: confirm.name }),
        message: t(confirm.lost ? 'vault_admin_reset_lost_text' : 'vault_admin_reset_text'),
        label: t('vault_admin_reset'),
        work: () => api.resetUser(confirm.userId, confirm.lost),
        done: t('vault_admin_reset_done'),
      };
    case 'sessions':
      return {
        title: t('vault_admin_sessions_title', { name: confirm.name }),
        message: t('vault_admin_sessions_text'),
        label: t('vault_admin_sessions'),
        work: () => api.revokeSessions(confirm.userId),
        done: t('vault_admin_sessions_done'),
      };
  }
};

/** The audit log of all vaults page by page, its filter and the check of its chain. */
const useAdminAudit = (api: AdminApi) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [filter, setFilter] = useState<AuditFilter>({});
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [verification, setVerification] = useState<AuditVerification | null>(null);
  const [verifying, setVerifying] = useState(false);

  const load = useCallback(
    async (asked: AuditFilter, before?: number) => {
      try {
        const page = await api.audit({ ...asked, before, limit: PAGE });
        setEntries((now) => (before && now ? [...now, ...page.entries] : page.entries));
        setNextBefore(page.next_before);
        setError(null);
      } catch (failure) {
        setError(failure);
      }
    },
    [api],
  );

  const search = (event: FormEvent) => {
    event.preventDefault();
    setEntries(null);
    void load(filter);
  };

  const verify = async () => {
    setVerifying(true);
    try {
      setVerification(await api.verifyAudit());
    } catch (failure) {
      enqueueSnackbar(messageOf(t, failure), { variant: 'error' });
    } finally {
      setVerifying(false);
    }
  };

  return { filter, setFilter, entries, nextBefore, error, verification, verifying, load, search, verify };
};

export type AdminAudit = ReturnType<typeof useAdminAudit>;

/** The shared vaults and the audit log of the administration (VaultAdminView), and its steps. */
export const useVaultAdmin = () => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const api = useMemo(() => adminApi(vaultEnvironment.transport), []);
  const [vaults, setVaults] = useState<AdminVault[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<AdminConfirm | null>(null);
  const audit = useAdminAudit(api);
  const loadAudit = audit.load;

  const loadVaults = useCallback(async () => {
    try {
      setVaults((await api.vaults()).vaults);
      setError(null);
    } catch (failure) {
      setError(failure);
    }
  }, [api]);

  useEffect(() => {
    void loadVaults();
    void loadAudit({});
  }, [loadVaults, loadAudit]);

  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      enqueueSnackbar(done, { variant: 'success' });
      setConfirm(null);
      await Promise.all([loadVaults(), loadAudit(audit.filter)]);
    } catch (failure) {
      if (confirm?.kind === 'reset' && codeOf(failure) === 'sole_keyholder') {
        // Shared vaults only this user can open would be lost: asked again, by name.
        setConfirm({ ...confirm, lost: true });
      } else {
        setConfirm(null);
        enqueueSnackbar(messageOf(t, failure), { variant: 'error' });
      }
    } finally {
      setBusy(false);
    }
  };

  return { api, vaults, error, busy, confirm, setConfirm, act, audit };
};
