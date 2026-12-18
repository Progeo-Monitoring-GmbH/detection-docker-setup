import { useMemo, useState } from 'react';
import { Badge, Button, Form, Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import usePermissions from '../../hooks/usePermissions';
import { errorReason, showRequestError } from '../components/ui/Snackbar.jsx';
import DeleteIconButton from '../components/ui/kit/DeleteIconButton';
import FoldPanel from '../components/ui/kit/FoldPanel';
import SearchableDataTable, { type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { useMutation } from '../hooks/useMutation';
import { useRequest } from '../hooks/useRequest';
import { repeatedTestId } from '../testIds';
import SmtpServerCard from './SmtpServerCard';
import { FAILURE, type PingResult, type SmtpServer } from './smtpServers';
import './SmtpServersPanel.css';

const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

type ProjectAssignment = {
  project_id: string;
  server: string;
  locations: { id: number; name: string }[];
};
type UserAssignment = { user_id: string; server: string; email: string; name: string; exists: boolean };
type Routing = { default: string; projects: ProjectAssignment[]; users: UserAssignment[] };

/** One row of the assignments table: a project number or a user. */
type AssignmentRow = {
  id: string;
  kind: 'project' | 'user';
  /** Project number / user id - the key the routing POST takes. */
  target: string;
  label: string;
  detail: string;
  server: string;
};

const serverName = (servers: SmtpServer[], key: string) =>
  servers.find((server) => server.key === key)?.label ?? (key || 'Main SMTP server');

/** Which projects / users each server sends for: change, remove, add. */
const AssignmentsTable = ({
  servers,
  routing,
  canEdit,
  onChanged,
}: {
  servers: SmtpServer[];
  routing: Routing;
  canEdit: boolean;
  onChanged: () => void;
}) => {
  const { run } = useMutation();
  const [kind, setKind] = useState<'project' | 'user'>('project');
  const [target, setTarget] = useState('');
  const owners = servers.filter((server) => !server.main);
  const [server, setServer] = useState('');
  const chosen = server || owners[0]?.key || '';

  const assign = (rowKind: 'project' | 'user', key: string, owner: string, message: string) =>
    void run(
      '/v1/interface/smtp/routing/',
      { [rowKind === 'project' ? 'projects' : 'users']: { [key]: owner } },
      { success: message, failure: FAILURE, onSuccess: () => onChanged() },
    );

  const rows = useMemo<AssignmentRow[]>(
    () => [
      ...routing.projects.map((row) => ({
        id: `project-${row.project_id}`,
        kind: 'project' as const,
        target: row.project_id,
        label: `Project ${row.project_id}`,
        detail: row.locations.map((location) => location.name).join(', ') || 'no location yet',
        server: row.server,
      })),
      ...routing.users.map((row) => ({
        id: `user-${row.user_id}`,
        kind: 'user' as const,
        target: row.user_id,
        label: row.email || `User ${row.user_id}`,
        detail: row.exists ? row.name : 'user deleted',
        server: row.server,
      })),
    ],
    [routing],
  );

  const columns = useMemo<SearchableColumn<AssignmentRow>[]>(
    () => [
      { id: 'kind', name: 'Type', selector: (row) => row.kind, sortable: true, width: '100px',
        cell: (row) => (row.kind === 'project' ? 'Project' : 'User') },
      { id: 'target', name: 'Project / user', selector: (row) => row.label, sortable: true,
        cell: (row) => <span className="fw-bold">{row.label}</span> },
      { id: 'detail', name: 'Location / name', selector: (row) => row.detail, sortable: true },
      {
        id: 'server',
        name: 'SMTP server',
        selector: (row) => serverName(servers, row.server),
        sortable: true,
        cell: (row) =>
          canEdit ? (
            <Form.Select
              size="sm"
              value={row.server}
              onChange={(event) =>
                assign(row.kind, row.target, event.target.value, `${row.label}: SMTP server changed.`)
              }
              {...repeatedTestId('smtp-assignment-server', row.id)}
            >
              {owners.map((owner) => (
                <option key={owner.key} value={owner.key}>{owner.label}</option>
              ))}
            </Form.Select>
          ) : (
            serverName(servers, row.server)
          ),
      },
      ...(canEdit
        ? [{
            id: 'remove',
            name: '',
            width: '56px',
            cell: (row: AssignmentRow) => (
              <DeleteIconButton
                label={`Remove assignment of ${row.label}`}
                onClick={() => assign(row.kind, row.target, '', `${row.label}: default server again.`)}
                testId="smtp-assignment-remove"
                testKey={row.id}
              />
            ),
          }]
        : []),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- assign/owners follow servers
    [servers, canEdit],
  );

  const add = () => {
    const value = target.trim();
    if (!value || !chosen) {
      return;
    }
    assign(kind, value, chosen, `${kind === 'project' ? `Project ${value}` : value} assigned.`);
    setTarget('');
  };

  return (
    <div className="mt-3" data-testid="smtp-assignments">
      <div className="small fw-semibold mb-2">Assignments</div>
      <p className="small text-muted">
        Mails about a location of an assigned project go via its server; mails
        without a location (login links, invites) via the server of their
        recipients, if all are assigned users of the same server. Everything
        else: the default server.
      </p>
      <SearchableDataTable
        columns={columns}
        data={rows}
        keyField="id"
        defaultSortFieldId="target"
        testId="smtp-assignments-table"
        mobileColumns={['target', 'server']}
        highlightOnHover
        dense
        labels={{ noMatches: 'No assignments.' }}
      />
      {canEdit && owners.length > 0 && (
        <div className="d-flex flex-wrap gap-2 align-items-end mt-2" data-testid="smtp-assignment-add">
          <Form.Select size="sm" className="smtp-assign-kind" value={kind}
            onChange={(event) => setKind(event.target.value as 'project' | 'user')}
            data-testid="smtp-assignment-add-kind">
            <option value="project">Project number</option>
            <option value="user">User address</option>
          </Form.Select>
          <Form.Control size="sm" className="smtp-assign-target" value={target}
            placeholder={kind === 'project' ? '1234' : 'name@progeo.com'}
            onChange={(event) => setTarget(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                add();
              }
            }}
            data-testid="smtp-assignment-add-target" />
          <Form.Select size="sm" className="smtp-assign-server" value={chosen}
            onChange={(event) => setServer(event.target.value)} data-testid="smtp-assignment-add-server">
            {owners.map((owner) => (
              <option key={owner.key} value={owner.key}>{owner.label}</option>
            ))}
          </Form.Select>
          <Button size="sm" variant="outline-primary" onClick={add} disabled={!target.trim()}
            data-testid="smtp-assignment-add-button">
            Assign
          </Button>
        </div>
      )}
    </div>
  );
};

/** A new owner server: its key - the fields are filled in its card. */
const AddServer = ({ onAdded, existing }: { onAdded: () => void; existing: string[] }) => {
  const { run } = useMutation();
  const [key, setKey] = useState('');
  const valid = KEY_PATTERN.test(key) && !existing.includes(key);
  return (
    <div className="d-flex flex-wrap gap-2 align-items-center mt-3" data-testid="smtp-server-add">
      <Form.Control size="sm" className="smtp-assign-target" value={key} placeholder="new-server-key"
        onChange={(event) => setKey(event.target.value.toLowerCase())} data-testid="smtp-server-add-key" />
      <Button size="sm" variant="outline-primary" disabled={!valid}
        onClick={() => void run(`/v1/interface/smtp/servers/${key}/`, {}, {
          success: `SMTP server ${key} added.`,
          failure: FAILURE,
          onSuccess: () => {
            setKey('');
            onAdded();
          },
        })}
        data-testid="smtp-server-add-button">
        Add SMTP server
      </Button>
    </div>
  );
};

/**
 * Every SMTP server (the main config + the white-label owners' logins), each
 * pinged automatically when the page opens, testable on its own; which one is
 * the default, and which projects / users go via which server.
 */
const SmtpServersPanel = () => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { hasPermission } = usePermissions();
  const canEdit = hasPermission('module_interface_smtp_edit');
  const { run } = useMutation();
  const [revision, setRevision] = useState(0);
  const [pingRevision, setPingRevision] = useState(0);

  const { data, loading } = useRequest<{ servers: SmtpServer[]; routing: Routing }>('/v1/interface/smtp/servers/', {
    auth,
    revision,
    transform: (body) => ({ servers: body?.servers || [], routing: body?.routing || { default: '', projects: [], users: [] } }),
    onError: (error) => showRequestError(enqueueSnackbar, 'Could not load the SMTP servers', error),
  });
  const { data: pings, loading: pinging, error: pingError } = useRequest<Record<string, PingResult>>(
    '/v1/interface/smtp/ping/',
    { auth, revision: pingRevision, transform: (body) => body?.ping || {} },
  );

  const reload = () => {
    setRevision((value) => value + 1);
    setPingRevision((value) => value + 1);
  };
  const servers = data?.servers ?? [];
  const routing = data?.routing ?? { default: '', projects: [], users: [] };

  return (
    <FoldPanel
      testId="interface-smtp-servers"
      title="SMTP servers"
      hint="The main server and the white-label owners' servers – reachability is checked automatically."
      actions={<Badge bg="secondary">{servers.length}</Badge>}
    >
      {loading && !data ? (
        <div className="d-flex gap-2 text-muted small" data-testid="smtp-servers-loading">
          <Spinner size="sm" animation="border" /> Loading SMTP servers…
        </div>
      ) : (
        <>
          <div className="d-flex flex-wrap gap-2 align-items-center mb-3">
            <Form.Label className="small text-muted mb-0" htmlFor="smtp-default-server">Default server</Form.Label>
            <Form.Select
              id="smtp-default-server"
              size="sm"
              className="smtp-default-select"
              value={routing.default}
              disabled={!canEdit}
              onChange={(event) =>
                void run('/v1/interface/smtp/routing/', { default: event.target.value }, {
                  success: 'Default SMTP server changed.',
                  failure: FAILURE,
                  onSuccess: () => setRevision((value) => value + 1),
                })
              }
              data-testid="smtp-default-server"
            >
              {servers.map((server) => (
                <option key={server.key} value={server.key}>{server.label}</option>
              ))}
            </Form.Select>
            <Button size="sm" variant="outline-secondary" onClick={() => setPingRevision((value) => value + 1)}
              disabled={pinging} data-testid="smtp-servers-ping">
              {pinging ? 'Checking…' : 'Check reachability again'}
            </Button>
            {pingError && (
              <span className="small text-danger" data-testid="smtp-servers-ping-error">
                Reachability check failed: {errorReason(pingError)}
              </span>
            )}
          </div>
          <div className="d-flex flex-column gap-2">
            {servers.map((server) => (
              <SmtpServerCard
                key={`${server.key}-${revision}`}
                server={server}
                ping={pings?.[server.key] ?? undefined}
                pinging={pinging}
                canEdit={canEdit}
                onChanged={reload}
              />
            ))}
          </div>
          {canEdit && <AddServer existing={servers.map((server) => server.key)} onAdded={reload} />}
          <AssignmentsTable servers={servers} routing={routing} canEdit={canEdit}
            onChanged={() => setRevision((value) => value + 1)} />
        </>
      )}
    </FoldPanel>
  );
};

export default SmtpServersPanel;
