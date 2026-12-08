import type { TFunction } from 'i18next';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import SearchableDataTable, {
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../../testIds';
import { formatDate } from '../dateFormat';
import type {
  ActivityEntry,
  Origin,
  SessionAnswer,
  UnlockActivity,
} from './vaultApi';
import { ErrorNote } from './VaultParts';
import type { VaultSession } from './vaultSession';

/**
 * What tells the user that someone else uses their vault
 * (progeo/vault/activity.py): where it is unlocked right now, and what
 * happened with their account - every unlock with the browser it came from,
 * every wrong master password, every password fetched, every alarm.
 */

const ALARMS = new Set(['alert_bulk_read', 'alert_decoy_read']);
const WARNINGS = new Set(['unlock_failed', 'unlock_locked', 'keys_reset']);

const time = (seconds: number) => formatDate(seconds * 1000, 'dateTime');

/** "Firefox 133 · Windows · Browser-Erweiterung" - what the user knows a browser by. */
const originText = (t: TFunction, origin: Pick<Origin, 'browser' | 'client'>) =>
  [
    origin.browser || t('vault_activity_unknown_browser'),
    origin.client === 'extension' && t('vault_activity_extension'),
  ]
    .filter(Boolean)
    .join(' · ');

const sessionColumns = (t: TFunction): SearchableColumn<SessionAnswer>[] => [
  {
    id: 'browser',
    name: t('vault_activity_browser'),
    selector: (row) => originText(t, row),
    cell: (row) => (
      <span {...repeatedTestId('vault-session', row.id)}>
        <span className="fw-bold">{originText(t, row)}</span>{' '}
        {row.current && (
          <Badge bg="secondary">{t('vault_activity_this_session')}</Badge>
        )}
      </span>
    ),
    sortable: true,
    grow: 1.6,
  },
  {
    id: 'ip',
    name: t('vault_audit_ip'),
    selector: (row) => row.ip,
    format: (row) => row.ip || '–',
    sortable: true,
  },
  {
    id: 'created',
    name: t('vault_activity_unlocked_at'),
    selector: (row) => row.created_at,
    format: (row) => time(row.created_at),
    sortable: true,
  },
  {
    id: 'used',
    name: t('vault_activity_last_used'),
    selector: (row) => row.last_used_at,
    format: (row) => time(row.last_used_at),
    sortable: true,
  },
];

const actionText = (t: TFunction, action: string) =>
  t(`vault_audit_action_${action}`, { defaultValue: action });

/** What an entry is about beyond its action: counts of an alarm, the item, who did it. */
const aboutText = (t: TFunction, entry: ActivityEntry, ownId: number) =>
  [
    entry.user_id !== ownId &&
      t('vault_activity_by', { name: entry.username || `#${entry.user_id}` }),
    entry.item_id && t('vault_audit_item', { id: entry.item_id.slice(0, 8) }),
    typeof entry.detail?.items === 'number' &&
      t('vault_activity_items', { count: entry.detail.items }),
  ]
    .filter(Boolean)
    .join(' · ');

const entryColumns = (
  t: TFunction,
  ownId: number,
): SearchableColumn<ActivityEntry>[] => [
  {
    id: 'time',
    name: t('vault_audit_time'),
    selector: (row) => row.time,
    format: (row) => time(row.time),
    sortable: true,
    width: '150px',
  },
  {
    id: 'action',
    name: t('vault_audit_action'),
    selector: (row) => actionText(t, row.action),
    cell: (row) => (
      <span
        data-action={row.action}
        {...repeatedTestId('vault-activity-entry', row.id)}
      >
        {ALARMS.has(row.action) || WARNINGS.has(row.action) ? (
          <Badge
            bg={ALARMS.has(row.action) ? 'danger' : 'warning'}
            text={ALARMS.has(row.action) ? undefined : 'dark'}
          >
            {actionText(t, row.action)}
          </Badge>
        ) : (
          <span className="fw-bold">{actionText(t, row.action)}</span>
        )}
      </span>
    ),
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'where',
    name: t('vault_activity_browser'),
    // Only what came from a browser that named itself: an unlock, a wrong try.
    selector: (row) => (row.detail?.device ? originText(t, row) : ''),
    cell: (row) =>
      row.detail?.device ? (
        <span>
          {originText(t, row)}{' '}
          <Badge
            bg={row.this_device ? 'secondary' : 'warning'}
            text={row.this_device ? undefined : 'dark'}
          >
            {t(
              row.this_device
                ? 'vault_activity_this_device'
                : 'vault_activity_other_device',
            )}
          </Badge>
        </span>
      ) : (
        '–'
      ),
    sortable: true,
    grow: 1.6,
  },
  {
    id: 'ip',
    name: t('vault_audit_ip'),
    selector: (row) => row.ip,
    format: (row) => row.ip || '–',
    sortable: true,
  },
  {
    id: 'about',
    name: t('vault_audit_about'),
    selector: (row) => aboutText(t, row, ownId),
    format: (row) => aboutText(t, row, ownId) || '–',
    grow: 1.2,
  },
];

/**
 * Right after an unlock: the unlock before this one, and - loud - the wrong
 * master passwords since. Whoever can try a master password is logged in
 * with the user's login already.
 */
export const UnlockNotice = ({
  activity,
  onOpen,
}: {
  activity: UnlockActivity | null;
  onOpen: () => void;
}) => {
  const { t } = useTranslation();
  if (!activity) {
    return null;
  }
  const last = activity.last_unlock;
  const details = (
    <Button
      size="sm"
      variant="link"
      className="vault-notice-open"
      onClick={onOpen}
      data-testid="vault-notice-open"
    >
      {t('vault_activity_open')}
    </Button>
  );
  return (
    <>
      {activity.failed_unlocks > 0 && (
        <Alert
          variant="warning"
          className="vault-note"
          data-testid="vault-notice-failed"
        >
          {t('vault_notice_failed', { count: activity.failed_unlocks })}{' '}
          {details}
        </Alert>
      )}
      {activity.new_device && (
        <Alert
          variant="info"
          className="vault-note"
          data-testid="vault-notice-new-device"
        >
          {t('vault_notice_new_device')}
        </Alert>
      )}
      {last && (
        <div className="vault-notice" data-testid="vault-notice-last">
          {t('vault_notice_last_unlock')} <strong>{time(last.time)}</strong> ·{' '}
          <strong>{originText(t, last)}</strong>
          {last.ip && (
            <>
              {' '}
              · IP <strong>{last.ip}</strong>
            </>
          )}{' '}
          <Badge
            bg={last.this_device ? 'secondary' : 'warning'}
            text={last.this_device ? undefined : 'dark'}
          >
            {t(
              last.this_device
                ? 'vault_activity_this_device'
                : 'vault_activity_other_device',
            )}
          </Badge>
          {activity.failed_unlocks === 0 && details}
        </div>
      )}
    </>
  );
};

const VaultActivityModal = ({
  session,
  onHide,
}: {
  session: VaultSession;
  onHide: () => void;
}) => {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<SessionAnswer[] | null>(null);
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [older, setOlder] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const ownId = session.userId;

  const load = useCallback(
    async (before?: number) => {
      setBusy(true);
      setError(null);
      try {
        const page = await session.run((client) => client.activity(before));
        setSessions(page.sessions);
        setEntries((shown) =>
          before === undefined ? page.entries : [...shown, ...page.entries],
        );
        setOlder(page.next_before);
      } catch (failure) {
        setError(failure);
      } finally {
        setBusy(false);
      }
    },
    [session],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const sessionCols = useMemo(() => sessionColumns(t), [t]);
  const entryCols = useMemo(() => entryColumns(t, ownId), [t, ownId]);

  return (
    <Modal
      show
      onHide={onHide}
      dialogClassName="vault-modal vault-modal--wide"
      data-testid="vault-activity"
    >
      <Modal.Header closeButton>
        <Modal.Title>{t('vault_activity')}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="vault-form">
        <p className="vault-text">{t('vault_activity_text')}</p>
        <ErrorNote error={error} testId="vault-activity-error" />
        {sessions === null ? (
          !error && <Spinner size="sm" />
        ) : (
          <>
            <div className="vault-section">
              <div className="vault-section-title">
                {t('vault_activity_sessions')}
              </div>
              <SearchableDataTable
                columns={sessionCols}
                data={sessions}
                testId="vault-sessions"
                hideSearch
                defaultSortFieldId="used"
                defaultSortAsc={false}
                mobileColumns={['browser']}
              />
              <div className="vault-actions">
                <Button
                  size="sm"
                  variant="outline-secondary"
                  onClick={() => void session.lock(true)}
                  data-testid="vault-activity-lock-everywhere"
                >
                  {t('vault_lock_everywhere')}
                </Button>
                <span className="vault-hint">
                  {t('vault_lock_everywhere_hint')}
                </span>
              </div>
            </div>
            <div className="vault-section">
              <div className="vault-section-title">
                {t('vault_activity_entries')}
              </div>
              <SearchableDataTable
                columns={entryCols}
                data={entries}
                testId="vault-activity-entries"
                labels={{
                  placeholder: t('vault_search'),
                  count: (shown: number, total: number) =>
                    t('vault_search_count', { shown, total }),
                  noMatches: t('vault_search_none'),
                }}
                defaultSortFieldId="time"
                defaultSortAsc={false}
                pagination
                paginationPerPage={25}
                mobileColumns={['time', 'action']}
                noDataComponent={
                  <div className="progeo-table-empty">
                    {t('vault_audit_empty')}
                  </div>
                }
              />
              {older !== null && (
                <div>
                  <Button
                    size="sm"
                    variant="outline-secondary"
                    disabled={busy}
                    onClick={() => void load(older)}
                    data-testid="vault-activity-older"
                  >
                    {t('vault_audit_older')}
                  </Button>
                </div>
              )}
            </div>
          </>
        )}
      </Modal.Body>
    </Modal>
  );
};

export default VaultActivityModal;
