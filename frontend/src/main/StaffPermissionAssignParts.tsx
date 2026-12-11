import { useState, type MouseEvent } from 'react';
import { Badge, Button, Card, Form } from 'react-bootstrap';
import DataTable, { type TableColumn } from 'react-data-table-component';
import {
  CheckLg,
  DashLg,
  PlusLg,
  Search,
  UiChecksGrid,
  XLg,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import {
  progeoTableStyles,
  ROW_CLICK,
} from '../components/ui/kit/SearchableDataTable';
import { childTestId, repeatedTestId } from '../testIds';
import type { PermissionDef } from './staffAdminData';

/* The parts of "Rechte vergeben" (StaffPermissionAssign.tsx). */

export type PickerSection = {
  id: string;
  label: string;
  definitions: PermissionDef[];
  /** Colour of the group (toneClass), also on its matrix columns. */
  tone: number;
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
  tone,
  holders,
  total,
  onAll,
}: {
  definition: PermissionDef;
  /** The group's colour (toneClass). */
  tone: number;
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
    <span className={`staff-assign-head ${toneClass(tone)}`}>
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

/** The colour classes of the permission groups (StaffPermissionAssign.css). */
export const TONES = 8;
export const toneClass = (tone: number) => `staff-assign-tone-${tone % TONES}`;

/** Does the definition match the picker search (label or code)? */
const matches = (definition: PermissionDef, needle: string) =>
  !needle ||
  definition.label.toLowerCase().includes(needle) ||
  definition.code.toLowerCase().includes(needle);

type PickRow = {
  id: string;
  definition: PermissionDef;
  holders: number;
  pending: number;
};

/** Rows of the group tables: compact, the head a bit stronger than the panel's tables. */
const PICK_TABLE_STYLES = {
  ...progeoTableStyles,
  headRow: {
    style: {
      ...progeoTableStyles.headRow.style,
      minHeight: '28px',
    },
  },
  headCells: {
    style: {
      ...progeoTableStyles.headCells.style,
      paddingLeft: '8px',
      paddingRight: '8px',
      fontWeight: 600,
    },
  },
  cells: { style: { paddingLeft: '8px', paddingRight: '8px' } },
  rows: {
    style: {
      ...progeoTableStyles.rows.style,
      minHeight: '30px',
    },
  },
};

const PICKED_ROW = (chosen: ReadonlySet<string>) => [
  {
    when: (row: PickRow) => chosen.has(row.id),
    classNames: ['staff-assign-pick-row'],
  },
];

/** A group's checkbox in its card head: all of the group as columns or none. */
const GroupCheck = ({
  picked,
  total,
  label,
  onToggle,
  testKey,
  testId,
}: {
  picked: number;
  total: number;
  label: string;
  onToggle: () => void;
  testKey: string;
  testId: string;
}) => (
  <input
    type="checkbox"
    className="form-check-input m-0"
    aria-label={label}
    title={label}
    checked={picked > 0 && picked === total}
    onChange={onToggle}
    ref={(element) => {
      if (element) {
        element.indeterminate = picked > 0 && picked < total;
      }
    }}
    {...repeatedTestId(testId, testKey)}
  />
);

/** One group: a card with a coloured head and a small table of its permissions. */
const PermissionGroup = ({
  section,
  chosen,
  holdersOf,
  total,
  pendingOf,
  onToggle,
  onToggleGroup,
  testId,
}: {
  section: PickerSection;
  chosen: ReadonlySet<string>;
  holdersOf: (code: string) => number;
  total: number;
  pendingOf: (code: string) => number;
  onToggle: (code: string) => void;
  onToggleGroup: (definitions: PermissionDef[]) => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  const picked = section.definitions.filter((def) =>
    chosen.has(def.code),
  ).length;
  const data = section.definitions.map((definition) => ({
    id: definition.code,
    definition,
    holders: holdersOf(definition.code),
    pending: pendingOf(definition.code),
  }));
  const columns: TableColumn<PickRow>[] = [
    {
      id: 'label',
      name: t('staff_assign_col_permission'),
      selector: (row) => row.definition.label.toLowerCase(),
      sortable: true,
      grow: 1,
      cell: (row) => (
        <span className="staff-assign-pick" {...ROW_CLICK}>
          <input
            type="checkbox"
            className="form-check-input m-0"
            aria-label={t('staff_assign_pick_one', {
              label: row.definition.label,
            })}
            checked={chosen.has(row.id)}
            onChange={() => onToggle(row.id)}
            {...repeatedTestId(`${testId}-pick`, row.id)}
          />
          <span title={row.definition.code} {...ROW_CLICK}>
            {row.definition.label}
          </span>
        </span>
      ),
    },
    {
      id: 'holders',
      name: t('staff_assign_col_holders'),
      selector: (row) => row.holders,
      sortable: true,
      right: true,
      width: '84px',
      cell: (row) => (
        <span
          className="staff-assign-pick-count"
          {...ROW_CLICK}
          {...repeatedTestId(`${testId}-holders`, row.id)}
        >
          {row.holders}/{total}
        </span>
      ),
    },
    {
      id: 'pending',
      name: t('staff_assign_col_pending'),
      selector: (row) => row.pending,
      sortable: true,
      right: true,
      width: '72px',
      cell: (row) =>
        row.pending > 0 ? (
          <Badge
            pill
            bg="warning"
            text="dark"
            title={t('staff_assign_pending', { count: row.pending })}
            {...ROW_CLICK}
            {...repeatedTestId(`${testId}-pending`, row.id)}
          >
            {row.pending}
          </Badge>
        ) : null,
    },
  ];
  return (
    <Card className={`staff-assign-group ${toneClass(section.tone)}`}>
      <Card.Header className="staff-assign-group-head">
        <GroupCheck
          picked={picked}
          total={section.definitions.length}
          label={t('staff_assign_pick_group', { label: section.label })}
          onToggle={() => onToggleGroup(section.definitions)}
          testKey={section.id}
          testId={`${testId}-group`}
        />
        <span className="staff-assign-group-name">{section.label}</span>
        <span className="staff-assign-group-count">
          {picked}/{section.definitions.length}
        </span>
      </Card.Header>
      <DataTable
        columns={columns}
        data={data}
        keyField="id"
        customStyles={PICK_TABLE_STYLES}
        conditionalRowStyles={PICKED_ROW(chosen)}
        onRowClicked={(row) => onToggle(row.id)}
        pointerOnHover
        highlightOnHover
        dense
      />
    </Card>
  );
};

/**
 * The permissions by group, one card each (its own colour, also on the
 * matrix columns): a ticked permission is a matrix column, the head's box
 * takes the whole group. Each row says how many hold the permission and how
 * many changes of it are not saved yet.
 */
export const PermissionPicker = ({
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
    .map((section) => ({
      ...section,
      definitions: section.definitions.filter((def) => matches(def, needle)),
    }))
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
    definitions.forEach((def) =>
      all ? next.delete(def.code) : next.add(def.code),
    );
    onChange(next);
  };

  return (
    <Card className="border-0 shadow-sm my-4 p-3" data-testid={testId}>
      <Card.Body className="staff-assign-picker">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
          <h5 className="mb-0">
            <UiChecksGrid className="me-2 text-warning" aria-hidden="true" />
            {t('staff_assign_pick_title')}
          </h5>
          <div className="d-flex flex-wrap align-items-center gap-2">
            <small className="text-muted">
              {t('staff_assign_pick_count', { count: chosen.size })}
            </small>
            <Button
              size="sm"
              variant="outline-secondary"
              onClick={() => onChange(new Set())}
              disabled={chosen.size === 0}
              data-testid={childTestId(testId, 'clear')}
            >
              {t('staff_assign_pick_clear')}
            </Button>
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
          </div>
        </div>
        {shown.length === 0 && (
          <small className="text-muted">{t('staff_assign_no_match')}</small>
        )}
        <div className="staff-assign-groups">
          {shown.map((section) => (
            <PermissionGroup
              key={section.id}
              section={section}
              chosen={chosen}
              holdersOf={holdersOf}
              total={total}
              pendingOf={pendingOf}
              onToggle={toggle}
              onToggleGroup={toggleGroup}
              testId={testId}
            />
          ))}
        </div>
      </Card.Body>
    </Card>
  );
};
