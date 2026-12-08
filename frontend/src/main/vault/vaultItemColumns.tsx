import type { TFunction } from 'i18next';
import { Badge } from 'react-bootstrap';
import { Key, Person } from 'react-bootstrap-icons';
import {
  ROW_CLICK,
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../../testIds';
import { formatDate } from '../dateFormat';
import { hostsOf } from './hosts';
import type { Item } from './vaultClient';

const dash = (value: string | null | undefined) => value || '–';

type Handlers = {
  onCopyUsername: (item: Item) => void;
  onCopyPassword: (item: Item) => void;
};

/** The quick actions of an item in a list: its user name and its password to the clipboard. */
export const ItemActions = ({
  item,
  t,
  onCopyUsername,
  onCopyPassword,
}: Handlers & { item: Item; t: TFunction }) =>
  item.meta && (
    <span className="vault-row-actions">
      <button
        type="button"
        className="progeo-icon-button progeo-icon-button--small"
        title={t('vault_copy_username')}
        aria-label={t('vault_copy_username')}
        disabled={!item.meta.username}
        onClick={() => onCopyUsername(item)}
        {...repeatedTestId('vault-copy-username', item.id)}
      >
        <Person size={14} />
      </button>
      <button
        type="button"
        className="progeo-icon-button progeo-icon-button--small"
        title={t('vault_copy_password')}
        aria-label={t('vault_copy_password')}
        onClick={() => onCopyPassword(item)}
        {...repeatedTestId('vault-copy-password', item.id)}
      >
        <Key size={14} />
      </button>
    </span>
  );

/** The items of a vault: what the list knows without any secret. */
export const itemColumns = (
  t: TFunction,
  handlers: Handlers,
): SearchableColumn<Item>[] => [
  {
    id: 'name',
    name: t('vault_item_name'),
    selector: (row) => row.meta?.name ?? '',
    cell: (row) => (
      <span
        {...ROW_CLICK}
        className="fw-bold"
        {...repeatedTestId('vault-item', row.id)}
      >
        {row.meta ? (
          row.meta.name
        ) : (
          // Does not decrypt: moved, mixed up or changed on the server.
          <Badge bg="danger" {...ROW_CLICK}>
            {t('vault_item_unreadable')}
          </Badge>
        )}
      </span>
    ),
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'username',
    name: t('vault_item_username'),
    selector: (row) => row.meta?.username ?? '',
    format: (row) => dash(row.meta?.username),
    sortable: true,
    grow: 1.2,
  },
  {
    id: 'address',
    name: t('vault_item_address'),
    selector: (row) => hostsOf(row.meta?.urls)[0] ?? '',
    format: (row) => dash(hostsOf(row.meta?.urls).join(', ')),
    sortable: true,
    grow: 1.2,
  },
  {
    id: 'folder',
    name: t('vault_item_folder'),
    selector: (row) => row.meta?.folder ?? '',
    format: (row) => dash(row.meta?.folder),
    sortable: true,
  },
  {
    id: 'updated',
    name: t('vault_item_updated'),
    selector: (row) => row.updatedAt ?? 0,
    format: (row) =>
      formatDate(row.updatedAt ? row.updatedAt * 1000 : null, 'date'),
    sortable: true,
  },
  {
    id: 'actions',
    name: '',
    cell: (row) => <ItemActions item={row} t={t} {...handlers} />,
    width: '90px',
    right: true,
  },
];
