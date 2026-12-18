import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { Item, ItemMeta, ItemSecret, VaultEntry } from './vaultClient';
import type { VaultSession } from './vaultSession';

export type VaultItemProps = {
  session: VaultSession;
  vault: VaultEntry;
  /** null: a new item. */
  itemId: string | null;
  onHide: () => void;
  /** Saved or deleted: the list is no longer current. */
  onChanged: () => void;
};

type Fields = {
  name: string;
  username: string;
  urls: string;
  folder: string;
  password: string;
  totp: string;
  notes: string;
};

const EMPTY: Fields = {
  name: '',
  username: '',
  urls: '',
  folder: '',
  password: '',
  totp: '',
  notes: '',
};

const metaFields = (meta: Partial<ItemMeta>) => ({
  name: meta.name ?? '',
  username: meta.username ?? '',
  urls: (meta.urls ?? []).join('\n'),
  folder: meta.folder ?? '',
});

const secretFields = (secret: ItemSecret) => ({
  password: secret.password ?? '',
  totp: secret.totp ?? '',
  notes: secret.notes ?? '',
});

const fieldsOf = (item: Item): Fields => ({
  ...metaFields(item.meta ?? {}),
  ...secretFields(item.secret ?? {}),
});

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** The fields as stored: meta (listed) and secret (fetched per item). */
const toStore = (fields: Fields, urls: string[]) => ({
  meta: {
    name: fields.name,
    username: fields.username,
    urls,
    folder: fields.folder,
  },
  secret: {
    password: fields.password,
    totp: fields.totp,
    notes: fields.notes,
  },
});

/**
 * One item's dialog state: its login with the secret (fetched only now - the
 * server notes that in the audit log), edited, saved or deleted.
 */
export const useVaultItem = ({ session, vault, itemId, onHide, onChanged }: VaultItemProps) => {
  const [item, setItem] = useState<Item | null>(null);
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [loading, setLoading] = useState(itemId !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [generating, setGenerating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [decoy, setDecoy] = useState(false);
  const canEdit = vault.role !== 'reader';
  const set = (name: keyof Fields) => (value: string) =>
    setFields((now) => ({ ...now, [name]: value }));

  const load = useCallback(async () => {
    if (itemId === null) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const loaded = await session.run((client) => client.item(itemId));
      setItem(loaded);
      setFields(fieldsOf(loaded));
      setError(loaded.problem);
    } catch (failure) {
      setError(failure);
    } finally {
      setLoading(false);
    }
  }, [session, itemId]);

  useEffect(() => {
    void load();
  }, [load]);

  const unreadable = itemId !== null && (item === null || item.meta === null);
  const urls = linesOf(fields.urls);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!canEdit || busy || unreadable || !fields.name.trim()) {
      return;
    }
    const { meta, secret } = toStore(fields, urls);
    setBusy(true);
    setError(null);
    try {
      await session.run((client) =>
        item
          ? client.updateItem(item, meta, secret)
          : client
              .createItem(vault.id, meta, secret, decoy)
              .then(() => undefined),
      );
      onChanged();
      onHide();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!item) {
      return;
    }
    setBusy(true);
    try {
      await session.run((client) => client.deleteItem(item.id));
      onChanged();
      onHide();
    } catch (failure) {
      setDeleting(false);
      setError(failure);
      setBusy(false);
    }
  };

  return {
    item,
    fields,
    set,
    loading,
    busy,
    error,
    generating,
    setGenerating,
    deleting,
    setDeleting,
    decoy,
    setDecoy,
    canEdit,
    unreadable,
    urls,
    load,
    save,
    remove,
  };
};

export type VaultItemState = ReturnType<typeof useVaultItem>;
