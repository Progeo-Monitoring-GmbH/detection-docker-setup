import { Table } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import type { AuditEntry } from './vaultApi';

/**
 * Entries of the audit log: who did what and when - ids, roles and counts
 * only, the log holds no name of a vault or item and no content.
 */

const short = (id: string | null) => (id ? id.slice(0, 8) : '');

const detailText = (detail: Record<string, unknown>) =>
  Object.entries(detail ?? {})
    .map(([name, value]) => `${name}: ${String(value)}`)
    .join(', ');

const VaultAuditTable = ({
  entries,
  withVault = false,
}: {
  entries: AuditEntry[];
  /** Entries of more than one vault: which one, and from where. */
  withVault?: boolean;
}) => {
  const { t } = useTranslation();
  if (!entries.length) {
    return <div className="progeo-table-empty">{t('vault_audit_empty')}</div>;
  }
  return (
    <Table
      size="sm"
      responsive
      className="vault-audit"
      data-testid="vault-audit"
    >
      <thead>
        <tr>
          <th>{t('vault_audit_time')}</th>
          <th>{t('vault_audit_user')}</th>
          <th>{t('vault_audit_action')}</th>
          {withVault && <th>{t('vault_audit_vault')}</th>}
          <th>{t('vault_audit_about')}</th>
          {withVault && <th>{t('vault_audit_ip')}</th>}
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.id} {...repeatedTestId('vault-audit-entry', entry.id)}>
            <td className="text-nowrap">
              {formatDate(entry.time * 1000, 'dateTime')}
            </td>
            <td>{entry.username || entry.user_id || '–'}</td>
            <td data-action={entry.action}>
              {t(`vault_audit_action_${entry.action}`, {
                defaultValue: entry.action,
              })}
            </td>
            {withVault && (
              <td>
                <code title={entry.vault_id ?? undefined}>
                  {short(entry.vault_id) || '–'}
                </code>
              </td>
            )}
            <td className="vault-audit-about">
              {[
                entry.target_user_id !== null &&
                  t('vault_audit_target', { id: entry.target_user_id }),
                entry.item_id &&
                  t('vault_audit_item', { id: short(entry.item_id) }),
                detailText(entry.detail),
              ]
                .filter(Boolean)
                .join(' · ')}
            </td>
            {withVault && <td>{entry.ip || '–'}</td>}
          </tr>
        ))}
      </tbody>
    </Table>
  );
};

export default VaultAuditTable;
