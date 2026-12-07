import { useState, type ReactNode } from 'react';
import { Button, Col, Form, Row, Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import usePermissions from '../../hooks/usePermissions';
import { errorReason, showErrorBar, showRequestError } from '../components/ui/Snackbar.jsx';
import FoldPanel from '../components/ui/kit/FoldPanel';
import { useMutation } from '../hooks/useMutation';
import { useRequest } from '../hooks/useRequest';
import { childTestId } from '../testIds';
import { BusyLabel, PASSWORD_MASK, TestFeedback, type TestResult } from './interfaceParts';
import './LocationInterfaceTab.css';

/** One input of a card - its test id is "<card>-<key>". */
export type ConfigField = {
  key: string;
  label: string;
  /** Bootstrap columns of 12. */
  md: number;
  placeholder?: string;
  /** Masked by the backend; empty/unchanged keeps the stored value. */
  secret?: boolean;
  /** A number input, showing `fallback` while unset; `asNumber` stores a
   * number instead of the typed text. */
  number?: { fallback: number; asNumber?: boolean };
};

/** "Test connection": checks the (possibly unsaved) values, sends nothing. */
type ConnectionTest = {
  mode: 'connection';
  /** The button's tooltip: what the test does. */
  hint: string;
};

/** A real test message to a recipient typed in - needs the edit permission. */
type SendTest = {
  mode: 'send';
  heading: string;
  button: string;
  /** The button's tooltip. */
  hint: string;
  note: string;
  placeholder: string;
  /** The snackbar when no recipient was typed. */
  missing: string;
  inputType?: 'tel';
  /** WhatsApp: the recipient language the test template goes out in. */
  languages?: boolean;
};

export type InterfaceCardSpec = {
  /** /v1/interface/<kind>/ and /v1/interface/<kind>/test/ */
  kind: string;
  /** In the snackbars, the save button and the loading line ("SMTP"). */
  label: string;
  /** The panel's title. */
  title: string;
  testId: string;
  /** The permission to save - and to send a test message. */
  editPermission: string;
  description: ReactNode;
  fields: ConfigField[];
  test: ConnectionTest | SendTest;
  /** Panels of its own between the form and the test (Signal link, WhatsApp webhook). */
  extra?: (canEdit: boolean) => ReactNode;
};

type ConfigValues = Record<string, string | number | undefined>;

/**
 * Load/save/test plumbing of a card: GET/POST /v1/interface/<kind>/ and POST
 * /v1/interface/<kind>/test/ with the (possibly unsaved) form values.
 */
const useInterfaceConfig = (kind: string, label: string) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [form, setForm] = useState<ConfigValues>({});
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const saving = useMutation();
  const testing = useMutation();

  // Every answer (also the reload after saving) resets the form to it.
  const {
    data: config,
    loading,
    reload,
  } = useRequest<ConfigValues>(`/v1/interface/${kind}/`, {
    auth,
    transform: (body) => (body?.config || {}) as ConfigValues,
    onSuccess: (stored) => setForm({ ...stored }),
    onError: (error) => showRequestError(enqueueSnackbar, `Could not load ${label} config`, error),
  });

  const save = () =>
    void saving.run(
      `/v1/interface/${kind}/`,
      { ...form },
      {
        success: `${label} config saved.`,
        failure: `Could not save ${label} config`,
        onSuccess: () => void reload(),
      },
    );

  // Sends the unsaved form values so a test can validate them before saving.
  const runTest = (extra: Record<string, unknown> = {}) => {
    setTestResult(null);
    void testing.run(
      `/v1/interface/${kind}/test/`,
      { ...extra, ...form },
      {
        onSuccess: (response) => setTestResult((response?.data?.test || {}) as TestResult),
        onError: (error) => setTestResult({ ok: false, steps: [], error: `Request failed: ${errorReason(error)}` }),
      },
    );
  };

  return {
    config,
    form,
    setForm,
    loading,
    saving: saving.busy,
    save,
    testing: testing.busy,
    testResult,
    setTestResult,
    runTest,
  };
};

const ReadOnlyHint = ({ permission, action, testId }: { permission: string; action: string; testId?: string }) => (
  <span className="small text-muted" data-testid={testId}>
    Nur ansehen – {action} fehlt <code>{permission}</code>.
  </span>
);

/** The card's inputs, one column each. */
const ConfigFields = ({
  spec,
  config,
  form,
  setForm,
  disabled,
}: {
  spec: InterfaceCardSpec;
  config: ConfigValues | null | undefined;
  form: ConfigValues;
  setForm: (update: (previous: ConfigValues) => ConfigValues) => void;
  disabled: boolean;
}) => (
  <Row className="g-3">
    {spec.fields.map((field) => {
      const { number } = field;
      const secretPlaceholder = config?.[field.key] ? PASSWORD_MASK : '';
      return (
        <Col md={field.md} key={field.key}>
          <Form.Label className="small text-muted">{field.label}</Form.Label>
          <Form.Control
            size="sm"
            type={field.secret ? 'password' : number ? 'number' : 'text'}
            placeholder={field.secret ? secretPlaceholder : field.placeholder}
            value={form[field.key] ?? number?.fallback ?? ''}
            onChange={(event) => {
              const { value } = event.target;
              setForm((previous) => ({ ...previous, [field.key]: number?.asNumber ? Number(value) : value }));
            }}
            data-testid={childTestId(spec.testId, field.key)}
            disabled={disabled}
          />
        </Col>
      );
    })}
  </Row>
);

/** The box of a real test message: the recipient (WhatsApp: its language too) and the send button. */
const SendTestBox = ({
  spec,
  test,
  busy,
  sending,
  onSend,
  onEdit,
}: {
  spec: InterfaceCardSpec;
  test: SendTest;
  /** Saving or sending. */
  busy: boolean;
  sending: boolean;
  onSend: (body: Record<string, unknown>) => void;
  /** The recipient changed: the last result no longer belongs to it. */
  onEdit: () => void;
}) => {
  const { enqueueSnackbar } = useSnackbar();
  const [to, setTo] = useState('');
  const [language, setLanguage] = useState('de');

  const send = () => {
    if (!to.trim()) {
      showErrorBar(enqueueSnackbar, test.missing);
      return;
    }
    onSend(test.languages ? { to: to.trim(), language } : { to: to.trim() });
  };

  return (
    <div className="mt-3 p-3 border rounded bg-light" data-testid={childTestId(spec.testId, 'test-send')}>
      <div className="small fw-semibold mb-2">{test.heading}</div>
      <div className="d-flex flex-wrap align-items-end gap-2">
        <Form.Control
          size="sm"
          className="interface-test-to"
          data-testid={childTestId(spec.testId, 'test-to')}
          type={test.inputType}
          placeholder={test.placeholder}
          value={to}
          onChange={(event) => {
            setTo(event.target.value);
            onEdit();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              send();
            }
          }}
        />
        {test.languages && (
          <Form.Select
            size="sm"
            className="interface-test-language"
            aria-label="Template language of the test message"
            value={language}
            onChange={(event) => {
              setLanguage(event.target.value);
              onEdit();
            }}
            data-testid={childTestId(spec.testId, 'test-language')}
          >
            <option value="de">Deutsch</option>
            <option value="en">English</option>
            <option value="nl">Nederlands</option>
          </Form.Select>
        )}
        <Button
          size="sm"
          variant="success"
          onClick={send}
          disabled={busy || !to.trim()}
          title={test.hint}
          data-testid={childTestId(spec.testId, 'test-button')}
        >
          <BusyLabel busy={sending} busyText="Sending…">
            {test.button}
          </BusyLabel>
        </Button>
      </div>
      <div className="small text-muted mt-1">{test.note}</div>
    </div>
  );
};

/** The card's content - mounted (and so loaded) when its panel is first unfolded. */
const ConfigCardBody = ({ spec }: { spec: InterfaceCardSpec }) => {
  const { hasPermission } = usePermissions();
  const canEdit = hasPermission(spec.editPermission);
  const { test } = spec;
  const { config, form, setForm, loading, saving, save, testing, testResult, setTestResult, runTest } =
    useInterfaceConfig(spec.kind, spec.label);

  if (loading) {
    return (
      <div className="d-flex gap-2 text-muted small" data-testid={childTestId(spec.testId, 'loading')}>
        <Spinner size="sm" animation="border" /> Loading {spec.label} config…
      </div>
    );
  }

  return (
    <>
      <p className="text-muted small">{spec.description}</p>
      <ConfigFields spec={spec} config={config} form={form} setForm={setForm} disabled={!canEdit} />
      <div className="d-flex gap-2 align-items-center mt-3 flex-wrap">
        {canEdit && (
          <Button
            size="sm"
            variant="primary"
            onClick={save}
            disabled={saving || testing}
            data-testid={childTestId(spec.testId, 'save')}
          >
            {saving ? 'Saving…' : `Save ${spec.label} config`}
          </Button>
        )}
        {test.mode === 'connection' && (
          <Button
            size="sm"
            variant="outline-secondary"
            onClick={() => runTest()}
            disabled={testing || saving}
            title={test.hint}
            data-testid={childTestId(spec.testId, 'test')}
          >
            <BusyLabel busy={testing} busyText="Testing…">
              Test connection
            </BusyLabel>
          </Button>
        )}
        {!canEdit && (
          <ReadOnlyHint
            permission={spec.editPermission}
            action={test.mode === 'send' ? 'zum Bearbeiten und zum Versenden' : 'zum Bearbeiten'}
            testId={childTestId(spec.testId, 'read-only')}
          />
        )}
      </div>
      {spec.extra?.(canEdit)}
      {test.mode === 'send' && canEdit && (
        <SendTestBox
          spec={spec}
          test={test}
          busy={saving || testing}
          sending={testing}
          onSend={runTest}
          onEdit={() => setTestResult(null)}
        />
      )}
      <TestFeedback result={testResult} testId={childTestId(spec.testId, 'test-result')} />
    </>
  );
};

/**
 * One interface of the Schnittstelle page, written as a table (its fields,
 * its test): a FoldPanel, folded at first - its config is only loaded when
 * the panel is unfolded.
 */
const InterfaceConfigCard = ({ spec }: { spec: InterfaceCardSpec }) => (
  <FoldPanel testId={spec.testId} title={spec.title} lazy>
    <ConfigCardBody spec={spec} />
  </FoldPanel>
);

export default InterfaceConfigCard;
