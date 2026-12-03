import type { TFunction } from 'i18next';
import { Badge, Form } from 'react-bootstrap';
import { Trash } from 'react-bootstrap-icons';
import PillButton from '../../components/ui/kit/PillButton';
import {
  ROW_CLICK,
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import {
  assignmentTarget,
  type FlasherAssignment,
  type FlasherProfileRow,
  type FlasherRouterRow,
  type FlasherUser,
} from './flasherAssignments';

const dash = (value: string | null | undefined) => value || '–';

/** The users to pick: who they are, what they hold, how much is assigned. */
export const userColumns = (
  t: TFunction,
  counts: Map<number, number>,
): SearchableColumn<FlasherUser>[] => [
  {
    id: 'username',
    name: t('fa_col_user'),
    selector: (row) => row.username,
    cell: (row) => (
      <span
        {...ROW_CLICK}
        className="fw-bold"
        {...repeatedTestId('flasher-user', row.id)}
      >
        {row.username}
      </span>
    ),
    sortable: true,
    grow: 1.2,
  },
  {
    id: 'name',
    name: t('fa_col_name'),
    selector: (row) => row.name,
    format: (row) => dash(row.name),
    sortable: true,
  },
  {
    id: 'email',
    name: t('fa_col_email'),
    selector: (row) => row.email,
    format: (row) => dash(row.email),
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'rights',
    name: t('fa_col_rights'),
    selector: (row) => Number(row.flasher) + Number(row.credentials),
    cell: (row) => (
      <span {...ROW_CLICK} className="fa-badges">
        {row.flasher && (
          <Badge bg="success" {...ROW_CLICK}>
            {t('fa_right_flasher')}
          </Badge>
        )}
        {row.credentials && (
          <Badge bg="warning" text="dark" {...ROW_CLICK}>
            {t('fa_right_credentials')}
          </Badge>
        )}
        {(row.staff || row.superuser) && (
          <Badge bg="secondary" {...ROW_CLICK}>
            {row.superuser ? t('fa_right_superuser') : t('fa_right_staff')}
          </Badge>
        )}
      </span>
    ),
    searchText: (row) =>
      [
        row.flasher && t('fa_right_flasher'),
        row.credentials && t('fa_right_credentials'),
        row.staff && t('fa_right_staff'),
        row.superuser && t('fa_right_superuser'),
      ]
        .filter(Boolean)
        .join(' '),
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'count',
    name: t('fa_col_count'),
    selector: (row) => counts.get(row.id) ?? 0,
    sortable: true,
    right: true,
    width: '110px',
  },
];

type AssignmentActions = {
  busy: boolean;
  onRemove: (row: FlasherAssignment) => void;
  onCredentials: (row: FlasherAssignment, value: boolean) => void;
};

/** One user's assignments: what, project, credentials (switchable), when, remove. */
export const assignmentColumns = (
  t: TFunction,
  { busy, onRemove, onCredentials }: AssignmentActions,
): SearchableColumn<FlasherAssignment>[] => [
  {
    id: 'kind',
    name: t('fa_col_kind'),
    selector: (row) => row.kind,
    format: (row) =>
      row.kind === 'profile' ? t('fa_kind_profile') : t('fa_kind_router'),
    sortable: true,
    width: '100px',
  },
  {
    id: 'target',
    name: t('fa_col_target'),
    selector: (row) => assignmentTarget(row),
    cell: (row) => (
      <span {...repeatedTestId('flasher-assignment', row.id)}>
        <span className="fw-bold">{assignmentTarget(row)}</span>
        <span className="fa-hint">
          {row.kind === 'profile'
            ? (row.profile_kind ?? '').toUpperCase()
            : dash(row.router_model)}
        </span>
        {row.profile_deleted && (
          <Badge bg="danger" className="ms-2">
            {t('fa_deleted')}
          </Badge>
        )}
      </span>
    ),
    searchText: (row) =>
      `${assignmentTarget(row)} ${row.router_model ?? ''} ${row.profile_kind ?? ''}`,
    sortable: true,
    grow: 1.5,
  },
  {
    id: 'project',
    name: t('fa_col_project'),
    selector: (row) => row.project_id ?? '',
    format: (row) => dash(row.project_id),
    sortable: true,
    width: '100px',
  },
  {
    id: 'credentials',
    name: t('fa_col_credentials'),
    selector: (row) => Number(row.include_credentials),
    cell: (row) =>
      row.kind === 'router' ? (
        <Form.Check
          type="switch"
          checked={row.include_credentials}
          disabled={busy}
          onChange={(event) => onCredentials(row, event.target.checked)}
          aria-label={t('fa_col_credentials')}
          {...repeatedTestId('flasher-assignment-credentials', row.id)}
        />
      ) : (
        '–'
      ),
    sortable: true,
    width: '130px',
  },
  {
    id: 'assigned',
    name: t('fa_col_assigned'),
    selector: (row) => row.assigned_at ?? '',
    cell: (row) => (
      <span>
        {formatDate(row.assigned_at)}
        {row.assigned_by && <span className="fa-hint">{row.assigned_by}</span>}
      </span>
    ),
    searchText: (row) => `${row.assigned_by ?? ''}`,
    sortable: true,
    grow: 1.2,
  },
  {
    id: 'actions',
    name: '',
    cell: (row) => (
      <PillButton
        label={t('fa_remove')}
        icon={<Trash size={12} />}
        variant="ghost"
        disabled={busy}
        onClick={() => onRemove(row)}
        testId="flasher-assignment-remove"
        testKey={String(row.id)}
      />
    ),
    width: '130px',
    ignoreRowClick: true,
  },
];

/** The profiles to pick - without their configuration. */
export const profilePickColumns = (
  t: TFunction,
): SearchableColumn<FlasherProfileRow>[] => [
  {
    id: 'name',
    name: t('fa_col_profile'),
    selector: (row) => row.name,
    cell: (row) => (
      <span
        {...ROW_CLICK}
        className="fw-bold"
        {...repeatedTestId('flasher-pick-profile', row.id)}
      >
        {row.name}
      </span>
    ),
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'kind',
    name: t('fa_col_profile_kind'),
    selector: (row) => row.kind,
    format: (row) => row.kind.toUpperCase(),
    sortable: true,
    width: '80px',
  },
  {
    id: 'project',
    name: t('fa_col_project'),
    selector: (row) => Number(row.project_id) || 0,
    format: (row) => row.project_id,
    searchText: (row) => row.project_id,
    sortable: true,
    width: '100px',
  },
  {
    id: 'device_hash',
    name: t('fa_col_device_hash'),
    selector: (row) => row.device_hash ?? '',
    format: (row) => dash(row.device_hash),
    sortable: true,
  },
  {
    id: 'updated',
    name: t('fa_col_updated'),
    selector: (row) => row.updated_at ?? '',
    format: (row) => `${formatDate(row.updated_at)} (v${row.version})`,
    sortable: true,
    grow: 1.2,
  },
];

/** The routers to pick. */
export const routerPickColumns = (
  t: TFunction,
): SearchableColumn<FlasherRouterRow>[] => [
  {
    id: 'serial',
    name: t('fa_col_serial'),
    selector: (row) => row.serial,
    cell: (row) => (
      <span
        {...ROW_CLICK}
        className="fw-bold"
        {...repeatedTestId('flasher-pick-router', row.serial)}
      >
        {row.serial}
      </span>
    ),
    sortable: true,
    width: '130px',
  },
  {
    id: 'model',
    name: t('fa_col_model'),
    selector: (row) => row.model ?? '',
    format: (row) => dash(row.model),
    sortable: true,
    width: '100px',
  },
  {
    id: 'ssid',
    name: t('fa_col_ssid'),
    selector: (row) => row.ssid ?? '',
    format: (row) => dash(row.ssid),
    sortable: true,
  },
  {
    id: 'note',
    name: t('fa_col_note'),
    selector: (row) => row.note ?? '',
    format: (row) => dash(row.note),
    sortable: true,
    grow: 1.5,
  },
  {
    id: 'has_credentials',
    name: t('fa_col_has_credentials'),
    selector: (row) => Number(row.has_credentials),
    format: (row) => (row.has_credentials ? t('fa_yes') : t('fa_no')),
    sortable: true,
    width: '120px',
  },
];
