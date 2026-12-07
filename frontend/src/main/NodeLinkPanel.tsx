import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Col, Form, Row, Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import FoldPanel from '../components/ui/kit/FoldPanel';
import SearchableDataTable, { type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { useMutation } from '../hooks/useMutation';
import { useRequest } from '../hooks/useRequest';
import { staffFlags } from './access';
import { formatDate } from './dateFormat';
import { BusyLabel } from './interfaceParts';

/** One object a sync run could not bring in step (helper/node_link.py). */
export type NodeSyncProblem = { kind: string; uid: string; name: string; code: string; reason: string };

/** The last sync run - its counts, or why it failed. */
export type NodeSyncRun = {
  ok: boolean;
  at?: string;
  trigger?: string;
  pulled?: number;
  pushed?: number;
  conflicts?: number;
  removed?: number;
  measurements?: number;
  problems?: NodeSyncProblem[];
  code?: string;
  error?: string;
};

/** GET /v1/node/link/: this node server's link to its root server. */
export type NodeLinkStatus = {
  is_node_server: boolean;
  root_server: string;
  linked: boolean;
  can_register: boolean;
  locations: number;
  account_name: string | null;
  registered_at: string | null;
  last_sync: NodeSyncRun | null;
};

type ProblemRow = NodeSyncProblem & { id: string };

const FAILURE = 'Request failed';

const KIND_LABELS: Record<string, string> = {
  location: 'Project',
  lageplan: 'Site plan',
  device: 'Device',
  point: 'Measure point',
};

const TRIGGER_LABELS: Record<string, string> = {
  hourly: 'hourly run',
  change: 'after a change',
  manual: 'started here',
  register: 'registration',
};

/** Why a node that is not registered cannot register (yet). */
const Blocked = ({ status }: { status: NodeLinkStatus }) => (
  <Alert variant="warning" className="small mb-0" data-testid="node-link-blocked">
    {status.root_server ? (
      <>
        This node already has <span className="fw-bold">{status.locations}</span>{' '}
        {status.locations === 1 ? 'project' : 'projects'} – only an empty node can register with a root
        server.
      </>
    ) : (
      <>
        No root server is configured: set <code>PROGEO_CONFIG_HAS_ROOT_SERVER</code> in{' '}
        <code>django.env</code> and restart the backend.
      </>
    )}
  </Alert>
);

/** Token + account name: registers the node, the root creates the account. */
const RegisterForm = ({ status, onRegistered }: { status: NodeLinkStatus; onRegistered: (next: NodeLinkStatus) => void }) => {
  const { run, busy } = useMutation();
  const [token, setToken] = useState('');
  const [accountName, setAccountName] = useState('');
  const ready = token.trim() !== '' && accountName.trim() !== '';

  const register = () =>
    void run<NodeLinkStatus>(
      '/v1/node/link/register/',
      { token: token.trim(), account_name: accountName.trim() },
      {
        success: `Registered with ${status.root_server}.`,
        failure: 'Registration failed',
        onSuccess: (response) => onRegistered(response.data),
      },
    );

  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) {
          register();
        }
      }}
      data-testid="node-link-register"
    >
      <p className="small text-muted">
        Registers this node with <span className="fw-bold">{status.root_server}</span>: the root server creates a
        new account with the name given here, and from then on both keep its projects, devices, measure points
        and site plans in step – this node also sends its measurements. The one-time registration token comes
        from ProGeo (<code>manage.py node_servers --create</code> on the root server); the account&apos;s
        users are assigned there.
      </p>
      <Row className="g-3">
        <Col md={6}>
          <Form.Label className="small text-muted" htmlFor="node-link-token">Registration token</Form.Label>
          <Form.Control
            id="node-link-token"
            size="sm"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            data-testid="node-link-token"
          />
        </Col>
        <Col md={6}>
          <Form.Label className="small text-muted" htmlFor="node-link-account">Account name</Form.Label>
          <Form.Control
            id="node-link-account"
            size="sm"
            maxLength={100}
            placeholder="Name of the customer / site"
            value={accountName}
            onChange={(event) => setAccountName(event.target.value)}
            data-testid="node-link-account"
          />
        </Col>
      </Row>
      <Button type="submit" size="sm" variant="primary" className="mt-3" disabled={!ready || busy} data-testid="node-link-register-button">
        <BusyLabel busy={busy} busyText="Registering…">Register</BusyLabel>
      </Button>
    </Form>
  );
};

/** The last run in one line, and what it could not bring in step. */
const LastRun = ({ run }: { run: NodeSyncRun | null }) => {
  // The same object can be listed twice (two things wrong with it).
  const problems = useMemo<ProblemRow[]>(
    () => (run?.problems ?? []).map((problem, index) => ({ ...problem, id: `${problem.kind}-${problem.uid}-${index}` })),
    [run],
  );
  const columns = useMemo<SearchableColumn<ProblemRow>[]>(
    () => [
      { id: 'kind', name: 'Type', selector: (row) => KIND_LABELS[row.kind] ?? row.kind, sortable: true, width: '140px' },
      { id: 'name', name: 'Name', selector: (row) => row.name || row.uid, sortable: true,
        cell: (row) => <span className="fw-bold">{row.name || row.uid}</span> },
      { id: 'reason', name: 'Problem', selector: (row) => row.reason, sortable: true, wrap: true, grow: 3 },
    ],
    [],
  );

  if (!run) {
    return <p className="small text-muted mb-0" data-testid="node-link-last-sync">No sync run yet.</p>;
  }
  return (
    <div data-testid="node-link-last-sync" data-state={run.ok ? 'ok' : 'failed'}>
      <p className="small mb-2">
        Last sync <span className="fw-bold">{formatDate(run.at, 'dateTimeSeconds')}</span>
        {run.trigger ? ` (${TRIGGER_LABELS[run.trigger] ?? run.trigger})` : ''}:{' '}
        {run.ok ? (
          <span data-testid="node-link-last-sync-counts">
            <span className="fw-bold">{run.pulled ?? 0}</span> taken from the root,{' '}
            <span className="fw-bold">{run.pushed ?? 0}</span> sent,{' '}
            <span className="fw-bold">{run.removed ?? 0}</span> removed,{' '}
            <span className="fw-bold">{run.measurements ?? 0}</span> measurements sent.
          </span>
        ) : (
          <span className="text-danger fw-bold" data-testid="node-link-last-sync-error">
            failed – {run.error || run.code || 'unknown error'}
          </span>
        )}
      </p>
      {problems.length > 0 && (
        <SearchableDataTable
          columns={columns}
          data={problems}
          keyField="id"
          defaultSortFieldId="kind"
          testId="node-link-problems"
          mobileColumns={['name', 'reason']}
          hideSearch
          dense
        />
      )}
    </div>
  );
};

/**
 * This node server's link to its root server (docs/specs/node_sync.md), on a
 * node server only (PROGEO_CONFIG_IS_NODE_SERVER) and for staff: while the
 * node is empty, the registration (token + the name of the account the root
 * creates); afterwards the account, the last sync run and "Sync now".
 */
const NodeLinkPanel = () => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { run, busy } = useMutation();
  const isStaff = staffFlags(auth?.user).isStaffOrSuperuser;
  const { data: status, setData, reload } = useRequest<NodeLinkStatus>(isStaff ? '/v1/node/link/' : null, {
    auth,
    onError: (error) => showRequestError(enqueueSnackbar, 'Could not load the root server link', error),
  });

  if (!status?.is_node_server) {
    return null;
  }

  const sync = () =>
    void run<NodeLinkStatus>('/v1/node/link/sync/', {}, {
      success: 'Synchronized with the root server.',
      failure: FAILURE,
      onSuccess: (response) => setData(response.data),
      // The failed run is the last run now.
      onError: () => void reload(),
    });

  return (
    <FoldPanel
      testId="interface-node-link"
      title="Root server"
      hint={
        status.linked
          ? `This node keeps the projects of its account in step with ${status.root_server}.`
          : 'This node server is not registered with a root server yet.'
      }
      actions={
        <Badge bg={status.linked ? 'success' : 'secondary'} data-testid="node-link-state">
          {status.linked ? 'Registered' : 'Not registered'}
        </Badge>
      }
      defaultOpen={!status.linked}
    >
      {!status.linked && (status.can_register ? <RegisterForm status={status} onRegistered={setData} /> : <Blocked status={status} />)}
      {status.linked && (
        <>
          <p className="small" data-testid="node-link-summary">
            Account <span className="fw-bold">{status.account_name || '–'}</span> on{' '}
            <span className="fw-bold">{status.root_server}</span>, registered{' '}
            <span className="fw-bold">{formatDate(status.registered_at)}</span>. Changes go to the root right
            away; what changed there is fetched every hour.
          </p>
          <LastRun run={status.last_sync} />
          <Button size="sm" variant="outline-primary" className="mt-3" onClick={sync} disabled={busy} data-testid="node-link-sync">
            {busy ? (
              <>
                <Spinner size="sm" animation="border" className="me-1" />
                Synchronizing…
              </>
            ) : (
              'Sync now'
            )}
          </Button>
        </>
      )}
    </FoldPanel>
  );
};

export default NodeLinkPanel;
