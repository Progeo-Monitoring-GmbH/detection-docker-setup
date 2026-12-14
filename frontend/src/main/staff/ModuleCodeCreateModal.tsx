import { useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import { Printer } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { apiError } from '../manusensor/manusensorApi';
import {
  type CodeCandidate,
  type CreatedCode,
  MODULE_CODES_URL,
  normalizeModuleId,
} from '../manusensor/moduleAccess';
import {
  FactorySensorModal,
  FactorySensorModalError,
  FactorySensorModalFooter,
} from './FactorySensorModalFrame';

const PRINT_CSS = `
figure { margin: 0; text-align: center; font-family: sans-serif; }
img { width: 60mm; height: 60mm; image-rendering: pixelated; }
figcaption { font-size: 14pt; font-weight: bold; }
`;

/** A window with nothing but the QR code and its module - for the sticker. */
const printCode = (code: CreatedCode, caption: string) => {
  const win = window.open('', '_blank', 'width=420,height=520');
  if (!win) {
    return;
  }
  const doc = win.document;
  doc.title = `${code.modul} - QR`;
  // Its own document: the app's stylesheets don't reach it.
  const style = doc.createElement('style');
  style.textContent = PRINT_CSS;
  doc.head.append(style);
  // DOM nodes, not markup: the names are data.
  const figure = doc.createElement('figure');
  const image = doc.createElement('img');
  image.src = code.qr;
  const label = doc.createElement('figcaption');
  label.textContent = caption;
  figure.append(image, label);
  doc.body.append(figure);
  image.onload = () => win.print();
};

type Props = {
  candidates: CodeCandidate[];
  onHide: () => void;
  /** A code was made - the list is out of date. */
  onCreated: () => void;
};

/**
 * "Neuer QR-Code": a module and the account it logs in - then the code,
 * shown this once (only its hash is kept), to print onto the module.
 */
const ModuleCodeCreateModal = ({ candidates, onHide, onCreated }: Props) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const [modul, setModul] = useState('');
  const [user, setUser] = useState('');
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedCode | null>(null);
  const moduleId = normalizeModuleId(modul);

  const submit = () => {
    setSaving(true);
    setError(null);
    void axiosConfig.perform_post(
      auth,
      MODULE_CODES_URL,
      { modul: moduleId, benutzer: Number(user), bezeichnung: label },
      (response: { data: CreatedCode }) => {
        setSaving(false);
        setCreated(response.data);
        onCreated();
      },
      (err: unknown) => {
        setSaving(false);
        setError(apiError(err)?.meldung ?? t('mq_create_failed'));
      },
    );
  };

  if (created) {
    const caption = created.bezeichnung ? `${created.modul} · ${created.bezeichnung}` : created.modul;
    return (
      <FactorySensorModal
        title={t('mq_created_title', { modul: created.modul })}
        testId="module-code-created"
        onHide={onHide}
        footer={
          <Modal.Footer>
            <Button variant="outline-secondary" onClick={onHide}>
              {t('mq_close')}
            </Button>
            <Button variant="primary" onClick={() => printCode(created, caption)} data-testid="module-code-print">
              <Printer className="me-2" aria-hidden />
              {t('mq_print')}
            </Button>
          </Modal.Footer>
        }
      >
        <div className="mq-created">
          <img src={created.qr} alt={t('mq_qr_alt', { modul: created.modul })} className="mq-qr" />
          <p>
            {t('mq_created_for')} <strong>{created.benutzer ?? created.login}</strong>
            {' · '}
            <strong>{created.modul}</strong>
          </p>
          <p className="mq-url" data-testid="module-code-url">
            {created.url}
          </p>
          <p className="staff-insights-subtitle">{t('mq_created_once')}</p>
        </div>
      </FactorySensorModal>
    );
  }

  return (
    <FactorySensorModal
      title={t('mq_create_title')}
      testId="module-code-create"
      onHide={onHide}
      footer={
        <FactorySensorModalFooter
          onHide={onHide}
          onSubmit={submit}
          disabled={saving || !moduleId || !user}
          saving={saving}
          label={t('mq_create_submit')}
          testId="module-code-create-submit"
        />
      }
    >
      <Form className="fs-form" onSubmit={(event) => event.preventDefault()}>
        <Form.Group>
          <Form.Label>{t('mq_field_module')}</Form.Label>
          <Form.Control
            value={modul}
            onChange={(event) => setModul(event.target.value)}
            placeholder="A1B2C3"
            isInvalid={modul.trim() !== '' && !moduleId}
            data-testid="module-code-module"
          />
          <Form.Text>{t('mq_field_module_hint')}</Form.Text>
        </Form.Group>
        <Form.Group>
          <Form.Label>{t('mq_field_user')}</Form.Label>
          <Form.Select value={user} onChange={(event) => setUser(event.target.value)} data-testid="module-code-user">
            <option value="">{t('mq_field_user_choose')}</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name && candidate.name !== candidate.login
                  ? `${candidate.name} (${candidate.login})`
                  : candidate.login}
              </option>
            ))}
          </Form.Select>
          <Form.Text>{t('mq_field_user_hint')}</Form.Text>
        </Form.Group>
        <Form.Group>
          <Form.Label>{t('mq_field_label')}</Form.Label>
          <Form.Control
            value={label}
            maxLength={100}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={t('mq_field_label_placeholder')}
            data-testid="module-code-label"
          />
        </Form.Group>
      </Form>
      {error && <FactorySensorModalError testId="module-code-create-error">{error}</FactorySensorModalError>}
    </FactorySensorModal>
  );
};

export default ModuleCodeCreateModal;
