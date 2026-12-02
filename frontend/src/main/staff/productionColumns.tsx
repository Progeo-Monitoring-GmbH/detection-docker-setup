import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckLg,
  ExclamationTriangle,
  Wrench,
  XLg,
} from 'react-bootstrap-icons';
import {
  ROW_CLICK,
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { byNumberNullsLast } from '../../components/ui/kit/sortNullsLast';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import {
  formatMeters,
  formatReading,
  MEASURES,
  orderLabel,
  orderNumber,
  share,
  type FlaggedEntry,
  type ProductionOrder,
  type ProductionRoll,
  type QsStatus,
} from './production';

/** Sets the QS check of these sensor records. */
export type DecideQs = (ids: string[], qs: QsStatus) => void;

const Progress = ({ value, testId }: { value: number; testId?: string }) => (
  <span className="pr-progress" data-testid={testId}>
    <span
      className="pr-progress-bar"
      style={{ width: `${Math.round(value * 100)}%` }}
    />
  </span>
);

const QsBadge = ({ entry }: { entry: FlaggedEntry }) => {
  const { t } = useTranslation();
  if (!entry.qs) {
    return <span className="pr-qs pr-qs--draft">{t('pr_qs_draft')}</span>;
  }
  const kind = { OK: 'ok', Nacharbeit: 'rework', Prüfen: 'open' }[
    entry.qs.status
  ];
  const title = entry.qs.manuell
    ? t('pr_qs_by', {
        user: entry.qs.von ?? '–',
        date: formatDate(entry.qs.am),
      })
    : t('pr_qs_automatic');
  return (
    <span className={`pr-qs pr-qs--${kind}`} title={title}>
      {t(`pr_qs_${kind}`)}
      {entry.qs.manuell && entry.qs.status !== 'Prüfen' ? ' ✓' : ''}
    </span>
  );
};

/** One icon button of a row's QS actions. */
const QsButton = ({
  label,
  testId,
  row,
  disabled,
  onClick,
  children,
}: {
  label: string;
  testId: string;
  row: FlaggedEntry;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) => (
  <button
    type="button"
    className="progeo-icon-button"
    title={label}
    aria-label={label}
    disabled={disabled}
    onClick={onClick}
    {...repeatedTestId(testId, row.sensor_record_id)}
  >
    {children}
  </button>
);

/** A released sensor's QS buttons: OK, rework and - after a manual decision - undo. */
const QsRowActions = ({
  row,
  busy,
  decide,
}: {
  row: FlaggedEntry;
  busy: boolean;
  decide: DecideQs;
}) => {
  const { t } = useTranslation();
  const set = (qs: QsStatus) => () => decide([row.sensor_record_id], qs);
  return (
    <span className="pr-row-actions">
      <QsButton
        label={t('pr_qs_set_ok')}
        testId="production-qs-ok"
        row={row}
        disabled={busy || row.qs?.status === 'OK'}
        onClick={set('OK')}
      >
        <CheckLg size={14} />
      </QsButton>
      <QsButton
        label={t('pr_qs_set_rework')}
        testId="production-qs-rework"
        row={row}
        disabled={busy || row.qs?.status === 'Nacharbeit'}
        onClick={set('Nacharbeit')}
      >
        <Wrench size={13} />
      </QsButton>
      {row.qs?.manuell && (
        <QsButton
          label={t('pr_qs_undo')}
          testId="production-qs-undo"
          row={row}
          disabled={busy}
          onClick={set('Prüfen')}
        >
          <XLg size={12} />
        </QsButton>
      )}
    </span>
  );
};

/** Order and sensor of a flagged entry. */
const flaggedIdentityColumns = (
  kind: 'bad' | 'warning',
  t: TFunction,
): SearchableColumn<FlaggedEntry>[] => [
  {
    id: 'auftrag',
    name: t('pr_col_order'),
    selector: (row) => row.auftrag_id,
    format: (row) => orderNumber(row.auftrag_id),
    sortable: true,
    width: '110px',
  },
  {
    id: 'sensor',
    name: t('pr_col_sensor'),
    selector: (row) => row.sensor,
    cell: (row) => (
      <span
        className="fw-bold"
        {...repeatedTestId(`production-${kind}-sensor`, row.sensor_record_id)}
      >
        dm {Number(row.sensor)}
      </span>
    ),
    searchText: (row) => `dm ${Number(row.sensor)} ${row.sensor}`,
    sortable: true,
    width: '100px',
  },
];

/** One column per measured resistance, coloured by its flag. */
const measureColumns = (
  t: TFunction,
  locale: string,
): SearchableColumn<FlaggedEntry>[] =>
  MEASURES.map((name): SearchableColumn<FlaggedEntry> => ({
    id: name,
    name: t(`pr_col_${name}`),
    selector: (row) => row.werte[name].ohm ?? -1,
    cell: (row) => (
      <span className={`pr-value pr-value--${row.werte[name].flag}`}>
        {formatReading(row.werte[name], locale, t('pr_open'))}
      </span>
    ),
    searchText: (row) => formatReading(row.werte[name], locale, t('pr_open')),
    sortFunction: byNumberNullsLast((row: FlaggedEntry) => row.werte[name].ohm),
    sortable: true,
    right: true,
  }));

/** When, by whom and on which sheet the sensor was recorded. */
const flaggedRecordColumns = (
  t: TFunction,
): SearchableColumn<FlaggedEntry>[] => [
  {
    id: 'erfasst_am',
    name: t('pr_col_recorded'),
    selector: (row) => row.erfasst_am,
    cell: (row) => (
      <span className="fw-bold">{formatDate(row.erfasst_am)}</span>
    ),
    searchText: (row) => formatDate(row.erfasst_am),
    sortable: true,
    grow: 1.3,
  },
  {
    id: 'kuerzel',
    name: t('pr_col_initials'),
    selector: (row) => row.kuerzel ?? '',
    format: (row) => row.kuerzel ?? '–',
    sortable: true,
    width: '80px',
  },
  {
    id: 'blatt',
    name: t('pr_col_sheet'),
    selector: (row) => row.blatt ?? 0,
    cell: (row) =>
      row.blatt == null ? (
        <span className="text-muted">{t('pr_sheet_draft')}</span>
      ) : (
        <span title={row.bestaetigt ? t('pr_confirmed_hint') : undefined}>
          {row.blatt}
          {row.bestaetigt && <CheckLg className="ms-1" size={12} />}
        </span>
      ),
    sortable: true,
    width: '80px',
  },
];

/** The QS status and its buttons (drafts have no QS check yet). */
const qsColumns = (
  t: TFunction,
  busy: boolean,
  decide: DecideQs,
): SearchableColumn<FlaggedEntry>[] => [
  {
    id: 'qs',
    name: t('pr_col_qs'),
    selector: (row) => row.qs?.status ?? '',
    cell: (row) => <QsBadge entry={row} />,
    searchText: (row) => (row.qs ? row.qs.status : t('pr_qs_draft')),
    sortable: true,
    width: '120px',
  },
  {
    id: 'actions',
    name: '',
    width: '120px',
    ignoreRowClick: true,
    cell: (row) =>
      row.blatt == null ? null : (
        <QsRowActions row={row} busy={busy} decide={decide} />
      ),
  },
];

/** The columns of the tables of sensors with bad values or with warnings. */
export const flaggedColumns = (
  kind: 'bad' | 'warning',
  t: TFunction,
  locale: string,
  busy: boolean,
  decide: DecideQs,
): SearchableColumn<FlaggedEntry>[] => [
  ...flaggedIdentityColumns(kind, t),
  ...measureColumns(t, locale),
  ...flaggedRecordColumns(t),
  ...qsColumns(t, busy, decide),
];

/** A right-aligned count of an order, highlighted while it isn't zero. */
const orderCountColumn = (
  id: 'fehler' | 'warnungen' | 'qs_offen',
  name: string,
  className: string,
): SearchableColumn<ProductionOrder> => ({
  id,
  name,
  selector: (row) => row[id],
  cell: (row) => (
    <span className={row[id] ? className : undefined}>{row[id]}</span>
  ),
  sortable: true,
  right: true,
});

/** The order and how far its recording is. */
const orderProgressColumns = (
  t: TFunction,
): SearchableColumn<ProductionOrder>[] => [
  {
    id: 'auftrag',
    name: t('pr_col_order'),
    selector: (row) => row.nr ?? 0,
    cell: (row) => (
      <span
        className="fw-bold"
        {...ROW_CLICK}
        {...repeatedTestId('production-order-row', row.id)}
      >
        {orderLabel(row)}
      </span>
    ),
    searchText: (row) => `${orderLabel(row)} ${row.auftrag_id}`,
    sortable: true,
    grow: 2,
  },
  {
    id: 'fortschritt',
    name: t('pr_col_progress'),
    selector: (row) => share(row.erfasst, row.gesamt),
    cell: (row) => (
      <span className="pr-progress-cell" {...ROW_CLICK}>
        <Progress value={share(row.erfasst, row.gesamt)} />
        <span className="small text-muted" {...ROW_CLICK}>
          {row.erfasst} / {row.gesamt ?? '?'}
        </span>
      </span>
    ),
    sortable: true,
    grow: 1.5,
  },
  {
    id: 'blaetter',
    name: t('pr_col_sheets'),
    selector: (row) => row.blaetter_freigegeben,
    format: (row) => `${row.blaetter_freigegeben} / ${row.blaetter ?? '?'}`,
    sortable: true,
    right: true,
  },
];

/** The columns of the orders table. */
export const orderColumns = (
  t: TFunction,
): SearchableColumn<ProductionOrder>[] => [
  ...orderProgressColumns(t),
  orderCountColumn('fehler', t('pr_col_bad'), 'pr-count--bad'),
  orderCountColumn('warnungen', t('pr_col_warnings'), 'pr-count--warn'),
  orderCountColumn('qs_offen', t('pr_col_qs_open'), 'fw-bold'),
  {
    id: 'zuletzt',
    name: t('pr_col_last'),
    selector: (row) => row.zuletzt ?? '',
    cell: (row) => (
      <span className="fw-bold">
        {row.zuletzt ? formatDate(row.zuletzt) : '–'}
      </span>
    ),
    sortable: true,
    grow: 1.3,
  },
];

/** The roll, its type and how much of it is left. */
const rollStockColumns = (
  t: TFunction,
  locale: string,
): SearchableColumn<ProductionRoll>[] => [
  {
    id: 'nummer',
    name: t('pr_col_roll'),
    selector: (row) => row.nummer,
    cell: (row) => (
      <span
        className="fw-bold"
        {...repeatedTestId('production-roll', row.nummer)}
      >
        {row.nummer}
      </span>
    ),
    searchText: (row) => row.nummer,
    sortable: true,
  },
  {
    id: 'typ',
    name: t('pr_col_roll_type'),
    selector: (row) => row.typ,
    format: (row) =>
      `${t(`pr_${row.typ}`)}${row.kabeltyp ? ` · ${row.kabeltyp}` : ''}`,
    sortable: true,
    grow: 1.3,
  },
  {
    id: 'rest',
    name: t('pr_col_rest'),
    selector: (row) => row.rest_m ?? -1,
    cell: (row) =>
      row.leer ? (
        <span className="pr-qs pr-qs--draft">{t('pr_roll_empty')}</span>
      ) : (
        <span className="pr-progress-cell">
          <Progress value={share(row.rest_m ?? 0, row.nennlaenge_m)} />
          <span className="small">
            <b>{formatMeters(row.rest_m, locale)}</b> /{' '}
            {formatMeters(row.nennlaenge_m, locale)}
          </span>
        </span>
      ),
    sortFunction: byNumberNullsLast((row: ProductionRoll) =>
      row.leer ? 0 : row.rest_m,
    ),
    sortable: true,
    grow: 1.6,
  },
];

/** The roll's last use: date, order and user. */
const RollLastUse = ({ row }: { row: ProductionRoll }) =>
  row.zuletzt ? (
    <span>
      <b>{formatDate(row.zuletzt.am)}</b>
      <span className="small text-muted d-block">
        {[
          row.zuletzt.auftrag_id && orderNumber(row.zuletzt.auftrag_id),
          row.zuletzt.benutzer,
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </span>
  ) : (
    '–'
  );

/** How the roll was used: its sensors, last use and photos. */
const rollUsageColumns = (t: TFunction): SearchableColumn<ProductionRoll>[] => [
  {
    id: 'sensoren',
    name: t('pr_col_roll_sensors'),
    selector: (row) => row.sensoren,
    sortable: true,
    right: true,
  },
  {
    id: 'zuletzt',
    name: t('pr_col_last'),
    selector: (row) => row.zuletzt?.am ?? '',
    cell: (row) => <RollLastUse row={row} />,
    searchText: (row) =>
      `${row.zuletzt?.auftrag_id ?? ''} ${row.zuletzt?.benutzer ?? ''}`,
    sortable: true,
    grow: 1.6,
  },
  {
    id: 'fotos',
    name: t('pr_col_photos'),
    selector: (row) => row.fotos.length,
    cell: (row) =>
      row.fotos.length ? (
        row.fotos.length
      ) : (
        <span className="pr-count--warn" title={t('pr_roll_no_photo')}>
          <ExclamationTriangle size={12} /> 0
        </span>
      ),
    sortable: true,
    right: true,
    width: '80px',
  },
];

/** The columns of the rolls table. */
export const rollColumns = (
  t: TFunction,
  locale: string,
): SearchableColumn<ProductionRoll>[] => [
  ...rollStockColumns(t, locale),
  ...rollUsageColumns(t),
];
