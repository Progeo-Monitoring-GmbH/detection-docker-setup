import { useCallback, useEffect, useRef, useState } from 'react';
import type { Item, VaultEntry } from './vaultClient';
import type { VaultSession } from './vaultSession';

/**
 * What the open vault shows: the user's vaults and the items of the one
 * picked (names and addresses - a secret is fetched for one item at a time).
 */
export const useVaultData = (session: VaultSession) => {
  const [vaults, setVaults] = useState<VaultEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [itemsError, setItemsError] = useState<unknown>(null);
  // The answer of an older request must not replace a newer one's.
  const request = useRef(0);

  const loadVaults = useCallback(
    async (select?: string) => {
      try {
        const list = await session.run((client) => client.vaults());
        setVaults(list);
        setError(null);
        setSelected((now) => {
          const wanted = select ?? now;
          return wanted && list.some((vault) => vault.id === wanted)
            ? wanted
            : (list[0]?.id ?? null);
        });
      } catch (failure) {
        setError(failure);
      }
    },
    [session],
  );

  useEffect(() => {
    void loadVaults();
  }, [loadVaults]);

  const vault = vaults?.find((entry) => entry.id === selected) ?? null;
  const vaultId = vault?.id ?? null;
  // Changes when the key does (a rotation).
  const keyVersion = vault?.keyVersion ?? 0;
  const usable = vault !== null && !vault.pending && !vault.problem;

  const loadItems = useCallback(async () => {
    const mine = (request.current += 1);
    if (!vaultId || !usable) {
      setItems(null);
      setItemsError(null);
      return;
    }
    try {
      const list = await session.run((client) => client.items(vaultId));
      if (mine === request.current) {
        setItems(list);
        setItemsError(null);
      }
    } catch (failure) {
      if (mine === request.current) {
        setItems(null);
        setItemsError(failure);
      }
    }
  }, [session, vaultId, usable]);

  useEffect(() => {
    setItems(null);
    void loadItems();
    // keyVersion: another key - the items are read anew.
  }, [loadItems, keyVersion]);

  return {
    vaults,
    vault,
    usable,
    select: setSelected,
    items,
    error,
    itemsError,
    loadVaults,
    loadItems,
  };
};
