import { useEffect, useState, type ReactNode } from 'react';
import { type TableColumn } from 'react-data-table-component';
import SearchableDataTable from '../components/ui/kit/SearchableDataTable';
import { useTranslation } from 'react-i18next';
import {
  locationOffRowStyle,
  useLocationFlags,
  type LocationFlags,
} from '../components/location/locationFlags';
import { useLocationAccounts } from '../components/location/LocationAccount';
import { repeatedTestId } from '../testIds';
import { deviceColumns, locationColumns } from './deviceStatisticsColumns';
import type { StatisticsDevice, StatisticsLocation } from './deviceStatisticsData';

/* The device and location tables of the device statistics (DeviceStatisticsView.tsx). */

/** Dense rows are the point of this page - don't waste card height. */
const COMPACT_TABLE_STYLES = {
  rows: { style: { minHeight: '30px' } },
  cells: { style: { padding: '3px 8px' } },
  headCells: { style: { padding: '4px 8px', fontSize: '12px' } },
};

/** Small heading above one list inside a tab. */
export const ListSection = ({
  title,
  children,
  testKey,
}: {
  title: string;
  children: ReactNode;
  /** data-test-key of the section (src/testIds.ts). */
  testKey: string;
}) => (
  <div className="mb-3" {...repeatedTestId('device-stats-list', testKey)}>
    <div className="device-stats-section-title">{title}</div>
    {children}
  </div>
);

/** Re-render the relative "last measurement" labels every 30 s. */
const useNow = (intervalMs = 30_000) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
};

/** A list without rows. */
const EmptyList = ({ testKey }: { testKey: string }) => {
  const { t } = useTranslation();
  return (
    <div
      className="small text-muted py-2"
      {...repeatedTestId('device-stats-list-empty', testKey)}
    >
      {t('device_stats_empty')}
    </div>
  );
};

/** The compact, paginated, optionally selectable table both lists share. */
const StatisticsTable = <T,>({
  rows,
  columns,
  selectable,
  selectionKey,
  onSelectionChange,
  isOff,
}: {
  rows: T[];
  columns: TableColumn<T>[];
  selectable: boolean;
  selectionKey?: string;
  onSelectionChange?: (rows: T[]) => void;
  /** The row's location is switched off: the striped row (locationFlags.tsx). */
  isOff: (row: T) => boolean;
}) => (
  <SearchableDataTable
    key={selectionKey}
    columns={columns}
    data={rows}
    hideSearch
    dense
    customStyles={COMPACT_TABLE_STYLES}
    selectableRows={selectable}
    selectableRowsHighlight
    conditionalRowStyles={[locationOffRowStyle(isOff)]}
    onSelectedRowsChange={(state: { selectedRows: T[] }) =>
      onSelectionChange?.(state.selectedRows)
    }
    pagination
    paginationPerPage={8}
    paginationRowsPerPageOptions={[8, 15, 25, 50]}
  />
);

/** The shared device table (device, type, chip id, location, last measurement). */
export const DeviceList = ({
  rows,
  selectable = false,
  selectionKey,
  onSelectionChange,
  showAdminEdit = false,
  testKey,
}: {
  rows: StatisticsDevice[];
  selectable?: boolean;
  selectionKey?: string;
  onSelectionChange?: (rows: StatisticsDevice[]) => void;
  showAdminEdit?: boolean;
  /** data-test-key of the list's empty state (src/testIds.ts). */
  testKey: string;
}) => {
  const { t } = useTranslation();
  const now = useNow();
  // The device's location switched off: the striped row (locationFlags.tsx).
  const { flagsOf, isOff } = useLocationFlags(
    rows.map((row) => row.location_id),
  );

  if (!rows.length) {
    return <EmptyList testKey={testKey} />;
  }

  return (
    <StatisticsTable
      rows={rows}
      columns={deviceColumns(t, now, flagsOf, showAdminEdit)}
      selectable={selectable}
      selectionKey={selectionKey}
      onSelectionChange={onSelectionChange}
      isOff={(row) => isOff(row.location_id)}
    />
  );
};

/** The shared location table (location, device count, measure points, Lageplan, status). */
export const LocationList = ({
  rows,
  selectable = false,
  selectionKey,
  onSelectionChange,
  showAdminEdit = false,
  onTogglePurgeable,
  purgeBusy = {},
  testKey,
}: {
  rows: StatisticsLocation[];
  selectable?: boolean;
  selectionKey?: string;
  onSelectionChange?: (rows: StatisticsLocation[]) => void;
  showAdminEdit?: boolean;
  /** Shows the "purgeable" column with a mark/unmark button per row. */
  onTogglePurgeable?: (row: StatisticsLocation) => void;
  /** Location ids whose flag is being saved. */
  purgeBusy?: Record<number, boolean>;
  /** data-test-key of the list's empty state (src/testIds.ts). */
  testKey: string;
}) => {
  const { t } = useTranslation();
  const now = useNow();
  const { flagsOf } = useLocationFlags(rows.map((row) => row.id));
  const accounts = useLocationAccounts();
  // The store (toggles of this visit included) - until it answers, the snapshot's mark.
  const flagsFor = (row: StatisticsLocation): LocationFlags =>
    flagsOf(row.id) ?? {
      notifications_disabled: null,
      purgeable: row.purgeable ?? null,
    };
  const purgeableOf = (row: StatisticsLocation) =>
    flagsFor(row).purgeable === true;

  if (!rows.length) {
    return <EmptyList testKey={testKey} />;
  }

  const purgeToggle = onTogglePurgeable
    ? { onToggle: onTogglePurgeable, busy: purgeBusy, purgeableOf }
    : null;

  return (
    <StatisticsTable
      rows={rows}
      columns={locationColumns(t, now, flagsFor, purgeToggle, showAdminEdit, accounts)}
      selectable={selectable}
      selectionKey={selectionKey}
      onSelectionChange={onSelectionChange}
      isOff={(row) => {
        const flags = flagsFor(row);
        return (
          flags.notifications_disabled === true || flags.purgeable === true
        );
      }}
    />
  );
};
