import { Button, Card, Container, Form, Modal, Spinner } from 'react-bootstrap';
import {
  ArrowRepeat,
  PersonGear,
  PersonPlus,
  QrCode,
  ShieldLock,
  XLg,
} from 'react-bootstrap-icons';
import { Trans, useTranslation } from 'react-i18next';

import type { Filters, PermissionDef } from './staffAdminData';

/* The header, the filter bar and the small dialogs of the user administration (StaffAdmin.tsx). */

export const PasswordResultModal = ({
  show,
  onHide,
  username,
  password,
}: {
  show: boolean;
  onHide: () => void;
  username: string;
  password: string;
}) => {
  const { t } = useTranslation();
  return (
    <Modal
      show={show}
      onHide={onHide}
      centered
      data-testid="staff-password-result"
    >
      <Modal.Header closeButton>
        <Modal.Title>{t('staff_password_result_title')}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p>
          <Trans
            i18nKey="staff_password_result_text"
            values={{ username }}
            components={{ strong: <strong /> }}
          />
        </p>
        <Form.Control
          readOnly
          value={password}
          onFocus={(event) => event.target.select()}
          data-testid="staff-password-result-value"
        />
        <Form.Text muted>{t('staff_password_invite_hint')}</Form.Text>
      </Modal.Body>
      <Modal.Footer>
        <Button
          variant="primary"
          onClick={onHide}
          data-testid="staff-password-result-close"
        >
          {t('staff_close')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

/** Neither staff nor customer admin: nothing to manage here. */
export const StaffAccessRequired = () => {
  const { t } = useTranslation();
  return (
    <Container data-testid="page-staff">
      <Card
        className="border-0 shadow-sm my-5"
        data-testid="staff-access-required"
      >
        <Card.Body className="text-center py-5">
          <ShieldLock size={40} className="text-muted mb-3" />
          <h5>{t('staff_access_required')}</h5>
          <p className="text-muted mb-0">{t('staff_access_required_hint')}</p>
        </Card.Body>
      </Card>
    </Container>
  );
};

type HeaderProps = {
  isCustomerAdmin: boolean;
  isSuperuser: boolean;
  canAddUser: boolean;
  /** "Assign permissions" of the ticked users (staff, customer admins). */
  canEditPermissions: boolean;
  qrCount: number;
  qrBusy: boolean;
  /** The ticked users whose permissions can be assigned. */
  bulkCount: number;
  onRefresh: () => void;
  onExportQrCodes: () => void;
  onBulkPermissions: () => void;
  onAdd: () => void;
};

/** Title, refresh, the QR code sheet (superusers), permissions of the ticked users and "add user". */
export const StaffUsersHeader = ({
  isCustomerAdmin,
  isSuperuser,
  canAddUser,
  canEditPermissions,
  qrCount,
  qrBusy,
  bulkCount,
  onRefresh,
  onExportQrCodes,
  onBulkPermissions,
  onAdd,
}: HeaderProps) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap justify-content-between align-items-center mb-3 gap-2">
      <h5 className="mb-0">
        <ShieldLock className="me-2 text-warning" />
        {isCustomerAdmin ? t('staff_title_customer') : t('staff_title')}
      </h5>
      <div className="d-flex gap-2">
        <Button
          variant="outline-secondary"
          size="sm"
          onClick={onRefresh}
          data-testid="staff-users-refresh"
        >
          <ArrowRepeat className="me-1" />
          {t('staff_refresh')}
        </Button>
        {isSuperuser && (
          <Button
            variant="outline-secondary"
            size="sm"
            onClick={onExportQrCodes}
            disabled={qrCount === 0 || qrBusy}
            title={t('staff_qr_codes_hint')}
            data-testid="staff-users-qr-codes"
          >
            {qrBusy ? (
              <Spinner size="sm" animation="border" className="me-1" />
            ) : (
              <QrCode className="me-1" />
            )}
            {t('staff_qr_codes', { count: qrCount })}
          </Button>
        )}
        {canEditPermissions && (
          <Button
            variant="outline-secondary"
            size="sm"
            onClick={onBulkPermissions}
            disabled={bulkCount === 0}
            title={t('staff_bulk_button_hint')}
            data-testid="staff-users-bulk-permissions"
          >
            <PersonGear className="me-1" />
            {t('staff_bulk_button', { count: bulkCount })}
          </Button>
        )}
        {canAddUser && (
          <Button
            variant="primary"
            size="sm"
            onClick={onAdd}
            data-testid="staff-users-add"
          >
            <PersonPlus className="me-1" />
            {t('staff_add_user')}
          </Button>
        )}
      </div>
    </div>
  );
};

type FilterBarProps = {
  filters: Filters;
  onFilter: <K extends keyof Filters>(key: K, value: Filters[K]) => void;
  onClear: () => void;
  isCustomerAdmin: boolean;
  permissionDefs: PermissionDef[];
  shown: number;
  total: number;
};

/** The text and select filters above the table, with how many users they let through. */
export const StaffUserFilters = ({
  filters,
  onFilter,
  onClear,
  isCustomerAdmin,
  permissionDefs,
  shown,
  total,
}: FilterBarProps) => {
  const { t } = useTranslation();
  const filtersActive = Object.values(filters).some(Boolean);
  return (
    <div
      className="d-flex flex-wrap align-items-center gap-2 mb-2"
      data-testid="staff-users-filters"
    >
      <Form.Control
        size="sm"
        className="staff-filter-text"
        placeholder={t('staff_filter_text')}
        aria-label={t('staff_filter_text')}
        value={filters.text}
        onChange={(event) => onFilter('text', event.target.value)}
        data-testid="staff-users-filter-text"
      />
      {/* Customer admins list customers only - no roles or permissions to filter by. */}
      {!isCustomerAdmin && (
        <Form.Select
          size="sm"
          className="staff-filter-select"
          aria-label={t('staff_col_staff')}
          value={filters.role}
          onChange={(event) =>
            onFilter('role', event.target.value as Filters['role'])
          }
          data-testid="staff-users-filter-role"
        >
          <option value="">{t('staff_filter_all_roles')}</option>
          <option value="superuser">{t('staff_badge_superuser')}</option>
          <option value="staff">{t('staff_badge_staff')}</option>
          <option value="user">{t('staff_badge_user')}</option>
        </Form.Select>
      )}
      <Form.Select
        size="sm"
        className="staff-filter-select"
        aria-label={t('staff_col_active')}
        value={filters.active}
        onChange={(event) =>
          onFilter('active', event.target.value as Filters['active'])
        }
        data-testid="staff-users-filter-active"
      >
        <option value="">{t('staff_filter_all_states')}</option>
        <option value="active">{t('staff_badge_active')}</option>
        <option value="inactive">{t('staff_badge_inactive')}</option>
      </Form.Select>
      <Form.Select
        size="sm"
        className="staff-filter-select"
        aria-label={t('staff_col_two_factor')}
        value={filters.twoFactor}
        onChange={(event) =>
          onFilter('twoFactor', event.target.value as Filters['twoFactor'])
        }
        data-testid="staff-users-filter-two-factor"
      >
        <option value="">{t('staff_filter_two_factor_any')}</option>
        <option value="on">{t('staff_filter_two_factor_on')}</option>
        <option value="off">{t('staff_filter_two_factor_off')}</option>
      </Form.Select>
      <Form.Select
        size="sm"
        className="staff-filter-select"
        aria-label={t('staff_col_session')}
        value={filters.session}
        onChange={(event) =>
          onFilter('session', event.target.value as Filters['session'])
        }
        data-testid="staff-users-filter-session"
      >
        <option value="">{t('staff_filter_session_any')}</option>
        <option value="in">{t('staff_filter_logged_in')}</option>
        <option value="out">{t('staff_filter_logged_out')}</option>
      </Form.Select>
      {!isCustomerAdmin && (
        <Form.Select
          size="sm"
          className="staff-filter-select staff-filter-select--narrow"
          aria-label={t('staff_col_permissions')}
          value={filters.permission}
          onChange={(event) => onFilter('permission', event.target.value)}
          data-testid="staff-users-filter-permission"
        >
          <option value="">{t('staff_filter_all_permissions')}</option>
          {permissionDefs.map((def) => (
            <option key={def.code} value={def.code}>
              {def.label}
            </option>
          ))}
        </Form.Select>
      )}
      {filtersActive && (
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={onClear}
          data-testid="staff-users-filter-clear"
        >
          <XLg className="me-1" />
          {t('staff_filter_clear')}
        </Button>
      )}
      <small className="text-muted ms-auto" data-testid="staff-users-count">
        {t('staff_filter_count', { shown, total })}
      </small>
    </div>
  );
};
