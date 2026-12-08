import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import type { TFunction } from 'i18next';
import type { PickableLocation } from '../components/location/LocationPicker';
import {
  LOCATION_OFF_CLASS,
  ReadinessBadge,
  useLocationFlags,
} from '../components/location/locationFlags';
import {
  locationAccountColumn,
  useLocationAccounts,
} from '../components/location/LocationAccount';
import KpiStrip from '../components/ui/kit/KpiStrip';
import PanelCard from '../components/ui/kit/PanelCard';
import SearchableDataTable, {
  ROW_CLICK,
  type SearchableColumn,
} from '../components/ui/kit/SearchableDataTable';
import { formatDate } from './dateFormat';
import { LEVELS, countLevels } from './locationChecklistModel';
import type { OverviewRow } from './locationChecklistModel';

type Column = SearchableColumn<OverviewRow>;

const scoreColumn = (t: TFunction): Column => ({
  id: 'score',
  name: t('readiness_column_score'),
  width: '90px',
  sortable: true,
  selector: (row) => row.score ?? -1,
  cell: (row) =>
    row.score == null ? (
      <span className="text-muted">–</span>
    ) : (
      <ReadinessBadge score={row.score} testKey={`overview-${row.id}`} />
    ),
  searchText: (row) =>
    row.level
      ? t(`readiness_level_${row.level}`)
      : t('readiness_never_checked'),
});

const locationColumn = (t: TFunction): Column => ({
  id: 'location',
  name: t('readiness_column_location'),
  grow: 2,
  sortable: true,
  selector: (row) => row.name ?? '',
  cell: (row) => (
    <span {...ROW_CLICK}>
      {row.name || `#${row.id}`}
      {row.project_id != null && (
        <span className="text-muted ms-2">#{row.project_id}</span>
      )}
    </span>
  ),
  searchText: (row) =>
    `${row.name ?? ''} ${row.project_id ?? ''} ${row.city ?? ''}`,
});

const openColumn = (t: TFunction): Column => {
  const checkTitle = (key: string) => t(`readiness_check_${key}`);
  return {
    id: 'open',
    name: t('readiness_column_open'),
    grow: 3,
    cell: (row) => (
      <span className="checklist-open" {...ROW_CLICK}>
        {row.failed.slice(0, 4).map(checkTitle).join(' · ')}
        {row.failed.length > 4 && ` · +${row.failed.length - 4}`}
      </span>
    ),
    searchText: (row) => row.failed.map(checkTitle).join(' '),
  };
};

const checkedColumn = (t: TFunction): Column => ({
  id: 'checked',
  name: t('readiness_column_checked'),
  width: '150px',
  sortable: true,
  selector: (row) => row.at ?? '',
  cell: (row) => (
    <span {...ROW_CLICK}>{row.at ? formatDate(row.at) : '–'}</span>
  ),
});

const OFF_ROW_STYLES = [
  {
    when: (row: OverviewRow) => row.purgeable === true,
    classNames: [LOCATION_OFF_CLASS],
  },
];

/** One tile per level plus "never checked". */
const LevelTiles = ({ overview }: { overview: OverviewRow[] | null }) => {
  const { t } = useTranslation();
  const levelCounts = useMemo(() => countLevels(overview ?? []), [overview]);
  return (
    <>
      <KpiStrip
        testId="checklist-levels"
        tiles={[
          ...LEVELS.map((level) => ({
            label: t(`readiness_level_${level}`),
            value: String(levelCounts[level]),
            testId: `checklist-level-${level}`,
          })),
          {
            label: t('readiness_never_checked'),
            value: String(levelCounts.never),
            testId: 'checklist-level-never',
          },
        ]}
      />
      {levelCounts.never > 0 && (
        <div
          className="small text-muted mt-2"
          data-testid="checklist-never-hint"
        >
          {t('readiness_never_hint')}
        </div>
      )}
    </>
  );
};

/** Without a location: every location's stored score, a click opens its checklist. */
export const ChecklistOverview = ({
  overview,
  loading,
  selectLocation,
}: {
  overview: OverviewRow[] | null;
  loading: boolean;
  selectLocation: (location: PickableLocation) => void;
}) => {
  const { t } = useTranslation();
  const { names, canChange } = useLocationAccounts();
  // Superusers: the account column - its id comes with the location flags.
  const { flagsOf } = useLocationFlags(
    canChange ? (overview ?? []).map((row) => row.id) : [],
  );
  const columns = useMemo<Column[]>(
    () => [
      scoreColumn(t),
      locationColumn(t),
      ...(canChange
        ? [
            locationAccountColumn<OverviewRow>({
              t,
              names,
              canChange,
              refOf: (row) => ({
                id: row.id,
                name: row.name,
                accountId: flagsOf(row.id)?.account_id,
              }),
              testKey: (row) => `checklist-${row.id}`,
            }),
          ]
        : []),
      openColumn(t),
      checkedColumn(t),
    ],
    [canChange, flagsOf, names, t],
  );
  return (
    <PanelCard
      title={t('readiness_overview_title')}
      testId="checklist-overview"
    >
      {loading && !overview ? (
        <div className="text-center py-3">
          <Spinner animation="border" size="sm" />
        </div>
      ) : (
        <>
          <LevelTiles overview={overview} />
          <SearchableDataTable<OverviewRow>
            columns={columns}
            data={overview ?? []}
            dense
            pagination
            paginationPerPage={50}
            pointerOnHover
            highlightOnHover
            onRowClicked={(row) =>
              selectLocation({ id: row.id } as PickableLocation)
            }
            conditionalRowStyles={OFF_ROW_STYLES}
            // Highest score first (the "Wert" column, descending).
            defaultSortFieldId="score"
            defaultSortAsc={false}
            testId="checklist-overview-table"
            // Phones: score and object in the row, open checks and date in the expander.
            mobileColumns={['score', 'location']}
          />
        </>
      )}
    </PanelCard>
  );
};
