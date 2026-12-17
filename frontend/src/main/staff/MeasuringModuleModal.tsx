import { useState } from 'react';
import { Form } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { apiError } from '../manusensor/manusensorApi';
import { normalizeModuleId } from '../manusensor/moduleAccess';
import {
  FactorySensorModal,
  FactorySensorModalError,
  FactorySensorModalFooter,
} from './FactorySensorModalFrame';
import ModuleHistory from './ModuleHistory';
import {
  MEASURING_MODULES_URL,
  MODULE_USES,
  type MeasuringModule,
  type ModuleFields,
  type ModuleUse,
  measuringModuleUrl,
} from './measuringModules';

type Props = {
  /** The module to edit - null: add one. */
  module: MeasuringModule | null;
  onHide: () => void;
  /** Saved - the list is out of date. */
  onSaved: () => void;
};

/**
 * Add a measuring module before its first use, or complete / retire one the
 * backend registered by itself: name, hardware, use, notes. Its ID is never
 * changed (it is the module's MAC).
 */
const MeasuringModuleModal = ({ module, onHide, onSaved }: Props) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const [modul, setModul] = useState('');
  const [fields, setFields] = useState<ModuleFields>({
    name: module?.name ?? '',
    hardware: module?.hardware ?? '',
    einsatz: module?.einsatz ?? '',
    notizen: module?.notizen ?? '',
  });
  const [retired, setRetired] = useState(!!module?.ausgemustert_am);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const moduleId = module ? module.modul : normalizeModuleId(modul);
  const set = (key: keyof ModuleFields) => (value: string) => setFields((old) => ({ ...old, [key]: value }));

  const submit = () => {
    setSaving(true);
    setError(null);
    const done = () => {
      setSaving(false);
      onSaved();
    };
    const failed = (err: unknown) => {
      setSaving(false);
      setError(apiError(err)?.meldung ?? t('mm_save_failed'));
    };
    if (module) {
      void axiosConfig.perform_patch(auth, measuringModuleUrl(module.modul), { ...fields, ausgemustert: retired }, done, failed);
    } else {
      void axiosConfig.perform_post(auth, MEASURING_MODULES_URL, { modul: moduleId, ...fields }, done, failed);
    }
  };

  return (
    <FactorySensorModal
      title={module ? t('mm_edit_title', { modul: module.modul }) : t('mm_create_title')}
      testId="measuring-module-modal"
      onHide={onHide}
      footer={
        <FactorySensorModalFooter
          onHide={onHide}
          onSubmit={submit}
          disabled={saving || !moduleId}
          saving={saving}
          label={module ? t('mm_save') : t('mm_create_submit')}
          testId="measuring-module-submit"
        />
      }
    >
      <Form className="fs-form" onSubmit={(event) => event.preventDefault()}>
        {!module && (
          <Form.Group>
            <Form.Label>{t('mq_field_module')}</Form.Label>
            <Form.Control
              value={modul}
              onChange={(event) => setModul(event.target.value)}
              placeholder="A1B2C3"
              isInvalid={modul.trim() !== '' && !moduleId}
              data-testid="measuring-module-id"
            />
            <Form.Text>{t('mm_field_module_hint')}</Form.Text>
          </Form.Group>
        )}
        <Form.Group>
          <Form.Label>{t('mm_field_name')}</Form.Label>
          <Form.Control
            value={fields.name}
            maxLength={100}
            onChange={(event) => set('name')(event.target.value)}
            placeholder={t('mm_field_name_placeholder')}
            data-testid="measuring-module-name"
          />
        </Form.Group>
        <Form.Group>
          <Form.Label>{t('mm_field_hardware')}</Form.Label>
          <Form.Control
            value={fields.hardware}
            maxLength={64}
            onChange={(event) => set('hardware')(event.target.value)}
            placeholder="XIAO nRF52840"
            data-testid="measuring-module-hardware"
          />
        </Form.Group>
        <Form.Group>
          <Form.Label>{t('mm_field_use')}</Form.Label>
          <Form.Select
            value={fields.einsatz}
            onChange={(event) => set('einsatz')(event.target.value as ModuleUse)}
            data-testid="measuring-module-use"
          >
            <option value="">{t('mm_use_none')}</option>
            {MODULE_USES.map((use) => (
              <option key={use} value={use}>
                {t(`mm_use_${use}`)}
              </option>
            ))}
          </Form.Select>
        </Form.Group>
        <Form.Group className="mm-form-wide">
          <Form.Label>{t('mm_field_notes')}</Form.Label>
          <Form.Control
            as="textarea"
            rows={3}
            value={fields.notizen}
            maxLength={2000}
            onChange={(event) => set('notizen')(event.target.value)}
            data-testid="measuring-module-notes"
          />
        </Form.Group>
        {module && (
          <Form.Group className="mm-form-wide">
            <Form.Check
              type="switch"
              id="measuring-module-retired"
              checked={retired}
              onChange={(event) => setRetired(event.target.checked)}
              label={t('mm_field_retired')}
              data-testid="measuring-module-retired"
            />
            <Form.Text>{t('mm_field_retired_hint')}</Form.Text>
          </Form.Group>
        )}
      </Form>
      {error && <FactorySensorModalError testId="measuring-module-error">{error}</FactorySensorModalError>}
      {module && <ModuleHistory modul={module.modul} />}
    </FactorySensorModal>
  );
};

export default MeasuringModuleModal;
