import { useEffect, useMemo, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import LabeledInput from '../components/ui/kit/LabeledInput';
import SearchableDataTable, {
  type SearchableColumn,
} from '../components/ui/kit/SearchableDataTable';

/** A row of GET /v1/location-selection/users/: who already has access to one of the locations. */
type AssignUser = { id: number; name: string | null; email: string };

/** Who already has access to one of the locations (`ids`: comma-separated) - null while loading. */
export const useAssignUsers = (ids: string) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [users, setUsers] = useState<AssignUser[] | null>(null);

  useEffect(() => {
    void axiosConfig.perform_get(
      auth,
      `/v1/location-selection/users/?ids=${ids}`,
      (response) => setUsers((response?.data?.users || []) as AssignUser[]),
      (error) => {
        setUsers([]);
        showRequestError(enqueueSnackbar, t('selection_users_failed'), error);
      },
    );
  }, [auth, enqueueSnackbar, ids, t]);

  return users;
};

/** Pick one of the users (a search table; picking another replaces the pick). */
export const AssignUserPicker = ({
  users,
  picked,
  onPick,
}: {
  users: AssignUser[] | null;
  picked: Set<number>;
  onPick: (picked: Set<number>) => void;
}) => {
  const { t } = useTranslation();
  const columns: SearchableColumn<AssignUser>[] = useMemo(
    () => [
      {
        id: 'name',
        name: t('selection_user_name'),
        selector: (row) => row.name ?? '',
        sortable: true,
      },
      {
        id: 'email',
        name: t('selection_user_email'),
        selector: (row) => row.email,
        sortable: true,
      },
    ],
    [t],
  );

  if (users === null) {
    return (
      <div className="location-selection-loading">
        <Spinner animation="border" size="sm" />
      </div>
    );
  }
  return (
    <SearchableDataTable<AssignUser, number>
      columns={columns}
      data={users}
      dense
      // A pager only for long lists.
      pagination={users.length > 8}
      paginationPerPage={8}
      paginationRowsPerPageOptions={[8]}
      labels={{ placeholder: t('selection_users_search') }}
      noDataComponent={
        <div className="location-selection-empty">
          {t('selection_users_empty')}
        </div>
      }
      // One person: picking another replaces the pick.
      selection={{
        rowKey: (row) => row.id,
        selected: picked,
        onChange: (next) =>
          onPick(new Set([...next].filter((id) => !picked.has(id)).slice(-1))),
      }}
      testId="assign-locations-users"
    />
  );
};

export type InviteFields = {
  email: string;
  firstName: string;
  lastName: string;
};

/** A new address: email, first and last name. */
export const AssignInviteFields = ({
  fields,
  onChange,
}: {
  fields: InviteFields;
  onChange: (change: Partial<InviteFields>) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="location-selection-invite">
      <LabeledInput
        label={t('rechte_invite_email')}
        type="email"
        value={fields.email}
        onChange={(email) => onChange({ email })}
        testId="assign-locations-email"
      />
      <div className="location-selection-names">
        <LabeledInput
          label={t('rechte_invite_first_name')}
          value={fields.firstName}
          onChange={(firstName) => onChange({ firstName })}
        />
        <LabeledInput
          label={t('rechte_invite_last_name')}
          value={fields.lastName}
          onChange={(lastName) => onChange({ lastName })}
        />
      </div>
      <div className="location-selection-hint">{t('rechte_invite_hint')}</div>
    </div>
  );
};
