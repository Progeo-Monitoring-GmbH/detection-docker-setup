import { useMemo } from 'react';
import { Badge, Form } from 'react-bootstrap';
import type { TableColumn } from 'react-data-table-component';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { repeatedTestId } from '../testIds';
import {
  LocationFlagIcons,
  type LocationFlags,
} from '../components/location/locationFlags';
import { locationPagePath } from './portalNav';
import type { NotificationLocation } from './NotificationLocationsPanelData';

type Column = TableColumn<NotificationLocation>;

/** Name (with the location's flags and link), project number and city. */
const locationColumn = (
  t: TFunction,
  flagsFor: (row: NotificationLocation) => LocationFlags,
): Column => ({
  name: t('notification_locations_col_location'),
  selector: (row) => row.name ?? '',
  sortable: true,
  minWidth: '180px',
  wrap: true,
  cell: (row) => (
    <div className="small">
      <LocationFlagIcons
        flags={flagsFor(row)}
        testKey={`notification-${row.id}`}
      />
      <Link
        to={locationPagePath(row)}
        {...repeatedTestId('notification-locations-link', row.id)}
      >
        {row.name || '–'}
      </Link>
      {row.project_id != null && (
        <span className="text-muted"> #{row.project_id}</span>
      )}
      {row.city && <span className="text-muted d-block">{row.city}</span>}
    </div>
  ),
});

const accountColumn = (t: TFunction): Column => ({
  name: t('notification_locations_col_account'),
  selector: (row) => row.account_name ?? '',
  sortable: true,
  minWidth: '140px',
  wrap: true,
  cell: (row) => <span className="small">{row.account_name || '–'}</span>,
});

/** A count as a badge - a muted 0 when there is none. */
const countColumn = (
  name: string,
  value: (row: NotificationLocation) => number,
  width: string,
  badge: { bg: string; text?: 'dark' },
): Column => ({
  name,
  selector: value,
  sortable: true,
  width,
  cell: (row) =>
    value(row) ? (
      <Badge bg={badge.bg} text={badge.text}>
        {value(row)}
      </Badge>
    ) : (
      <span className="notification-locations-muted">0</span>
    ),
});

/** The notifications switch (on: notifications are sent). */
const switchColumn = (
  t: TFunction,
  busy: Record<number, boolean>,
  toggle: (row: NotificationLocation) => void,
): Column => ({
  name: t('notification_locations_col_switch'),
  selector: (row) => (row.notifications_disabled ? 0 : 1),
  sortable: true,
  width: '170px',
  cell: (row) => (
    <Form.Check
      type="switch"
      id={`notification-location-switch-${row.id}`}
      className="notification-locations-switch"
      checked={!row.notifications_disabled}
      disabled={Boolean(busy[row.id])}
      onChange={() => toggle(row)}
      label={
        row.notifications_disabled
          ? t('notification_locations_off')
          : t('notification_locations_on')
      }
      {...repeatedTestId('notification-locations-switch', row.id)}
    />
  ),
});

/** The table's columns: location, account, open cases, withheld, switch. */
const useNotificationLocationColumns = (
  busy: Record<number, boolean>,
  flagsFor: (row: NotificationLocation) => LocationFlags,
  toggle: (row: NotificationLocation) => void,
) => {
  const { t } = useTranslation();
  return useMemo<Column[]>(
    () => [
      locationColumn(t, flagsFor),
      accountColumn(t),
      countColumn(
        t('notification_locations_col_open_cases'),
        (row) => row.open_cases,
        '120px',
        { bg: 'warning', text: 'dark' },
      ),
      countColumn(
        t('notification_locations_col_withheld'),
        (row) => row.withheld_last_week,
        '150px',
        { bg: 'secondary' },
      ),
      switchColumn(t, busy, toggle),
    ],
    [busy, flagsFor, t, toggle],
  );
};

export default useNotificationLocationColumns;
