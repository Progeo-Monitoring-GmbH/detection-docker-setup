import type { TFunction } from 'i18next';
import type { SearchableColumn } from '../../components/ui/kit/SearchableDataTable';
import {
  ActionBadge,
  CurrentCell,
  LocationCell,
  MarginCell,
  MaxCell,
  ProposedCell,
  ThresholdCell,
  ValueHead,
  WarningsCell,
} from './ThresholdFineTuneCells';
import {
  ACTIONS,
  entryAction,
  expectedThreshold,
  type FineTuneEntry,
  initialThreshold,
  safetyMargin,
} from './thresholdFineTuneModel';

/** The table's columns - the cells read the picked thresholds from ChoiceContext. */
export const fineTuneColumns = (
  t: TFunction,
): SearchableColumn<FineTuneEntry>[] => [
  {
    id: 'location',
    name: t('ftt_col_location'),
    selector: (entry) => entry.name ?? '',
    sortable: true,
    // Narrow: the name truncates (full name on hover), the slider gets the room.
    grow: 1,
    minWidth: '130px',
    cell: (entry) => <LocationCell entry={entry} />,
    searchText: (entry) => `${entry.name ?? ''} ${entry.project_id ?? ''}`,
  },
  {
    id: 'action',
    name: t('ftt_col_action'),
    selector: (entry) => ACTIONS.indexOf(entryAction(entry)),
    sortable: true,
    cell: (entry) => <ActionBadge entry={entry} />,
    searchText: (entry) => t(`ftt_action_${entryAction(entry)}`),
  },
  {
    id: 'max',
    name: <ValueHead kind="max" label={t('ftt_col_max')} />,
    selector: (entry) => entry.max_value ?? -1,
    sortable: true,
    right: true,
    cell: (entry) => <MaxCell entry={entry} />,
  },
  {
    id: 'current',
    name: <ValueHead kind="current" label={t('ftt_col_current')} />,
    selector: (entry) => expectedThreshold(entry),
    sortable: true,
    right: true,
    cell: (entry) => <CurrentCell entry={entry} />,
  },
  {
    id: 'proposed',
    name: <ValueHead kind="proposed" label={t('ftt_col_proposed')} />,
    selector: (entry) => entry.scan_proposal?.proposed ?? entry.proposed ?? -1,
    sortable: true,
    right: true,
    cell: (entry) => <ProposedCell entry={entry} />,
  },
  {
    id: 'threshold',
    name: t('ftt_col_new'),
    // The widest column: the slider with its marks.
    grow: 4,
    minWidth: '320px',
    cell: (entry) => <ThresholdCell entry={entry} />,
  },
  {
    id: 'margin',
    name: t('ftt_col_margin'),
    selector: (entry) =>
      safetyMargin(initialThreshold(entry), entry.max_value) ?? -1e9,
    sortable: true,
    right: true,
    cell: (entry) => <MarginCell entry={entry} />,
  },
  {
    id: 'warnings',
    name: t('ftt_col_warnings'),
    selector: (entry) => entry.warnings.length,
    sortable: true,
    grow: 1.2,
    cell: (entry) => <WarningsCell entry={entry} />,
    searchText: (entry) => entry.warnings.join(' '),
  },
];
