import { useMemo, useState } from 'react';
import { Badge, Form } from 'react-bootstrap';
import { Search } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import SearchableDataTable, {
  ROW_CLICK,
  type SearchableColumn,
} from '../components/ui/kit/SearchableDataTable';
import { childTestId, repeatedTestId } from '../testIds';
import { AccountBoxes } from './staffAccounts';
import type { PermissionDef } from './staffAdminData';
import type { AssignRow } from './staffAssignMoves';

/* The parts of "Rechte vergeben" (StaffPermissionAssign.tsx). */

export type PickerSection = {
  id: string;
  label: string;
  definitions: PermissionDef[];
};

/**
 * The permissions by group, searchable, each with how many hold it -
 * the picked one highlighted.
 */
export const PermissionPicker = ({
  sections,
  code,
  holdersOf,
  total,
  onPick,
  testId,
}: {
  sections: PickerSection[];
  code: string;
  holdersOf: (code: string) => number;
  total: number;
  onPick: (code: string) => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const shown = sections
    .map((section) => ({
      ...section,
      definitions: section.definitions.filter(
        (def) =>
          !needle ||
          def.label.toLowerCase().includes(needle) ||
          def.code.toLowerCase().includes(needle),
      ),
    }))
    .filter((section) => section.definitions.length > 0);

  return (
    <aside className="staff-assign-picker" data-testid={testId}>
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
      {shown.length === 0 && (
        <small className="text-muted px-2">{t('staff_assign_no_match')}</small>
      )}
      {shown.map((section) => (
        <section key={section.id} className="staff-assign-picker-group">
          <div className="staff-assign-picker-heading">{section.label}</div>
          {section.definitions.map((def) => (
            <button
              key={def.code}
              type="button"
              className={`staff-assign-permission${def.code === code ? ' active' : ''}`}
              aria-pressed={def.code === code}
              title={def.code}
              onClick={() => onPick(def.code)}
              {...repeatedTestId(`${testId}-permission`, def.code)}
            >
              <span>{def.label}</span>
              <small className="staff-assign-permission-count">
                {holdersOf(def.code)}/{total}
              </small>
            </button>
          ))}
        </section>
      ))}
    </aside>
  );
};

/** One side: the users without or with the permission, tickable. */
export const AssignTable = ({
  title,
  rows,
  selected,
  onSelect,
  movedLabel,
  movedVariant,
  accountColorOf,
  testId,
}: {
  title: string;
  rows: AssignRow[];
  selected: ReadonlySet<number>;
  onSelect: (next: Set<number>) => void;
  /** The badge of a user moved here and not saved yet. */
  movedLabel: string;
  movedVariant: 'success' | 'danger';
  accountColorOf: (id: number) => string;
  testId: string;
}) => {
  const { t } = useTranslation();
  const columns = useMemo<SearchableColumn<AssignRow>[]>(
    () => [
      {
        id: 'username',
        name: t('staff_assign_col_user'),
        selector: (row) => row.user.username.toLowerCase(),
        sortable: true,
        grow: 2,
        cell: (row) => (
          <span className="staff-assign-user" {...ROW_CLICK}>
            <span className={row.moved ? 'fw-bold' : undefined} {...ROW_CLICK}>
              {row.user.username}
            </span>
            {row.moved && (
              <Badge
                pill
                bg={movedVariant}
                {...repeatedTestId(`${testId}-moved`, row.id)}
              >
                {movedLabel}
              </Badge>
            )}
          </span>
        ),
      },
      {
        id: 'accounts',
        name: t('staff_col_accounts'),
        selector: (row) => (row.user.accounts?.[0]?.name ?? '').toLowerCase(),
        sortable: true,
        cell: (row) => (
          <AccountBoxes
            userId={row.id}
            accounts={row.user.accounts ?? []}
            singleAccess={row.user.single_access ?? 0}
            colorOf={accountColorOf}
          />
        ),
      },
    ],
    [t, movedLabel, movedVariant, accountColorOf, testId],
  );

  return (
    <div className="staff-assign-side">
      <div className="staff-assign-side-title" data-testid={childTestId(testId, 'title')}>
        {title}
      </div>
      <SearchableDataTable
        columns={columns}
        data={rows}
        hideSearch
        selection={{
          rowKey: (row: AssignRow) => row.id,
          selected,
          onChange: onSelect,
        }}
        labels={{
          selectAll: t('staff_assign_select_all'),
          selectRow: t('staff_assign_select_row'),
        }}
        noDataComponent={
          <small className="text-muted py-3">{t('staff_assign_empty')}</small>
        }
        defaultSortFieldId="username"
        // Phones: the login name in the row, the accounts in its expander.
        mobileColumns={['username']}
        fixedHeader
        fixedHeaderScrollHeight="420px"
        testId={testId}
        highlightOnHover
        dense
      />
    </div>
  );
};
