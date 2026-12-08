import type { TFunction } from 'i18next';
import { Link } from 'react-router';
import { Spinner } from 'react-bootstrap';
import type { TableColumn } from 'react-data-table-component';
import { ArrowCounterclockwise, Trash3 } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PillButton from '../components/ui/kit/PillButton';
import SeverityBadge from '../components/ui/kit/SeverityBadge';
import AirtableSyncButton from '../components/device/AirtableSyncButton';
import { locationAddressLine } from '../components/location/locationSearch';
import { ReadinessBadge, type LocationFlags } from '../components/location/locationFlags';
import { LocationNameCell } from '../components/location/LocationListCells';
import { locationAccountColumn } from '../components/location/LocationAccount';
import { repeatedTestId } from '../testIds';
import { getProjectTypeLabel } from './projectType';
import { locationPagePath } from './portalNav';
import {
  accessUserLabel,
  STATUS_FILTERS,
  STATUS_RANK,
  verwaltungRowKey,
  type VerwaltungRow,
} from './locationVerwaltungModel';
import type { LocationPermissions } from './useVerwaltungData';

type FlagsOf = (id: number) => LocationFlags | null;

/** The object column: the name opens the location, the address below it. */
const ObjectCell = ({ row, flags, t }: { row: VerwaltungRow; flags: LocationFlags | null; t: TFunction }) => {
  const key = verwaltungRowKey(row);
  return (
    <LocationNameCell
      locationId={row.id}
      name={
        <Link
          to={locationPagePath({ id: row.id, project_id: row.nr })}
          title={t('verwaltung_open')}
          {...repeatedTestId('verwaltung-row-open', key)}
        >
          {row.name || '–'}
        </Link>
      }
      subline={locationAddressLine(row)}
      // The score has its own column here.
      flags={flags ? { ...flags, readiness_score: null } : null}
      testKey={`verwaltung-${key}`}
    />
  );
};

/** The status column: "OK" - or the severity's badge. */
const StatusCell = ({ row, t }: { row: VerwaltungRow; t: TFunction }) => (
  <span {...repeatedTestId('verwaltung-row-status', verwaltungRowKey(row))}>
    {row.status === 'ok' ? (
      <span className="location-verwaltung-ok">{t('status_kpi_ok')}</span>
    ) : (
      <SeverityBadge severity={row.status} label={t(`ui_severity_${row.status}`)} />
    )}
  </span>
);

/** The readiness score (the live flags first) - a dash without one. */
const scoreOf = (row: VerwaltungRow, flagsOf: FlagsOf) =>
  flagsOf(row.id)?.readiness_score ?? row.readiness_score;

const ScoreCell = ({ row, score, t }: { row: VerwaltungRow; score: number | null | undefined; t: TFunction }) =>
  score == null ? (
    <span className="location-list-muted" title={t('verwaltung_score_none')}>
      –
    </span>
  ) : (
    <ReadinessBadge
      score={score}
      locationId={row.id}
      testKey={`verwaltung-${verwaltungRowKey(row)}`}
    />
  );

/** Mark as purgeable - or take the mark back. */
const PurgeCell = ({
  row,
  purgeable,
  busy,
  onToggle,
  t,
}: {
  row: VerwaltungRow;
  purgeable: boolean;
  busy: boolean;
  onToggle: (row: VerwaltungRow) => void;
  t: TFunction;
}) => (
  <button
    type="button"
    className={`location-verwaltung-purge${purgeable ? ' location-verwaltung-purge--on' : ''}`}
    onClick={() => onToggle(row)}
    disabled={busy}
    title={t(
      purgeable
        ? 'locmap_purgeable_unmark_title'
        : 'locmap_purgeable_mark_title',
    )}
    {...repeatedTestId('verwaltung-row-purgeable', verwaltungRowKey(row))}
  >
    {purgeable ? (
      <ArrowCounterclockwise size={12} />
    ) : (
      <Trash3 size={12} />
    )}
    {t(
      purgeable ? 'locmap_purgeable_unmark' : 'locmap_purgeable_mark',
    )}
  </button>
);

/** The columns of the objects table. */
export const verwaltungColumns = ({
  t,
  flagsOf,
  purgeBusy,
  onTogglePurgeable,
  onPermissions,
  accounts,
}: {
  t: TFunction;
  flagsOf: FlagsOf;
  /** The account names and whether the user may change them (superusers - useLocationAccounts). */
  accounts: { names: ReadonlyMap<number, string>; canChange: boolean };
  purgeBusy: Record<string, boolean>;
  onTogglePurgeable: (row: VerwaltungRow) => void;
  onPermissions: (row: VerwaltungRow) => void;
}): TableColumn<VerwaltungRow>[] => [
  {
    id: 'nr',
    name: t('verwaltung_col_nr'),
    selector: (row) => row.nr ?? -1,
    sortable: true,
    width: '80px',
    cell: (row) => (
      <span className="location-list-num">{row.nr ?? '–'}</span>
    ),
  },
  {
    id: 'object',
    name: t('verwaltung_col_object'),
    selector: (row) => (row.name || '').toLowerCase(),
    sortable: true,
    grow: 3,
    cell: (row) => <ObjectCell row={row} flags={flagsOf(row.id)} t={t} />,
  },
  {
    id: 'product',
    name: t('verwaltung_col_product'),
    selector: (row) =>
      row.project_type ? getProjectTypeLabel(t, row.project_type) : '',
    sortable: true,
    cell: (row) =>
      row.project_type ? (
        <span className="location-list-product">
          {getProjectTypeLabel(t, row.project_type)}
        </span>
      ) : (
        <span className="location-list-muted">–</span>
      ),
  },
  // Superusers change the account here (moved: the flags store has the new one).
  locationAccountColumn<VerwaltungRow>({
    t,
    ...accounts,
    id: 'owner',
    name: t('verwaltung_col_owner'),
    refOf: (row) => ({
      id: row.id,
      name: row.name,
      accountId: flagsOf(row.id)?.account_id ?? row.account_id,
      accountName: row.owner,
    }),
    testKey: (row) => `verwaltung-${verwaltungRowKey(row)}`,
  }),
  {
    id: 'status',
    name: t('verwaltung_col_status'),
    selector: (row) => STATUS_RANK[row.status],
    sortable: true,
    width: '120px',
    cell: (row) => <StatusCell row={row} t={t} />,
  },
  {
    id: 'score',
    name: t('verwaltung_col_score'),
    selector: (row) => scoreOf(row, flagsOf) ?? -1,
    sortable: true,
    width: '90px',
    cell: (row) => <ScoreCell row={row} score={scoreOf(row, flagsOf)} t={t} />,
  },
  {
    id: 'purgeable',
    name: t('verwaltung_col_purgeable'),
    selector: (row) => (flagsOf(row.id)?.purgeable === true ? 1 : 0),
    sortable: true,
    width: '190px',
    cell: (row) => (
      <PurgeCell
        row={row}
        purgeable={flagsOf(row.id)?.purgeable === true}
        busy={Boolean(purgeBusy[verwaltungRowKey(row)])}
        onToggle={onTogglePurgeable}
        t={t}
      />
    ),
  },
  {
    id: 'actions',
    name: t('verwaltung_col_actions'),
    right: true,
    width: '150px',
    cell: (row) => (
      <span className="location-list-actions">
        <PillButton
          label={t('verwaltung_permissions')}
          onClick={() => onPermissions(row)}
          testId="verwaltung-row-permissions"
          testKey={verwaltungRowKey(row)}
        />
      </span>
    ),
  },
];

/** The objects panel's title: the count - and, while chunks follow, how far the load is. */
export const VerwaltungObjectsTitle = ({
  shown,
  loaded,
  total,
  loadingMore,
}: {
  shown: number;
  loaded: number;
  total: number | null;
  loadingMore: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <span className="location-verwaltung-title">
      {t('verwaltung_objects_title')}
      <span className="location-verwaltung-count" data-testid="verwaltung-count">
        {t('verwaltung_object_count', { count: shown, total: loaded })}
      </span>
      {loadingMore && (
        <span
          className="location-verwaltung-loading-more"
          data-testid="verwaltung-loading-more"
        >
          <Spinner animation="border" size="sm" />
          {t('verwaltung_loading_more', {
            loaded,
            total: total ?? loaded,
          })}
        </span>
      )}
    </span>
  );
};

/** Search, the status filter and the Airtable sync of the objects panel. */
export const VerwaltungFilters = ({
  search,
  onSearch,
  statusFilter,
  onStatusFilter,
  onLocationsChanged,
}: {
  search: string;
  onSearch: (value: string) => void;
  statusFilter: string;
  onStatusFilter: (value: string) => void;
  onLocationsChanged: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="location-verwaltung-actions" data-testid="verwaltung-filters">
      <input
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        placeholder={t('verwaltung_search_placeholder')}
        className="location-verwaltung-search"
        data-testid="verwaltung-search"
      />
      <div className="progeo-pill-track" data-testid="verwaltung-status-filter">
        {STATUS_FILTERS.map((filter) => (
          <PillButton
            key={filter.value}
            label={t(filter.labelKey)}
            active={statusFilter === filter.value}
            onClick={() => onStatusFilter(filter.value)}
            testId="verwaltung-status-filter-option"
            testKey={filter.value}
          />
        ))}
      </div>
      <AirtableSyncButton onLocationsChanged={onLocationsChanged} />
    </div>
  );
};

/** The rules of the location: who has access - each with its revoke button. */
const AccessRules = ({ perms }: { perms: LocationPermissions }) => {
  const { t } = useTranslation();
  return (
    <>
      {perms.rules.length === 0 && (
        <div
          className="location-verwaltung-rules-empty"
          data-testid="verwaltung-permissions-empty"
        >
          {t('rechte_empty')}
        </div>
      )}
      {perms.rules.map((rule) => (
        <div
          key={rule.id}
          className="location-verwaltung-rule"
          {...repeatedTestId('verwaltung-permissions-rule', rule.id)}
        >
          <div className="location-verwaltung-rule-user">
            <div className="location-verwaltung-rule-name">
              {rule.user_name || `#${rule.user}`}
            </div>
            <div className="location-verwaltung-rule-email">
              {rule.user_email || '–'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => perms.setRevokeTarget(rule)}
            className="location-verwaltung-revoke"
            {...repeatedTestId('verwaltung-permissions-revoke', rule.id)}
          >
            {t('rechte_revoke')}
          </button>
        </div>
      ))}
    </>
  );
};

/** Give an existing user access: filter, pick, add. */
const AddExistingUser = ({ perms }: { perms: LocationPermissions }) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="location-verwaltung-section-title">
        {t('verwaltung_existing_user')}
      </div>
      <div className="location-verwaltung-add">
        <input
          value={perms.userFilter}
          onChange={(event) => perms.setUserFilter(event.target.value)}
          placeholder={t('verwaltung_user_filter_placeholder')}
          className="location-verwaltung-user-filter"
          data-testid="verwaltung-permissions-user-filter"
        />
        <select
          value={perms.newUserId}
          onChange={(event) => perms.setNewUserId(event.target.value)}
          className="location-verwaltung-user-select"
          data-testid="verwaltung-permissions-user"
        >
          <option value="">
            {t('verwaltung_select_user_count', {
              count: perms.availableUsers.length,
            })}
          </option>
          {perms.availableUsers.map((user) => (
            <option key={user.id} value={user.id}>
              {accessUserLabel(user)}
            </option>
          ))}
        </select>
        <PillButton
          variant="accent"
          label={t('rechte_add_confirm')}
          onClick={perms.addUser}
          testId="verwaltung-permissions-add"
        />
      </div>
    </>
  );
};

/** Invite by mail: a new address gets an invitation, a known one access. */
const InviteUser = ({ perms }: { perms: LocationPermissions }) => {
  const { t } = useTranslation();
  const { invite } = perms;
  return (
    <>
      <div className="location-verwaltung-section-title">
        {t('verwaltung_invite_title')}
      </div>
      <div
        className="location-verwaltung-invite"
        data-testid="verwaltung-permissions-invite"
      >
        <input
          type="email"
          value={invite.email}
          onChange={(event) => invite.setEmail(event.target.value)}
          placeholder={t('rechte_invite_email')}
          className="location-verwaltung-invite-email"
          data-testid="verwaltung-invite-email"
        />
        <input
          value={invite.firstName}
          onChange={(event) => invite.setFirstName(event.target.value)}
          placeholder={t('rechte_invite_first_name')}
          data-testid="verwaltung-invite-first-name"
        />
        <input
          value={invite.lastName}
          onChange={(event) => invite.setLastName(event.target.value)}
          placeholder={t('rechte_invite_last_name')}
          data-testid="verwaltung-invite-last-name"
        />
        <PillButton
          variant="accent"
          label={t('verwaltung_invite_send')}
          onClick={perms.inviteUser}
          disabled={!invite.valid || perms.inviting}
          testId="verwaltung-invite-send"
        />
      </div>
      <div className="location-verwaltung-invite-hint">
        {t('rechte_invite_hint')}
      </div>
    </>
  );
};

/** The permissions dialog of one object (a click on the backdrop closes it). */
export const VerwaltungPermissionsDialog = ({
  row,
  perms,
}: {
  row: VerwaltungRow;
  perms: LocationPermissions;
}) => {
  const { t } = useTranslation();
  return (
    <div
      onClick={perms.close}
      className="location-verwaltung-backdrop"
      data-testid="verwaltung-permissions-backdrop"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="location-verwaltung-dialog"
        data-testid="verwaltung-permissions-dialog"
      >
        <div className="location-verwaltung-dialog-head">
          <div className="location-verwaltung-dialog-heading">
            <div className="location-verwaltung-eyebrow">
              {t('verwaltung_permissions')} · {row.nr ?? row.id}
            </div>
            <div className="location-verwaltung-dialog-title">
              {row.name}
            </div>
          </div>
          <div className="location-verwaltung-spacer" />
          <button
            type="button"
            onClick={perms.close}
            aria-label={t('verwaltung_close')}
            className="location-verwaltung-close"
            data-testid="verwaltung-permissions-close"
          >
            ×
          </button>
        </div>

        {perms.permsLoading ? (
          <div
            className="d-flex justify-content-center py-4 text-muted"
            data-testid="verwaltung-permissions-loading"
          >
            <Spinner animation="border" size="sm" />
          </div>
        ) : (
          <>
            <AccessRules perms={perms} />
            <AddExistingUser perms={perms} />
            <InviteUser perms={perms} />
          </>
        )}
      </div>
    </div>
  );
};

/** The revoke confirmation's texts: whose access, to which object. */
export const revokeMessageValues = (perms: LocationPermissions) => {
  const { revokeTarget, permsFor } = perms;
  return {
    name: revokeTarget ? revokeTarget.user_name || revokeTarget.user_email || `#${revokeTarget.user}` : '',
    object: permsFor ? [permsFor.nr, permsFor.name].filter(Boolean).join(' ') : '',
  };
};
