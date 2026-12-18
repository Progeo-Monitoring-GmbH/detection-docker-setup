import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import type { Item, VaultEntry } from './vaultClient';
import { useCopy } from './useCopy';
import { messageOf } from './vaultMessages';
import type { VaultSession } from './vaultSession';

/** A vault's shown name: "Persönlich" for the personal one, a note if it doesn't decrypt. */
export const useVaultName = () => {
  const { t } = useTranslation();
  return useCallback(
    (vault: VaultEntry) =>
      vault.kind === 'personal'
        ? t('vault_personal')
        : (vault.name ?? t('vault_name_unreadable')),
    [t],
  );
};

/** Fetch one item's secret and copy its password - the one request the audit log notes. */
export const useCopyActions = (session: VaultSession) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const copy = useCopy();
  const onCopyUsername = useCallback(
    (item: Item) => void copy(item.meta?.username ?? '', false),
    [copy],
  );
  const onCopyPassword = useCallback(
    async (item: Item) => {
      try {
        const full = await session.run((client) => client.item(item.id));
        if (full.problem) {
          throw full.problem;
        }
        if (!full.secret?.password) {
          enqueueSnackbar(t('vault_no_password'), { variant: 'info' });
          return;
        }
        await copy(full.secret.password);
      } catch (failure) {
        enqueueSnackbar(messageOf(t, failure), { variant: 'error' });
      }
    },
    [session, copy, enqueueSnackbar, t],
  );
  return { onCopyUsername, onCopyPassword };
};
