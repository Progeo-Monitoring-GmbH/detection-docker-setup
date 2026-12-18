import { Form } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { normalizeModuleId } from '../manusensor/moduleAccess';

/** The ID of a measuring module (its MAC, e.g. A1B2C3) - marked while it isn't one. */
const ModuleIdField = ({
  value,
  onChange,
  hint,
  testId,
}: {
  value: string;
  onChange: (value: string) => void;
  hint: string;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <Form.Group>
      <Form.Label>{t('mq_field_module')}</Form.Label>
      <Form.Control
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="A1B2C3"
        isInvalid={value.trim() !== '' && !normalizeModuleId(value)}
        data-testid={testId}
      />
      <Form.Text>{hint}</Form.Text>
    </Form.Group>
  );
};

export default ModuleIdField;
