import {
  useEffect,
  useState,
  useSyncExternalStore,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Form } from 'react-bootstrap';
import { PencilSquare } from 'react-bootstrap-icons';
import type { TableColumn } from 'react-data-table-component';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { staffFlags } from '../../main/access';
import { createListeners } from '../../listeners';
import { repeatedTestId } from '../../testIds';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import { errorReason, showSuccessBar } from '../ui/Snackbar.jsx';
import { patchKnownLocationFlags } from './locationFlags';
import { TwoLineCell } from './LocationListCells';
import './LocationAccount.css';

/**
 * The account column of the location tables (Verwaltung, locations overview,
 * device statistics, readiness overview, notification switches): the
 * location's account - and for superusers (not staff) a button that moves
 * the location to another account (POST /v1/location/<id>/account/; the
 * parts of a merged project move along).
 *
 * The account id comes from the location flags store (locationFlags.tsx,
 * account_id) - a move writes it there, so every table follows at once. The
 * names come from GET /v1/location/accounts/, loaded once for superusers.
 */
export type AccountChoice = { id: number; name: string | null };

/** The location of a row: its id and name, its account (id, and the name the row already has). */
export type LocationAccountRef = {
  id: number;
  name?: string | null;
  accountId?: number | null;
  accountName?: string | null;
};

const ACCOUNTS_URL = '/v1/location/accounts/';

const NO_NAMES: ReadonlyMap<number, string> = new Map();

let accounts: AccountChoice[] | null = null;
let accountNames: ReadonlyMap<number, string> = NO_NAMES;
let accountsLoading = false;
let version = 0;
const listeners = createListeners();
const getVersion = () => version;

const loadAccounts = (auth: ReturnType<typeof useAuth>) => {
  if (accounts !== null || accountsLoading) {
    return;
  }
  accountsLoading = true;
  void axiosConfig.perform_get(
    auth,
    ACCOUNTS_URL,
    (response) => {
      accounts = (response?.data?.accounts ?? []) as AccountChoice[];
      accountNames = new Map(accounts.map((account) => [account.id, account.name ?? '']));
      accountsLoading = false;
      version += 1;
      listeners.notify();
    },
    // Failed: the rows keep the names they came with - asked again on the next visit.
    () => {
      accountsLoading = false;
    },
  );
};

/** Tests: forget the loaded accounts. */
export const resetLocationAccounts = () => {
  accounts = null;
  accountNames = NO_NAMES;
  accountsLoading = false;
  version += 1;
  listeners.notify();
};

/**
 * Superusers (only they): `canChange`, every account and their names. For
 * everyone else nothing is loaded - the rows show the names they came with.
 */
export const useLocationAccounts = () => {
  const auth = useAuth();
  const canChange = staffFlags(auth?.user).isSuperuser;
  useSyncExternalStore(listeners.subscribe, getVersion, getVersion);
  useEffect(() => {
    if (canChange) {
      loadAccounts(auth);
    }
    // `auth` changes identity with every navigation - the role decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canChange]);
  return {
    canChange,
    accounts: canChange ? (accounts ?? []) : [],
    names: canChange ? accountNames : NO_NAMES,
  };
};

/** The account's name: from the account list (current after a move), else the row's own. */
export const locationAccountName = (
  names: ReadonlyMap<number, string>,
  location: LocationAccountRef,
): string =>
  (location.accountId != null ? names.get(location.accountId) : undefined) ??
  location.accountName ??
  '';

// The dialog is portalled to <body>, but React events still bubble through
// the row (the Verwaltung opens the object on clicks of untagged content).
const stopEvent = (event: SyntheticEvent) => event.stopPropagation();

const accountMatches = (account: AccountChoice, needle: string) =>
  !needle ||
  (account.name || '').toLowerCase().includes(needle) ||
  String(account.id) === needle;

/** Pick another account for the location and move it there. */
const LocationAccountDialog = ({
  location,
  onClose,
}: {
  location: LocationAccountRef;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { accounts: choices, names } = useLocationAccounts();
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<number | null>(location.accountId ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const needle = filter.trim().toLowerCase();
  const shown = choices.filter((account) => accountMatches(account, needle) || account.id === picked);
  const currentName = locationAccountName(names, location);

  const save = () => {
    if (picked == null) {
      return;
    }
    setSaving(true);
    setError('');
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${location.id}/account/`,
      { account_id: picked },
      (response) => {
        const moved = (response?.data?.moved ?? []) as number[];
        patchKnownLocationFlags(moved, { account_id: picked });
        const parts = Math.max(moved.length - 1, 0);
        showSuccessBar(
          enqueueSnackbar,
          t(parts ? 'location_account_moved_parts' : 'location_account_moved', {
            location: location.name || `#${location.id}`,
            account: response?.data?.location?.account_name || names.get(picked) || `#${picked}`,
            count: parts,
          }),
        );
        setSaving(false);
        onClose();
      },
      (failure) => {
        setError(
          failure?.response?.data?.code === 'other_database'
            ? t('location_account_other_database')
            : errorReason(failure),
        );
        setSaving(false);
      },
    );
  };

  return createPortal(
    <div onClick={stopEvent} onKeyDown={stopEvent} onMouseDown={stopEvent}>
      <ConfirmDialog
        show
        testId="location-account-dialog"
        title={t('location_account_title')}
        danger={false}
        confirming={saving}
        confirmDisabled={picked == null || picked === location.accountId}
        confirmLabel={t('location_account_confirm')}
        cancelLabel={t('location_account_cancel')}
        onCancel={onClose}
        onConfirm={save}
        message={
          <div className="location-account-form">
            <div>
              {t('location_account_location')}: <strong>{location.name || `#${location.id}`}</strong>
            </div>
            <div>
              {t('location_account_current')}: <strong>{currentName || '–'}</strong>
            </div>
            <Form.Control
              size="sm"
              autoFocus
              value={filter}
              placeholder={t('location_account_search')}
              onChange={(event) => setFilter(event.target.value)}
              data-testid="location-account-search"
            />
            <Form.Select
              size="sm"
              htmlSize={8}
              value={picked ?? ''}
              onChange={(event) => {
                setPicked(Number(event.target.value));
                setError('');
              }}
              aria-label={t('location_account_title')}
              data-testid="location-account-select"
            >
              {shown.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name || `#${account.id}`}
                </option>
              ))}
            </Form.Select>
            <div className="location-account-hint">{t('location_account_hint')}</div>
            {error && (
              <div className="text-danger" data-testid="location-account-error">
                {error}
              </div>
            )}
          </div>
        }
      />
    </div>,
    document.body,
  );
};

/** The account's name - with the change button for superusers. */
export const LocationAccountCell = ({
  location,
  names,
  canChange,
  testKey,
}: {
  location: LocationAccountRef;
  names: ReadonlyMap<number, string>;
  canChange: boolean;
  testKey: string | number;
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const name = locationAccountName(names, location);
  return (
    <span className="location-account-cell" {...repeatedTestId('location-account', testKey)}>
      <TwoLineCell plain primary={name || '–'} title={name || undefined} />
      {canChange && (
        <button
          type="button"
          className="location-account-edit"
          title={t('location_account_change')}
          aria-label={t('location_account_change')}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(true);
          }}
          {...repeatedTestId('location-account-edit', testKey)}
        >
          <PencilSquare size={12} />
        </button>
      )}
      {open && <LocationAccountDialog location={location} onClose={() => setOpen(false)} />}
    </span>
  );
};

/**
 * The account column for a location table: sortable by the name, the cell
 * with the change button for superusers. `refOf` gives the row's location
 * (its account id preferably from the flags store - current after a move).
 */
export const locationAccountColumn = <T,>({
  t,
  names,
  canChange,
  refOf,
  testKey,
  ...column
}: {
  t: TFunction;
  names: ReadonlyMap<number, string>;
  canChange: boolean;
  refOf: (row: T) => LocationAccountRef;
  testKey: (row: T) => string | number;
} & Partial<TableColumn<T>>): TableColumn<T> => ({
  id: 'account',
  name: t('location_account_col'),
  sortable: true,
  selector: (row) => locationAccountName(names, refOf(row)).toLowerCase(),
  cell: (row) => (
    <LocationAccountCell location={refOf(row)} names={names} canChange={canChange} testKey={testKey(row)} />
  ),
  ...column,
});
