import { Badge, Button, Col, Form, Row, Spinner } from 'react-bootstrap';
import { CheckCircleFill, DashCircle, XCircleFill } from 'react-bootstrap-icons';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import DeleteIconButton from '../components/ui/kit/DeleteIconButton';
import FoldPanel from '../components/ui/kit/FoldPanel';
import { childTestId, repeatedTestId, testId } from '../testIds';
import { PASSWORD_MASK, TestFeedback } from './interfaceParts';
import type { PingResult, SmtpServer } from './smtpServers';
import { type SmtpServerCardState, useSmtpServerCard } from './useSmtpServerCard';

const OWNER_FIELDS: { key: keyof SmtpServer; label: string; md: number; type?: string; placeholder?: string }[] = [
  { key: 'sender_name', label: 'Sender name', md: 4, placeholder: 'Your monitoring portal' },
  { key: 'sender', label: 'Sender address', md: 4, placeholder: 'noreply@progeo.com' },
  { key: 'reply_to', label: 'Reply-To', md: 4 },
  { key: 'server', label: 'Server', md: 5, placeholder: 'smtp.progeo.com' },
  { key: 'port', label: 'Port', md: 2, type: 'number' },
  { key: 'username', label: 'Username', md: 3 },
  { key: 'password', label: 'Password', md: 2, type: 'password' },
];

type OwnerField = (typeof OWNER_FIELDS)[number];

/** A field's placeholder - the password's says whether one is stored. */
const placeholderOf = (field: OwnerField, server: SmtpServer) => {
  if (field.key !== 'password') {
    return field.placeholder;
  }
  return server.password ? PASSWORD_MASK : '';
};

/**
 * The result of the automatic reachability check of a server (TCP connect +
 * SMTP greeting, GET /v1/interface/smtp/ping/): green check, red cross with
 * the error as hover text, a spinner while it runs.
 */
const PingIcon = ({ result, pinging, testKey }: { result?: PingResult; pinging: boolean; testKey: string }) => {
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

/** The card's title: reachability (only with a server), name and host:port. */
const CardTitle = ({ server, ping, pinging, testKey }: {
  server: SmtpServer;
  ping?: PingResult;
  pinging: boolean;
  testKey: string;
}) => (
  <span className="d-inline-flex align-items-center gap-2">
    <PingIcon result={server.server ? ping : undefined} pinging={pinging && Boolean(server.server)} testKey={testKey} />
    <span className="fw-bold">{server.label}</span>
    <span className="text-muted small">
      {server.server ? `${server.server}:${server.port ?? 587}` : 'no server'}
    </span>
  </span>
);

/** Default, and how many projects and users the server sends for. */
const CardBadges = ({ server, id }: { server: SmtpServer; id: string }) => (
  <span className="d-inline-flex gap-1 align-items-center">
    {server.default && <Badge bg="primary" data-testid={childTestId(id, 'default')}>Default</Badge>}
    {server.projects > 0 && <Badge bg="secondary">{server.projects} projects</Badge>}
    {server.users > 0 && <Badge bg="secondary">{server.users} users</Badge>}
  </span>
);

/** The main config: only its sender and login - it is edited in the SMTP Server panel. */
const MainServerSummary = ({ server }: { server: SmtpServer }) => (
  <p className="small text-muted mb-0">
    Sender <span className="fw-bold">{server.sender || '–'}</span>, login{' '}
    <span className="fw-bold">{server.username || '–'}</span>. Edited in the
    SMTP Server panel above.
  </p>
);

/** An owner's server: its company / domain and the login fields. */
const OwnerServerForm = ({ server, card, id, canEdit }: {
  server: SmtpServer;
  card: SmtpServerCardState;
  id: string;
  canEdit: boolean;
}) => (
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
            placeholder={placeholderOf(field, server)}
            value={String(card.form[field.key] ?? '')}
            onChange={(event) => card.setForm((prev) => ({ ...prev, [field.key]: event.target.value }))}
            data-testid={childTestId(id, field.key)}
            disabled={!canEdit}
          />
        </Col>
      ))}
    </Row>
  </>
);

/** Save and delete (owner servers, editors) around "Test connection". */
const CardButtons = ({ server, card, id, canEdit }: {
  server: SmtpServer;
  card: SmtpServerCardState;
  id: string;
  canEdit: boolean;
}) => {
  const { busy } = card;
  const editable = canEdit && !server.main;
  return (
    <div className="d-flex gap-2 align-items-center mt-3 flex-wrap">
      {editable && (
        <Button size="sm" variant="primary" onClick={card.save} disabled={busy !== null} data-testid={childTestId(id, 'save')}>
          {busy === 'save' ? 'Saving…' : 'Save'}
        </Button>
      )}
      <Button
        size="sm"
        variant="outline-secondary"
        onClick={card.test}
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
      {editable && (
        <DeleteIconButton
          label={`Delete SMTP server ${server.label}`}
          onClick={() => card.setConfirmDelete(true)}
          disabled={busy !== null}
          testId={childTestId(id, 'delete')}
        />
      )}
    </div>
  );
};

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
  const card = useSmtpServerCard(server, onChanged);
  const key = server.key || 'main';
  const id = testId('smtp-server', key);

  return (
    <FoldPanel
      testId={id}
      title={<CardTitle server={server} ping={ping} pinging={pinging} testKey={key} />}
      actions={<CardBadges server={server} id={id} />}
    >
      {server.main ? (
        <MainServerSummary server={server} />
      ) : (
        <OwnerServerForm server={server} card={card} id={id} canEdit={canEdit} />
      )}
      <CardButtons server={server} card={card} id={id} canEdit={canEdit} />
      <TestFeedback result={card.result} testId={childTestId(id, 'test-result')} compact />
      <ConfirmDialog
        testId={childTestId(id, 'delete-dialog')}
        show={card.confirmDelete}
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
        confirming={card.busy === 'delete'}
        onConfirm={card.remove}
        onCancel={() => card.setConfirmDelete(false)}
      />
    </FoldPanel>
  );
};

export default SmtpServerCard;
