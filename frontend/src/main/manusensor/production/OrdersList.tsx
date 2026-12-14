import { useEffect, useMemo, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { ArrowClockwise } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../../hooks/CoreAuthProvider';
import PanelCard from '../../../components/ui/kit/PanelCard';
import PillButton from '../../../components/ui/kit/PillButton';
import SearchableDataTable, { type SearchableColumn } from '../../../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../../../components/ui/kit/SegmentedControl';
import { byNumberNullsLast } from '../../../components/ui/kit/sortNullsLast';
import { formatDate } from '../../dateFormat';
import { werkCall } from './werkCall';
import { ORDER_STATUSES, ORDERS_URL, type OrderStatus, type WerkOrder } from './werkApi';

/** Done of an order in the list: the app's complete entries plus the sensors made on paper. */
const doneOf = (order: WerkOrder) => (order.eintraege_erfasst ?? 0) + (order.produziert_papier ?? 0);

export const orderTitle = (order: WerkOrder) =>
  [order.nr, order.projekt, order.objekt].filter((part) => part != null && part !== '').join(' · ') ||
  order.auftrag_id;

const Progress = ({ order }: { order: WerkOrder }) => {
  const { t } = useTranslation();
  const total = order.anzahl_sensoren ?? 0;
  const done = Math.min(doneOf(order), total || doneOf(order));
  return (
    <span className="mp-list-progress">
      <span className="mp-bar">
        {/* The share as width: the one dynamic value. */}
        <span className="mp-bar-fill mp-bar-fill--done" style={{ width: `${total ? (100 * done) / total : 0}%` }} />
      </span>
      <span>{t('mp_sensors_done', { done, total })}</span>
    </span>
  );
};

/**
 * The production orders ("PA: dm"): to produce, produced or all - a row
 * opens the order's protocol.
 */
const OrdersList = ({ onOpen }: { onOpen: (order: WerkOrder) => void }) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const [status, setStatus] = useState<OrderStatus>('zu Produzieren');
  const [round, setRound] = useState(0);
  /** The answer for a filter and load round - another one asked: still loading. */
  const [answer, setAnswer] = useState<{ key: string; orders: WerkOrder[]; error: string | null } | null>(null);
  const key = `${status}#${round}`;

  useEffect(() => {
    let alive = true;
    void werkCall<{ auftraege: WerkOrder[] }>(auth, 'get', ORDERS_URL, undefined, { status }).then((result) => {
      if (alive) {
        setAnswer(
          result.ok
            ? { key, orders: result.data.auftraege, error: null }
            : { key, orders: [], error: result.meldung },
        );
      }
    });
    return () => {
      alive = false;
    };
  }, [auth, key, status]);
  const current = answer?.key === key ? answer : null;
  const orders = current?.orders ?? null;
  const error = current?.error ?? null;

  const columns = useMemo(
    (): SearchableColumn<WerkOrder>[] => [
      {
        id: 'auftrag',
        name: t('mp_list_order'),
        selector: (order) => orderTitle(order),
        cell: (order) => <strong>{orderTitle(order)}</strong>,
        sortable: true,
        grow: 3,
      },
      { id: 'typ', name: t('mp_list_type'), selector: (order) => order.dm_typ ?? '', sortable: true },
      {
        id: 'fortschritt',
        name: t('mp_list_progress'),
        cell: (order) => <Progress order={order} />,
        sortable: true,
        sortFunction: byNumberNullsLast((order: WerkOrder) =>
          order.anzahl_sensoren ? doneOf(order) / order.anzahl_sensoren : null,
        ),
        searchText: (order) => `${doneOf(order)} ${order.anzahl_sensoren ?? ''}`,
        grow: 2,
      },
      {
        id: 'liefertermin',
        name: t('mp_list_delivery'),
        selector: (order) => order.liefertermin ?? '',
        cell: (order) => (order.liefertermin ? formatDate(order.liefertermin, 'date') : '–'),
        searchText: (order) => (order.liefertermin ? formatDate(order.liefertermin, 'date') : ''),
        sortable: true,
      },
    ],
    [t],
  );

  return (
    <PanelCard
      title={t('mp_orders_title')}
      testId="production-orders"
      foldable={false}
      actions={
        <PillButton
          icon={<ArrowClockwise aria-hidden />}
          label={t('mp_reload')}
          onClick={() => setRound((n) => n + 1)}
          testId="production-orders-reload"
        />
      }
    >
      {error && <div className="ms-notice ms-notice--error">{error}</div>}
      {orders == null ? (
        <Spinner size="sm" />
      ) : (
        <SearchableDataTable
          columns={columns}
          data={orders}
          keyField="id"
          testId="production-orders-table"
          labels={{
            placeholder: t('mp_search'),
            count: (shown, total) => t('mp_search_count', { shown, total }),
            noMatches: t('mp_no_orders'),
          }}
          noDataComponent={<p className="mp-muted">{t('mp_no_orders')}</p>}
          toolbar={
            <SegmentedControl
              options={ORDER_STATUSES.map((value) => ({ value, label: t(`mp_status_${ORDER_STATUSES.indexOf(value)}`) }))}
              value={status}
              onChange={(value) => setStatus(value as OrderStatus)}
              testId="production-status"
            />
          }
          onRowClicked={onOpen}
          pointerOnHover
          highlightOnHover
          mobileColumns={['auftrag', 'fortschritt']}
        />
      )}
    </PanelCard>
  );
};

export default OrdersList;
