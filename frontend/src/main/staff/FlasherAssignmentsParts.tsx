import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { PlusLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable from '../../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../../components/ui/kit/SegmentedControl';
import {
  assignable,
  assignmentCounts,
  type AssignmentsOverview,
  type AssignRequest,
  type FlasherAssignment,
  type FlasherUser,
} from './flasherAssignments';
import {
  assignmentColumns,
  profilePickColumns,
  routerPickColumns,
  userColumns,
} from './flasherAssignmentColumns';

const tableLabels = (t: TFunction) => ({
  placeholder: t('fa_search'),
  count: (shown: number, total: number) =>
    t('fa_search_count', { shown, total }),
  noMatches: t('fa_no_matches'),
});

/** The users - a click picks the one whose assignments are shown. */
export const UsersPanel = ({
  data,
  selected,
  onSelect,
}: {
  data: AssignmentsOverview | null;
  selected: number | null;
  onSelect: (id: number) => void;
}) => {
  const { t } = useTranslation();
  const counts = useMemo(
    () => assignmentCounts(data?.assignments ?? []),
    [data],
  );
  const columns = useMemo(() => userColumns(t, counts), [t, counts]);
  const rowStyles = useMemo(
    () => [
      {
        when: (row: FlasherUser) => row.id === selected,
        classNames: ['fa-selected-row'],
      },
    ],
    [selected],
  );
  return (
    <PanelCard title={t('fa_users')} testId="flasher-users-panel">
      {data === null ? (
        <Spinner size="sm" />
      ) : (
        <SearchableDataTable
          columns={columns}
          data={data.users}
          testId="flasher-users"
          labels={tableLabels(t)}
          onRowClicked={(row) => onSelect(row.id)}
          pointerOnHover
          conditionalRowStyles={rowStyles}
          defaultSortFieldId="count"
          defaultSortAsc={false}
          pagination
          paginationPerPage={15}
          mobileColumns={['username', 'count']}
          columnWidthsKey="flasher_users"
        />
      )}
    </PanelCard>
  );
};

/** What is assigned to `user` - credentials switchable, removable. */
export const UserAssignmentsPanel = ({
  user,
  rows,
  busy,
  onAdd,
  onRemove,
  onCredentials,
}: {
  user: FlasherUser;
  rows: FlasherAssignment[];
  busy: boolean;
  onAdd: () => void;
  onRemove: (row: FlasherAssignment) => void;
  onCredentials: (row: FlasherAssignment, value: boolean) => void;
}) => {
  const { t } = useTranslation();
  const columns = useMemo(
    () => assignmentColumns(t, { busy, onRemove, onCredentials }),
    [t, busy, onRemove, onCredentials],
  );
  return (
    <PanelCard
      title={
        <>
          {t('fa_assignments_of')} <strong>{user.username}</strong>
        </>
      }
      testId="flasher-user-assignments"
      actions={
        <PillButton
          label={t('fa_add')}
          icon={<PlusLg size={12} />}
          variant="accent"
          disabled={busy}
          onClick={onAdd}
          testId="flasher-assign-open"
        />
      }
    >
      {!user.flasher && !user.staff && !user.superuser && (
        <Alert
          variant="info"
          className="fa-note"
          data-testid="flasher-user-no-module"
        >
          {t('fa_no_module_hint')}
        </Alert>
      )}
      <SearchableDataTable
        columns={columns}
        data={rows}
        testId="flasher-assignments"
        labels={tableLabels(t)}
        defaultSortFieldId="target"
        mobileColumns={['target', 'actions']}
        noDataComponent={
          <div className="progeo-table-empty">{t('fa_none_assigned')}</div>
        }
      />
    </PanelCard>
  );
};

type Tab = 'profiles' | 'routers';

/** Pick profiles and routers (not yet assigned) and assign them to `user`. */
export const AssignModal = ({
  user,
  data,
  busy,
  onHide,
  onAssign,
}: {
  user: FlasherUser;
  data: AssignmentsOverview;
  busy: boolean;
  onHide: () => void;
  onAssign: (request: AssignRequest) => void;
}) => {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('profiles');
  const [profiles, setProfiles] = useState<Set<string>>(new Set());
  const [routers, setRouters] = useState<Set<string>>(new Set());
  // On by default: an assigned router is mostly one the user must get into.
  const [withCredentials, setWithCredentials] = useState(true);
  const open = useMemo(() => assignable(data, user.id), [data, user.id]);
  const profileColumns = useMemo(() => profilePickColumns(t), [t]);
  const routerColumns = useMemo(() => routerPickColumns(t), [t]);
  const count = profiles.size + routers.size;

  return (
    <Modal
      show
      onHide={onHide}
      dialogClassName="fa-modal"
      data-testid="flasher-assign-modal"
    >
      <Modal.Header closeButton>
        <Modal.Title>
          {t('fa_assign_to')} <strong>{user.username}</strong>
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <SegmentedControl
          options={[
            {
              value: 'profiles',
              label: t('fa_tab_profiles', { count: profiles.size }),
            },
            {
              value: 'routers',
              label: t('fa_tab_routers', { count: routers.size }),
            },
          ]}
          value={tab}
          onChange={(value) => setTab(value as Tab)}
          testId="flasher-assign-tab"
        />
        <div className="fa-pick">
          {tab === 'profiles' ? (
            <SearchableDataTable
              key="profiles"
              columns={profileColumns}
              data={open.profiles}
              testId="flasher-pick-profiles"
              labels={tableLabels(t)}
              selection={{
                rowKey: (row) => row.id,
                selected: profiles,
                onChange: setProfiles,
              }}
              defaultSortFieldId="name"
              pagination
              paginationPerPage={10}
              mobileColumns={['name', 'project']}
              noDataComponent={
                <div className="progeo-table-empty">
                  {t('fa_nothing_to_assign')}
                </div>
              }
            />
          ) : (
            <>
              <SearchableDataTable
                key="routers"
                columns={routerColumns}
                data={open.routers}
                testId="flasher-pick-routers"
                labels={tableLabels(t)}
                selection={{
                  rowKey: (row) => row.serial,
                  selected: routers,
                  onChange: setRouters,
                }}
                defaultSortFieldId="serial"
                pagination
                paginationPerPage={10}
                mobileColumns={['serial', 'model']}
                noDataComponent={
                  <div className="progeo-table-empty">
                    {t('fa_nothing_to_assign')}
                  </div>
                }
              />
              <Form.Check
                type="switch"
                id="flasher-assign-credentials"
                className="fa-credentials-switch"
                label={t('fa_with_credentials')}
                checked={withCredentials}
                onChange={(event) => setWithCredentials(event.target.checked)}
                data-testid="flasher-assign-credentials"
              />
            </>
          )}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onHide}>
          {t('fa_cancel')}
        </Button>
        <Button
          variant="primary"
          disabled={busy || count === 0}
          onClick={() =>
            onAssign({
              user: user.id,
              profiles: [...profiles],
              routers: [...routers],
              include_credentials: withCredentials,
            })
          }
          data-testid="flasher-assign-submit"
        >
          {busy && <Spinner size="sm" className="me-2" />}
          {t('fa_assign', { count })}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};
