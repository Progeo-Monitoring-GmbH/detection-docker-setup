import { useMemo, useState } from 'react';
import { Badge, Button, Col, Form, Row, Spinner } from 'react-bootstrap';
import { CheckCircleFill, DashCircle, XCircleFill } from 'react-bootstrap-icons';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import usePermissions from '../../hooks/usePermissions';
import axiosConfig from '../axiosConfig';
import { errorReason, showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import DeleteIconButton from '../components/ui/kit/DeleteIconButton';
import FoldPanel from '../components/ui/kit/FoldPanel';
import SearchableDataTable, { type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { useRequest } from '../hooks/useRequest';
import { childTestId, repeatedTestId, testId } from '../testIds';
import './SmtpServersPanel.css';

const PASSWORD_MASK = '********';
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** One SMTP server of GET /v1/interface/smtp/servers/: the main config
 * (key "") or a white-label owner's login (helper/smtp_servers.py). */
export type SmtpServer = {
  key: string;
  label: string;
  main: boolean;
  default: boolean;
  projects: number;
  users: number;
  sender?: string;
  sender_name?: string;
  reply_to?: string;
  bcc?: string;
  server?: string;
  port?: number | string;
  username?: string;
  password?: string;
  domain?: string;
  company?: string;
};

export type PingResult = { ok: boolean; ms: number | null; error: string | null };

type ProjectAssignment = {
  project_id: string;
  server: string;
  locations: { id: number; name: string }[];
};
type UserAssignment = { user_id: string; server: string; email: string; name: string; exists: boolean };
type Routing = { default: string; projects: ProjectAssignment[]; users: UserAssignment[] };

type TestResult = { ok?: boolean; steps?: string[]; error?: string };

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

/**
 * The result of the automatic reachability check of a server (TCP connect +
 * SMTP greeting, GET /v1/interface/smtp/ping/): green check, red cross with
 * the error as hover text, a spinner while it runs.
 */
export const PingIcon = ({ result, pinging, testKey }: { result?: PingResult; pinging: boolean; testKey: string }) => {
  const props = repeatedTestId('smtp-server-ping', testKey);
  if (pinging) {
    return <Spinner size="sm" animation="border" className="smtp-ping-icon" title="Checking…" {...props} data-state="pinging" />;
  }
  if (!result) {
    return (
      <span className="smtp-ping-icon smtp-ping--none" title="No server configured" {...props} data-state="none">
        <DashCircle aria-label="not checked" />
      </span>
    );
  }
  const title = result.ok ? `Reachable (${result.ms} ms)` : `Not reachable: ${result.error ?? '?'}`;
  return (
    <span
      className={`smtp-ping-icon ${result.ok ? 'smtp-ping--ok' : 'smtp-ping--failed'}`}
      title={title}
      {...props}
      data-state={result.ok ? 'ok' : 'failed'}
    >
      {result.ok ? <CheckCircleFill aria-label={title} /> : <XCircleFill aria-label={title} />}
    </span>
  );
};

const TestFeedback = ({ result, testId: id }: { result: TestResult | null; testId: string }) =>
  result ? (
    <div className={`small mt-2 ${result.ok ? 'text-success' : 'text-danger'}`} data-testid={id}>
      <span className="fw-semibold">{result.ok ? 'Test successful' : 'Test failed'}</span>
      {result.error && <span className="text-break"> – {result.error}</span>}
      {Array.isArray(result.steps) && result.steps.length > 0 && (
        <ul className="mb-0 mt-1 ps-3 text-muted">
          {result.steps.map((step, index) => (
            <li key={index}>{step}</li>
          ))}
        </ul>
      )}
    </div>
  ) : null;

/** POST with the snackbar on failure - the panels' shared write path. */
const usePost = () => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  return (url: string, data: object, success: string | null, onDone: (response) => void, onFail?: () => void) =>
    void axiosConfig.perform_post(
      auth,
      url,
      data,
      (response) => {
        if (success) {
          showSuccessBar(enqueueSnackbar, success);
        }
        onDone(response);
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Request failed', error);
        onFail?.();
      },
    );
};

const OWNER_FIELDS: { key: keyof SmtpServer; label: string; md: number; type?: string; placeholder?: string }[] = [
  { key: 'sender_name', label: 'Sender name', md: 4, placeholder: 'Your monitoring portal' },
  { key: 'sender', label: 'Sender address', md: 4, placeholder: 'noreply@progeo.com' },
  { key: 'reply_to', label: 'Reply-To', md: 4 },
  { key: 'server', label: 'Server', md: 5, placeholder: 'smtp.progeo.com' },
  { key: 'port', label: 'Port', md: 2, type: 'number' },
  { key: 'username', label: 'Username', md: 3 },
  { key: 'password', label: 'Password', md: 2, type: 'password' },
];

/** One server: the owner's form (save / test / delete), or for the main
 * config its summary and the test - it is edited in the SMTP Server panel. */
const SmtpServerCard = ({
  server,
  ping,
  pinging,
  canEdit,
  onChanged,
}: {
  server: SmtpServer;
  ping?: PingResult;
  pinging: boolean;
  canEdit: boolean;
  onChanged: () => void;
}) => {
  const post = usePost();
  const [form, setForm] = useState<SmtpServer>({ ...server, password: '' });
  const [busy, setBusy] = useState<'save' | 'test' | 'delete' | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const key = server.key || 'main';
  const id = testId('smtp-server', key);
  const base = `/v1/interface/smtp/servers/${server.key}/`;

  const test = () => {
    setBusy('test');
    setResult(null);
    const url = server.main ? '/v1/interface/smtp/test/' : `${base}test/`;
    post(
      url,
      server.main ? {} : { ...form },
      null,
      (response) => {
        setResult((response?.data?.test || {}) as TestResult);
        setBusy(null);
      },
      () => setBusy(null),
    );
  };
  const save = () => {
    setBusy('save');
    post(base, { ...server, ...form }, `SMTP server ${server.label} saved.`, () => {
      setBusy(null);
      onChanged();
    }, () => setBusy(null));
  };
  const remove = () => {
    setBusy('delete');
    post(`${base}delete/`, {}, `SMTP server ${server.label} deleted.`, () => {
      setBusy(null);
      setConfirmDelete(false);
      onChanged();
    }, () => setBusy(null));
  };

  const title = (
    <span className="d-inline-flex align-items-center gap-2">
      <PingIcon result={server.server ? ping : undefined} pinging={pinging && Boolean(server.server)} testKey={key} />
      <span className="fw-bold">{server.label}</span>
      <span className="text-muted small">
        {server.server ? `${server.server}:${server.port ?? 587}` : 'no server'}
      </span>
    </span>
  );
  const actions = (
    <span className="d-inline-flex gap-1 align-items-center">
      {server.default && <Badge bg="primary" data-testid={childTestId(id, 'default')}>Default</Badge>}
      {server.projects > 0 && <Badge bg="secondary">{server.projects} projects</Badge>}
      {server.users > 0 && <Badge bg="secondary">{server.users} users</Badge>}
    </span>
  );

  return (
    <FoldPanel testId={id} title={title} actions={actions}>
      {server.main ? (
        <p className="small text-muted mb-0">
          Sender <span className="fw-bold">{server.sender || '–'}</span>, login{' '}
          <span className="fw-bold">{server.username || '–'}</span>. Edited in the
          SMTP Server panel above.
        </p>
      ) : (
        <>
          {(server.company || server.domain) && (
            <p className="small text-muted">
              <span className="fw-bold">{server.company || server.label}</span>
              {server.domain ? ` · ${server.domain}` : ''}
            </p>
          )}
          <Row className="g-3">
            {OWNER_FIELDS.map((field) => (
              <Col md={field.md} key={field.key}>
                <Form.Label className="small text-muted">{field.label}</Form.Label>
                <Form.Control
                  size="sm"
                  type={field.type ?? 'text'}
                  placeholder={field.key === 'password' ? (server.password ? PASSWORD_MASK : '') : field.placeholder}
                  value={String(form[field.key] ?? '')}
                  onChange={(event) => setForm((prev) => ({ ...prev, [field.key]: event.target.value }))}
                  data-testid={childTestId(id, field.key)}
                  disabled={!canEdit}
                />
              </Col>
            ))}
          </Row>
        </>
      )}
      <div className="d-flex gap-2 align-items-center mt-3 flex-wrap">
        {canEdit && !server.main && (
          <Button size="sm" variant="primary" onClick={save} disabled={busy !== null} data-testid={childTestId(id, 'save')}>
            {busy === 'save' ? 'Saving…' : 'Save'}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={test}
          disabled={busy !== null}
          title="Connects to the server, checks TLS and login. No mail is sent."
          data-testid={childTestId(id, 'test')}
        >
          {busy === 'test' ? (
            <>
              <Spinner size="sm" animation="border" className="me-1" />
              Testing…
            </>
          ) : (
            'Test connection'
          )}
        </Button>
        {canEdit && !server.main && (
          <DeleteIconButton
            label={`Delete SMTP server ${server.label}`}
            onClick={() => setConfirmDelete(true)}
            disabled={busy !== null}
            testId={childTestId(id, 'delete')}
          />
        )}
      </div>
      <TestFeedback result={result} testId={childTestId(id, 'test-result') as string} />
      <ConfirmDialog
        testId={childTestId(id, 'delete-dialog')}
        show={confirmDelete}
        title={`Delete SMTP server ${server.label}?`}
        message={
          <>
            Its <span className="fw-bold">{server.projects}</span> project and{' '}
            <span className="fw-bold">{server.users}</span> user assignments go too –
            those mails are then sent by the default server.
          </>
        }
        confirmLabel="Delete"
        cancelLabel="Cancel"
        confirming={busy === 'delete'}
        onConfirm={remove}
        onCancel={() => setConfirmDelete(false)}
      />
    </FoldPanel>
  );
};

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
  const post = usePost();
  const [kind, setKind] = useState<'project' | 'user'>('project');
  const [target, setTarget] = useState('');
  const owners = servers.filter((server) => !server.main);
  const [server, setServer] = useState('');
  const chosen = server || owners[0]?.key || '';

  const assign = (rowKind: 'project' | 'user', key: string, owner: string, message: string) =>
    post(
      '/v1/interface/smtp/routing/',
      { [rowKind === 'project' ? 'projects' : 'users']: { [key]: owner } },
      message,
      () => onChanged(),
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
  const post = usePost();
  const [key, setKey] = useState('');
  const valid = KEY_PATTERN.test(key) && !existing.includes(key);
  return (
    <div className="d-flex flex-wrap gap-2 align-items-center mt-3" data-testid="smtp-server-add">
      <Form.Control size="sm" className="smtp-assign-target" value={key} placeholder="new-server-key"
        onChange={(event) => setKey(event.target.value.toLowerCase())} data-testid="smtp-server-add-key" />
      <Button size="sm" variant="outline-primary" disabled={!valid}
        onClick={() => post(`/v1/interface/smtp/servers/${key}/`, {}, `SMTP server ${key} added.`, () => {
          setKey('');
          onAdded();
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
  const post = usePost();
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
                post('/v1/interface/smtp/routing/', { default: event.target.value }, 'Default SMTP server changed.', () =>
                  setRevision((value) => value + 1),
                )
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
