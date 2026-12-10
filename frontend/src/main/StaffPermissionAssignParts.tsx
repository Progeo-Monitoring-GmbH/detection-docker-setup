import { useState, type MouseEvent } from 'react';
import { Badge, Button, Form } from 'react-bootstrap';
import { CheckLg, DashLg, PlusLg, Search, XLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import { childTestId, repeatedTestId } from '../testIds';
import type { PermissionDef } from './staffAdminData';

/* The parts of "Rechte vergeben" (StaffPermissionAssign.tsx). */

export type PickerSection = {
  id: string;
  label: string;
  definitions: PermissionDef[];
};

/** What a matrix cell shows: held / not held (saved), or a change not saved yet. */
export type CellState = 'held' | 'none' | 'grant' | 'revoke';

const CELL_ICON: Record<CellState, typeof CheckLg | null> = {
  held: CheckLg,
  none: null,
  grant: PlusLg,
  revoke: DashLg,
};

/** The square of one cell (also the legend's sample). */
const CellMark = ({ state }: { state: CellState }) => {
  const Icon = CELL_ICON[state];
  return (
    <span className={`staff-assign-mark ${state}`} aria-hidden="true">
      {Icon && <Icon />}
    </span>
  );
};

/** One cell of the matrix: a click switches the user's permission. */
export const CellToggle = ({
  state,
  label,
  onToggle,
  testKey,
}: {
  state: CellState;
  /** "<user>: <permission>" for screen readers and the tooltip. */
  label: string;
  onToggle: () => void;
  testKey: string;
}) => (
  <button
    type="button"
    className="staff-assign-cell"
    aria-pressed={state === 'held' || state === 'grant'}
    aria-label={label}
    title={label}
    onClick={onToggle}
    {...repeatedTestId('staff-assign-cell', testKey)}
  >
    <CellMark state={state} />
  </button>
);

/** What the cell symbols mean. */
export const StateLegend = () => {
  const { t } = useTranslation();
  const states: Array<[CellState, string]> = [
    ['held', t('staff_assign_state_held')],
    ['none', t('staff_assign_state_none')],
    ['grant', t('staff_assign_state_grant')],
    ['revoke', t('staff_assign_state_revoke')],
  ];
  return (
    <ul className="staff-assign-legend" aria-label={t('staff_assign_legend')}>
      {states.map(([state, text]) => (
        <li key={state}>
          <CellMark state={state} />
          {text}
        </li>
      ))}
    </ul>
  );
};

/**
 * A permission column's head: its name, how many hold it once saved, and
 * the buttons setting it for the column's target users at once.
 */
export const PermissionHeader = ({
  definition,
  holders,
  total,
  onAll,
}: {
  definition: PermissionDef;
  /** Holders once saved. */
  holders: number;
  total: number;
  onAll: (wanted: boolean) => void;
}) => {
  const { t } = useTranslation();
  // The buttons sit in the sortable head: their clicks don't sort.
  const press = (wanted: boolean) => (event: MouseEvent) => {
    event.stopPropagation();
    onAll(wanted);
  };
  const on = t('staff_assign_all_on', { label: definition.label });
  const off = t('staff_assign_all_off', { label: definition.label });
  return (
    <span className="staff-assign-head">
      <span className="staff-assign-head-label" title={definition.code}>
        {definition.label}
      </span>
      <small className="staff-assign-head-count">
        {holders}/{total}
      </small>
      <span className="staff-assign-head-actions">
        <Button
          size="sm"
          variant="outline-success"
          title={on}
          aria-label={on}
          onClick={press(true)}
          {...repeatedTestId('staff-assign-all-on', definition.code)}
        >
          <CheckLg aria-hidden="true" />
        </Button>
        <Button
          size="sm"
          variant="outline-danger"
          title={off}
          aria-label={off}
          onClick={press(false)}
          {...repeatedTestId('staff-assign-all-off', definition.code)}
        >
          <XLg aria-hidden="true" />
        </Button>
      </span>
    </span>
  );
};

/** Does the definition match the chip search (label or code)? */
const matches = (definition: PermissionDef, needle: string) =>
  !needle ||
  definition.label.toLowerCase().includes(needle) ||
  definition.code.toLowerCase().includes(needle);

/** One chip: shown as a column or not, holders, changes not saved yet. */
const PermissionChip = ({
  definition,
  active,
  holders,
  total,
  pending,
  onToggle,
  testId,
}: {
  definition: PermissionDef;
  active: boolean;
  holders: number;
  total: number;
  pending: number;
  onToggle: () => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={`staff-assign-chip${active ? ' active' : ''}`}
      aria-pressed={active}
      title={definition.code}
      onClick={onToggle}
      {...repeatedTestId(testId, definition.code)}
    >
      <span>{definition.label}</span>
      <small className="staff-assign-chip-count">
        {holders}/{total}
      </small>
      {pending > 0 && (
        <Badge pill bg="warning" text="dark" title={t('staff_assign_pending', { count: pending })}>
          {pending}
        </Badge>
      )}
    </button>
  );
};

/**
 * The permissions as chips by group: a click shows or hides a permission as
 * a matrix column, a group's name all of the group. Each chip says how many
 * hold it and how many changes of it are not saved yet.
 */
export const PermissionChips = ({
  sections,
  chosen,
  onChange,
  holdersOf,
  total,
  pendingOf,
  testId,
}: {
  sections: PickerSection[];
  chosen: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  holdersOf: (code: string) => number;
  total: number;
  pendingOf: (code: string) => number;
  testId: string;
}) => {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const shown = sections
    .map((section) => ({ ...section, definitions: section.definitions.filter((def) => matches(def, needle)) }))
    .filter((section) => section.definitions.length > 0);

  const toggle = (code: string) => {
    const next = new Set(chosen);
    if (!next.delete(code)) {
      next.add(code);
    }
    onChange(next);
  };
  const toggleGroup = (definitions: PermissionDef[]) => {
    const next = new Set(chosen);
    const all = definitions.every((def) => next.has(def.code));
    definitions.forEach((def) => (all ? next.delete(def.code) : next.add(def.code)));
    onChange(next);
  };

  return (
    <section className="staff-assign-chips" data-testid={testId}>
      <div className="staff-assign-chips-bar">
        <span className="fw-bold">{t('staff_assign_pick_title')}</span>
        <label className="staff-assign-search">
          <Search aria-hidden="true" />
          <Form.Control
            size="sm"
            type="search"
            placeholder={t('staff_assign_search')}
            aria-label={t('staff_assign_search')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            data-testid={childTestId(testId, 'search')}
          />
        </label>
        <small className="text-muted me-auto">{t('staff_assign_pick_count', { count: chosen.size })}</small>
        <Button
          size="sm"
          variant="link"
          onClick={() => onChange(new Set())}
          disabled={chosen.size === 0}
          data-testid={childTestId(testId, 'clear')}
        >
          {t('staff_assign_pick_clear')}
        </Button>
      </div>
      {shown.length === 0 && <small className="text-muted">{t('staff_assign_no_match')}</small>}
      <div className="staff-assign-groups">
        {shown.map((section) => (
          <div key={section.id} className="staff-assign-group">
            <button
              type="button"
              className="staff-assign-group-name"
              title={t('staff_assign_pick_group')}
              onClick={() => toggleGroup(section.definitions)}
              {...repeatedTestId(`${testId}-group`, section.id)}
            >
              {section.label}
            </button>
            <div className="staff-assign-group-chips">
              {section.definitions.map((def) => (
                <PermissionChip
                  key={def.code}
                  definition={def}
                  active={chosen.has(def.code)}
                  holders={holdersOf(def.code)}
                  total={total}
                  pending={pendingOf(def.code)}
                  onToggle={() => toggle(def.code)}
                  testId={`${testId}-chip`}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};
