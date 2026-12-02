import type { ReactNode } from 'react';
import { Button, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { EntryName } from './ThresholdFineTuneCells';
import { useChoices } from './thresholdFineTuneChoices';
import {
  type Change,
  expectedThreshold,
  type FineTuneEntry,
  formatMargin,
  marginLevel,
  safetyMargin,
} from './thresholdFineTuneModel';

type ConfirmProps<Row> = {
  /** The rows to confirm; null: the dialog is closed. */
  rows: Row[] | null;
  busy: boolean;
  onConfirm: () => void;
  onHide: () => void;
};

/** Texts, button and test ids of each confirm dialog. */
const DIALOGS = {
  apply: {
    title: 'ftt_apply_title',
    note: 'ftt_apply_note',
    confirm: 'ftt_apply_confirm',
    variant: 'primary',
  },
  remove: {
    title: 'ftt_remove_title',
    note: 'ftt_remove_note',
    confirm: 'ftt_remove_confirm',
    variant: 'danger',
  },
} as const;

/** The frame both confirm dialogs share: title, the list of rows, a note, cancel/confirm. */
const ConfirmListModal = ({
  kind,
  rows,
  busy,
  onConfirm,
  onHide,
  children,
}: ConfirmProps<unknown> & {
  kind: keyof typeof DIALOGS;
  children: ReactNode;
}) => {
  const { t } = useTranslation();
  const dialog = DIALOGS[kind];
  const count = rows?.length ?? 0;
  return (
    <Modal
      show={rows != null}
      onHide={onHide}
      data-testid={`ftt-${kind}-modal`}
    >
      <Modal.Header closeButton>
        <Modal.Title as="h5">{t(dialog.title, { count })}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <ul className="ftt-change-list">{children}</ul>
        <div className="small text-muted">{t(dialog.note)}</div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onHide} disabled={busy}>
          {t('ftt_cancel')}
        </Button>
        <Button
          variant={dialog.variant}
          onClick={onConfirm}
          disabled={busy}
          data-testid={`ftt-${kind}-confirm`}
        >
          {busy && <Spinner animation="border" size="sm" className="me-1" />}
          {t(dialog.confirm, { count })}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

/** One change to apply: threshold now -> picked one, with its safety margin. */
const ChangeRow = ({ entry, value }: Change) => {
  const { t } = useTranslation();
  const { buffer } = useChoices();
  const margin = safetyMargin(value, entry.max_value);
  return (
    <li data-testid="ftt-apply-row" data-test-key={entry.key}>
      <EntryName entry={entry} />
      <span className="staff-insights-num">
        <span className="fw-bold">{expectedThreshold(entry)}</span> →{' '}
        <span className="fw-bold">{value}</span>
        <span
          className={`ftt-margin ftt-margin--${marginLevel(margin, buffer)} ms-2`}
        >
          {t('ftt_margin_short', { margin: formatMargin(margin) })}
        </span>
      </span>
    </li>
  );
};

export const ConfirmApplyModal = (props: ConfirmProps<Change>) => (
  <ConfirmListModal kind="apply" {...props}>
    {(props.rows ?? []).map(({ entry, value }) => (
      <ChangeRow key={entry.key} entry={entry} value={value} />
    ))}
  </ConfirmListModal>
);

export const ConfirmRemoveModal = (props: ConfirmProps<FineTuneEntry>) => (
  <ConfirmListModal kind="remove" {...props}>
    {(props.rows ?? []).map((entry) => (
      <li key={entry.key}>
        <EntryName entry={entry} />
      </li>
    ))}
  </ConfirmListModal>
);
