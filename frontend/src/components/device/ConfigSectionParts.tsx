import { Form } from 'react-bootstrap';
import { Pencil, PlusLg, Trash } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { childTestId, repeatedTestId } from '../../testIds';
import type { ConfigSection, SectionField } from './ConfigSectionCards';

export const numberValid = (field: SectionField, value: string | boolean) => {
  if (field.kind !== 'number') {
    return true;
  }
  const number = Number(value);
  if (field.optional && String(value ?? '').trim() === '') {
    return true;
  }
  return (
    String(value).trim() !== '' &&
    Number.isInteger(number) &&
    (field.min == null || number >= field.min) &&
    (field.max == null || number <= field.max)
  );
};

type CardProps = {
  section: ConfigSection;
  disabled: boolean;
  testId: string;
  onEdit: (section: ConfigSection) => void;
};

/** One section's card: its values, a remove and an edit button. */
export const SectionCard = ({ section, disabled, testId, onEdit }: CardProps) => {
  const { t } = useTranslation();
  return (
    <section
      className={`config-section config-section--${section.tone}`}
      {...repeatedTestId(`${testId}-card`, section.name)}
    >
      <header className="config-section-head">
        <span className="config-section-name">{section.title ?? section.name}</span>
        {section.onRemove && (
          <button
            type="button"
            className="config-section-action"
            onClick={section.onRemove}
            disabled={disabled}
            title={t('provision_section_remove', { section: section.title ?? section.name })}
            aria-label={t('provision_section_remove', { section: section.title ?? section.name })}
            {...repeatedTestId(`${testId}-remove`, section.name)}
          >
            <Trash size={13} aria-hidden="true" />
          </button>
        )}
        {section.fields && section.fields.length > 0 && (
          <button
            type="button"
            className="config-section-action"
            onClick={() => onEdit(section)}
            disabled={disabled}
            title={t('provision_section_edit', { section: section.title ?? section.name })}
            aria-label={t('provision_section_edit', { section: section.title ?? section.name })}
            {...repeatedTestId(`${testId}-edit`, section.name)}
          >
            <Pencil size={13} aria-hidden="true" />
          </button>
        )}
      </header>
      <dl className="config-section-rows">
        {section.rows.map((row) => (
          <div key={row.key} className="config-section-row">
            <dt>{row.label ?? row.key}</dt>
            <dd data-testid={row.testId}>{row.value === '' || row.value == null ? '–' : row.value}</dd>
          </div>
        ))}
      </dl>
      {section.body}
    </section>
  );
};

/** The dashed tile that adds a section which is not in the config yet. */
export const AddSectionTile = ({ section, disabled, testId, onEdit }: CardProps) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={`config-section config-section--add config-section--${section.tone}`}
      onClick={() => onEdit(section)}
      disabled={disabled}
      {...repeatedTestId(`${testId}-add`, section.name)}
    >
      <PlusLg size={15} aria-hidden="true" />
      {t('provision_section_add', { section: section.title ?? section.name })}
    </button>
  );
};

type InputProps = {
  field: SectionField;
  index: number;
  value: string | boolean;
  /** The input's id, unique per section and field. */
  id: string;
  testId: string;
  set: (key: string, value: string | boolean) => void;
};

type ControlProps<F extends SectionField> = Omit<InputProps, 'field' | 'id' | 'testId'> & {
  field: F;
  fieldTestId: string | undefined;
};

const SectionSelect = ({
  field,
  index,
  value,
  set,
  fieldTestId,
}: ControlProps<Extract<SectionField, { kind: 'select' }>>) => (
  <Form.Select
    size="sm"
    autoFocus={index === 0}
    value={String(value ?? '')}
    onChange={(event) => set(field.key, event.target.value)}
    data-testid={fieldTestId}
  >
    {field.options.map((option) => (
      <option key={option.value} value={option.value} title={option.title}>
        {option.label}
      </option>
    ))}
  </Form.Select>
);

/** A text, password or number input; a number outside its range is marked. */
const SectionControl = ({ field, index, value, set, fieldTestId }: ControlProps<SectionField>) => (
  <Form.Control
    size="sm"
    autoFocus={index === 0}
    type={field.kind}
    autoComplete={field.kind === 'password' ? 'new-password' : 'off'}
    min={field.kind === 'number' ? field.min : undefined}
    max={field.kind === 'number' ? field.max : undefined}
    isInvalid={!numberValid(field, value)}
    value={String(value ?? '')}
    onChange={(event) => set(field.key, event.target.value)}
    data-testid={fieldTestId}
  />
);

/** One input of a section's dialog. */
export const SectionFieldInput = ({ field, index, value, id, testId, set }: InputProps) => {
  const fieldTestId = field.testId ?? childTestId(testId, 'field', field.key);
  if (field.kind === 'switch') {
    return (
      <Form.Check
        type="switch"
        id={id}
        label={field.label ?? field.key}
        checked={value === true}
        onChange={(event) => set(field.key, event.target.checked)}
        data-testid={fieldTestId}
      />
    );
  }
  const controlProps = { index, value, set, fieldTestId };
  return (
    <Form.Group controlId={id}>
      <Form.Label className="config-section-label mb-0">{field.label ?? field.key}</Form.Label>
      {field.kind === 'select' ? (
        <SectionSelect field={field} {...controlProps} />
      ) : (
        <SectionControl field={field} {...controlProps} />
      )}
      {field.hint ? <Form.Text className="config-section-hint">{field.hint}</Form.Text> : null}
    </Form.Group>
  );
};
