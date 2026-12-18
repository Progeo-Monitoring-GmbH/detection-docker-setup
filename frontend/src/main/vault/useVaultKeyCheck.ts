import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { type KeyCheckState, keyCheckOf } from './VaultKeyCheck';
import type { KeysChanged, VaultEntry } from './vaultClient';
import { messageOf } from './vaultMessages';
import type { VaultSession } from './vaultSession';

/** The key check of a vault whose key came from other keys than the ones known for its granter. */
export const useVaultKeyCheck = (session: VaultSession, onAccepted: () => void) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [check, setCheck] = useState<KeyCheckState | null>(null);

  const checkKeys = async (entry: VaultEntry, problem: KeysChanged) => {
    let name = `#${problem.userId}`;
    try {
      const detail = await session.run((client) => client.vault(entry.id));
      const granter = detail.memberList.find(
        (member) => member.user_id === problem.userId,
      );
      name = granter?.name || granter?.username || name;
    } catch {
      // The number says who, too.
    }
    setCheck(keyCheckOf(problem, name));
  };

  const acceptKeys = () => {
    if (!check) {
      return;
    }
    try {
      session.client.acceptKeys(check.userId, check.shown);
    } catch (failure) {
      enqueueSnackbar(messageOf(t, failure), { variant: 'error' });
    }
    setCheck(null);
    onAccepted();
  };

  return { check, checkKeys, acceptKeys, cancel: () => setCheck(null) };
};
