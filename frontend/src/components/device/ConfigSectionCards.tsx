import { type ReactNode, useState } from 'react';
import { Form } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import { AddSectionTile, SectionCard, SectionFieldInput, numberValid } from './ConfigSectionParts';
import './ConfigSectionCards.css';

/** The colours of the staff admin's permission groups (StaffAdmin.css). */
type SectionTone = 'blue' | 'teal' | 'purple' | 'amber' | 'red' | 'cyan' | 'green' | 'grey';

export type SectionValues = Record<string, string | boolean>;

/** One input of a section's dialog; `key` is the value's name in the config. */
/** `label`: the translated name shown instead of `key`. */
/** `showWhen`: the key of a switch in the same dialog - the field shows (and counts) only while it is on. */
/** `hint`: a translated explanation under the field; `optional`: a number field that may stay empty. */
export type SectionField = {
  key: string;
  label?: string;
  testId?: string;
  showWhen?: string;
  hint?: string;
  optional?: boolean;
} & (
  | { kind: 'text' | 'password' }
  | { kind: 'number'; min?: number; max?: number }
  | { kind: 'select'; options: { value: string; label: string; title?: string }[] }
  | { kind: 'switch' }
);

export type ConfigSection = {
  /** The section's name in the config ("wifi", "router", ...). */
  name: string;
  /** The translated card name shown instead of `name`. */
  title?: string;
  tone: SectionTone;
  /** What the card shows: the config's values, in its order. */
  rows: { key: string; label?: string; value: ReactNode; testId?: string }[];
  /** More than values (QR codes). */
  body?: ReactNode;
  /** The inputs of its dialog - none: the card cannot be edited. */
  fields?: SectionField[];
  /** What the dialog starts from, by field key. */
  values?: SectionValues;
  onSave?: (values: SectionValues) => void;
  /** An optional section: its card can be removed. */
  onRemove?: () => void;
  /** Whether the dialog may save these values (beyond the number ranges). */
  valid?: (values: SectionValues) => boolean;
};

/** A secret as a card shows it. */
export const maskedSecret = (value: string) => (value ? '••••••' : '');

/** The section whose dialog is open, and the dialog's draft values. */
const useSectionEditor = (sections: ConfigSection[], addable: ConfigSection[]) => {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<SectionValues>({});

  const isNew = addable.some((section) => section.name === editing);
  const edited = [...sections, ...addable].find((section) => section.name === editing) ?? null;

  const open = (section: ConfigSection) => {
    setDraft({ ...section.values });
    setEditing(section.name);
  };

  const set = (key: string, value: string | boolean) => setDraft((current) => ({ ...current, [key]: value }));

  const visibleFields = (edited?.fields || []).filter((field) => !field.showWhen || draft[field.showWhen] === true);

  const draftValid =
    !!edited &&
    visibleFields.every((field) => numberValid(field, draft[field.key])) &&
    (edited.valid?.(draft) ?? true);

  const save = () => {
    if (!edited || !draftValid) {
      return;
    }
    edited.onSave?.(draft);
    setEditing(null);
  };

  return { draft, isNew, edited, open, close: () => setEditing(null), set, visibleFields, draftValid, save };
};

type ConfigSectionCardsProps = {
  sections: ConfigSection[];
  addable?: ConfigSection[];
  disabled?: boolean;
  testId?: string;
};

/**
 * The sections of a device config as cards: each shows the section's values,
 * its pencil opens a minimal dialog to change them. `addable` sections are
 * not in the config yet - a dashed tile adds them through the same dialog.
 */
const ConfigSectionCards = ({
  sections,
  addable = [],
  disabled = false,
  testId = 'config-sections',
}: ConfigSectionCardsProps) => {
  const { t } = useTranslation();
  const editor = useSectionEditor(sections, addable);
  const { draft, edited, save } = editor;
  const cardProps = { disabled, testId, onEdit: editor.open };

  return (
    <>
      <div className="config-sections" data-testid={testId}>
        {sections.map((section) => (
          <SectionCard key={section.name} section={section} {...cardProps} />
        ))}
        {addable.map((section) => (
          <AddSectionTile key={section.name} section={section} {...cardProps} />
        ))}
      </div>

      <ConfirmDialog
        testId={`${testId}-dialog`}
        show={!!edited}
        danger={false}
        title={t(editor.isNew ? 'provision_section_add' : 'provision_section_edit', { section: edited?.title ?? edited?.name })}
        confirmLabel={t('provision_section_save')}
        cancelLabel={t('provision_section_cancel')}
        confirmDisabled={!editor.draftValid}
        onCancel={editor.close}
        onConfirm={save}
        message={
          <Form
            className="config-section-form"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            {editor.visibleFields.map((field, index) => (
              <SectionFieldInput
                key={field.key}
                field={field}
                index={index}
                value={draft[field.key]}
                id={`${testId}-${edited?.name}-${field.key}`}
                testId={testId}
                set={editor.set}
              />
            ))}
            {/* Enter saves. */}
            <button type="submit" hidden />
          </Form>
        }
      />
    </>
  );
};

export default ConfigSectionCards;
