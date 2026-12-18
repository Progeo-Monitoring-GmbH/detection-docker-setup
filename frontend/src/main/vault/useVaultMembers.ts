import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import type { AuditEntry, DirectoryUser, Role } from './vaultApi';
import {
  KeysChanged,
  type Member,
  type VaultClient,
  type VaultDetail,
} from './vaultClient';
import { type KeyCheckState, keyCheckOf } from './VaultKeyCheck';
import { nameOf } from './vaultMessages';
import type { VaultSession } from './vaultSession';

export type MembersConfirm =
  { kind: 'remove'; member: Member } | { kind: 'rotate' } | { kind: 'delete' };

/** A vault's members, directory and log - and the changes to them (VaultMembersModal). */
export const useVaultMembers = (
  session: VaultSession,
  vaultId: string,
  onHide: () => void,
  onChanged: (deleted?: boolean) => void,
) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [detail, setDetail] = useState<VaultDetail | null>(null);
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [tab, setTab] = useState<'members' | 'audit'>('members');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [check, setCheck] = useState<KeyCheckState | null>(null);
  const [confirm, setConfirm] = useState<MembersConfirm | null>(null);
  const [name, setName] = useState('');
  // The person and role about to be added.
  const [adding, setAdding] = useState('');
  const [addingRole, setAddingRole] = useState<Role>('reader');

  const load = useCallback(async () => {
    try {
      const loaded = await session.run((client) => client.vault(vaultId));
      setDetail(loaded);
      setName(loaded.name ?? '');
      if (loaded.role === 'manager' && loaded.kind === 'shared') {
        setDirectory(await session.run((client) => client.directory()));
      }
    } catch (failure) {
      setError(failure);
    }
  }, [session, vaultId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (tab !== 'audit') {
      return;
    }
    session
      .run((client) => client.vaultAudit(vaultId, { limit: 200 }))
      .then((page) => setAudit(page.entries))
      .catch(setError);
  }, [session, vaultId, tab]);

  const personOf = (userId: number) => {
    const person =
      detail?.memberList.find((member) => member.user_id === userId) ??
      directory.find((user) => user.user_id === userId);
    return person ? nameOf(person) : `#${userId}`;
  };

  /** A change of the vault - then everything anew. Other keys than known: ask first. */
  const act = async (
    work: (client: VaultClient) => Promise<unknown>,
    done?: string,
  ) => {
    setBusy(true);
    setError(null);
    try {
      await session.run(work);
      if (done) {
        enqueueSnackbar(done, { variant: 'success' });
      }
      await load();
      onChanged();
    } catch (failure) {
      if (failure instanceof KeysChanged) {
        setCheck(keyCheckOf(failure, personOf(failure.userId)));
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const accept = () => {
    if (!check) {
      return;
    }
    try {
      session.client.acceptKeys(check.userId, check.shown);
      enqueueSnackbar(t('vault_keycheck_accepted', { name: check.name }), {
        variant: 'success',
      });
    } catch (failure) {
      setError(failure);
    }
    setCheck(null);
    void load().then(() => onChanged());
  };

  const remove = async () => {
    setBusy(true);
    try {
      await session.run((client) => client.deleteVault(vaultId));
      onChanged(true);
      onHide();
    } catch (failure) {
      setError(failure);
      setBusy(false);
      setConfirm(null);
    }
  };

  /** Compare a member's changed keys with the ones known for them. */
  const checkMember = (member: Member) =>
    setCheck({
      userId: member.user_id,
      name: nameOf(member),
      shown: member.keys!,
      known: session.client.knownFingerprint(member.user_id),
    });

  return {
    detail,
    directory,
    audit,
    tab,
    setTab,
    busy,
    error,
    check,
    setCheck,
    confirm,
    setConfirm,
    name,
    setName,
    adding,
    setAdding,
    addingRole,
    setAddingRole,
    act,
    accept,
    remove,
    checkMember,
  };
};

export type VaultMembers = ReturnType<typeof useVaultMembers>;
