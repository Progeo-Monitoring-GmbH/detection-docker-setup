import { useState } from 'react';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';

import { childTestId, repeatedTestId } from '../testIds';
import type { PermissionDef, StaffUser } from './staffAdminData';
import {
  bulkChangeLists,
  grantablePermissionGroups,
  type BulkChanges,
} from './staffPermissions';

/* "Assign permissions" of the user administration (StaffAdmin.tsx): the ticked users at once. */

/** At most this many names in the dialog - the rest as "+ N". */
const NAMES_SHOWN = 8;

type Props = {
  show: boolean;
  onHide: () => void;
  /** The ticked users. */
  users: StaffUser[];
  permissionDefs: PermissionDef[];
  /** What the editor may grant - the rest isn't offered. */
  grantableCodes: string[];
  busy: boolean;
  onApply: (grant: string[], revoke: string[]) => void;
};

const TEST_ID = 'staff-bulk-permissions';

/** The ticked users by name (bold), the rest counted. */
const SelectedNames = ({ users }: { users: StaffUser[] }) => {
  const { t } = useTranslation();
  const shown = users.slice(0, NAMES_SHOWN);
  return (
    <p className="mb-2" data-testid={childTestId(TEST_ID, 'users')}>
      {shown.map((user, index) => (
        <span key={user.id}>
          {index > 0 && ', '}
          <strong>{user.username}</strong>
        </span>
      ))}
      {users.length > NAMES_SHOWN &&
        ` ${t('staff_bulk_more', { count: users.length - NAMES_SHOWN })}`}
    </p>
  );
};

/** One permission: how many of the users hold it, and what happens to it. */
const PermissionRow = ({
  def,
  holders,
  total,
  change,
  onChange,
}: {
  def: PermissionDef;
  holders: number;
  total: number;
  change: BulkChanges[string] | undefined;
  onChange: (value: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="staff-bulk-row">
      <span className="staff-bulk-label">{def.label}</span>
      <small
        className="staff-bulk-holders"
        title={t('staff_bulk_holders_hint')}
      >
        {holders}/{total}
      </small>
      <Form.Select
        size="sm"
        className={`staff-bulk-change${change ? ` staff-bulk-change--${change}` : ''}`}
        aria-label={def.label}
        value={change ?? ''}
        onChange={(event) => onChange(event.target.value)}
        {...repeatedTestId(`${TEST_ID}-change`, def.code)}
      >
        <option value="">{t('staff_bulk_keep')}</option>
        <option value="grant">{t('staff_bulk_grant')}</option>
        <option value="revoke">{t('staff_bulk_revoke')}</option>
      </Form.Select>
    </div>
  );
};

/**
 * Grant or take away permissions of all ticked users at once
 * - each permission stays as it is unless picked; the
 * number beside it says how many of them hold it now.
 */
const StaffBulkPermissions = ({
  show,
  onHide,
  users,
  permissionDefs,
  grantableCodes,
  busy,
  onApply,
}: Props) => {
  const { t } = useTranslation();
  const [changes, setChanges] = useState<BulkChanges>({});
  // Every opening starts without changes.
  const [wasShown, setWasShown] = useState(show);
  if (wasShown !== show) {
    setWasShown(show);
    if (show) {
      setChanges({});
    }
  }

  const { shown, groups, ungrouped } = grantablePermissionGroups(
    permissionDefs,
    grantableCodes,
  );
  const sections = [
    ...groups.map((group) => ({
      id: group.id,
      label: t(group.labelKey),
      definitions: group.definitions,
    })),
    ...(ungrouped.length
      ? [{ id: 'other', label: t('staff_permission_group_other'), definitions: ungrouped }]
      : []),
  ];
  const holdersOf = (code: string) =>
    users.filter((user) => user.permissions?.[code]).length;
  const setChange = (code: string, value: string) =>
    setChanges((current) => {
      const next = { ...current };
      if (value === 'grant' || value === 'revoke') {
        next[code] = value;
      } else {
        delete next[code];
      }
      return next;
    });
  const { grant, revoke } = bulkChangeLists(changes);

  return (
    <Modal
      show={show}
      onHide={onHide}
      centered
      dialogClassName="staff-bulk-modal"
      data-testid={TEST_ID}
    >
      <Modal.Header closeButton>
        <Modal.Title>{t('staff_bulk_title', { count: users.length })}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <SelectedNames users={users} />
        <Form.Text muted className="d-block mb-2">
          {t('staff_bulk_hint')}
        </Form.Text>
        {shown.length === 0 ? (
          <small className="text-muted">{t('staff_no_grantable_permissions')}</small>
        ) : (
          <div className="staff-bulk-sections">
            {sections.map((section) => (
              <section
                key={section.id}
                className={`staff-permission-group staff-permission-group--${section.id} staff-bulk-group`}
                data-testid={childTestId(TEST_ID, `group-${section.id}`)}
              >
                <strong>{section.label}</strong>
                {section.definitions.map((def) => (
                  <PermissionRow
                    key={def.code}
                    def={def}
                    holders={holdersOf(def.code)}
                    total={users.length}
                    change={changes[def.code]}
                    onChange={(value) => setChange(def.code, value)}
                  />
                ))}
              </section>
            ))}
          </div>
        )}
      </Modal.Body>
      <Modal.Footer>
        <small
          className="text-muted me-auto"
          data-testid={childTestId(TEST_ID, 'summary')}
        >
          {t('staff_bulk_summary', { grant: grant.length, revoke: revoke.length })}
        </small>
        <Button variant="outline-secondary" onClick={onHide}>
          {t('staff_cancel')}
        </Button>
        <Button
          variant="primary"
          onClick={() => onApply(grant, revoke)}
          disabled={busy || (grant.length === 0 && revoke.length === 0)}
          data-testid={childTestId(TEST_ID, 'apply')}
        >
          {busy && <Spinner size="sm" animation="border" className="me-1" />}
          {t('staff_bulk_apply', { count: users.length })}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default StaffBulkPermissions;
