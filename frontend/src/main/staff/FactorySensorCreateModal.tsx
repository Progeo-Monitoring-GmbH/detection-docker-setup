import { useTranslation } from 'react-i18next';
import {
  CreateErrorAlert,
  CsvSensorForm,
  ModeTabs,
  SingleSensorForm,
} from './FactorySensorCreateParts';
import type { Draft, Field } from './factorySensorDraft';
import {
  FactorySensorModal,
  FactorySensorModalFooter,
} from './FactorySensorModalFrame';
import { useFactorySensorForm } from './useCreateFactorySensors';
import './FactorySensorsView.css';

type Props = {
  /** Project and sensor to start with (from a measurement without factory values). */
  prefill?: Partial<Pick<Draft, 'projekt' | 'sensor'>>;
  onHide: () => void;
  onCreated: () => void;
};

/**
 * Creates factory values (R_Werk) of dm sensors through the factory app's
 * endpoint (POST /v1/werk/sensoren/, all or none): one in a form, or many
 * pasted in the import command's CSV format. A refused row/field is marked.
 */
const FactorySensorCreateModal = ({ prefill, onHide, onCreated }: Props) => {
  const { t } = useTranslation();
  const form = useFactorySensorForm(prefill, onCreated);
  const { mode, parsed, error } = form;

  return (
    <FactorySensorModal
      title={t('fs_create_title')}
      testId="factory-sensor-create"
      onHide={onHide}
      footer={
        <FactorySensorModalFooter
          onHide={onHide}
          onSubmit={form.send}
          disabled={!form.canSend}
          saving={form.saving}
          label={
            mode === 'csv' && parsed.rows.length > 1
              ? t('fs_create_many', { count: parsed.rows.length })
              : t('fs_create')
          }
          testId="factory-sensor-create-submit"
        />
      }
    >
      <ModeTabs mode={mode} onSelect={form.selectMode} />
      {mode === 'single' ? (
        <SingleSensorForm
          draft={form.draft}
          invalid={form.fieldError}
          onChange={form.change}
        />
      ) : (
        <CsvSensorForm
          csv={form.csv}
          onChange={form.changeCsv}
          parsed={parsed}
          errorIndex={error?.index}
        />
      )}
      {error && !form.invalid(error.field as Field) && (
        <CreateErrorAlert
          error={error}
          csvLines={mode === 'csv' ? parsed.lines : null}
        />
      )}
    </FactorySensorModal>
  );
};

export default FactorySensorCreateModal;
