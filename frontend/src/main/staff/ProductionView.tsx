import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import KpiStrip from '../../components/ui/kit/KpiStrip';
import PanelCard from '../../components/ui/kit/PanelCard';
import {
  FlaggedPanel,
  MetersChartPanel,
  OrdersPanel,
  ProductionHeader,
  productionKpis,
  RollsPanel,
} from './ProductionParts';
import { useProductionOverview } from './useProductionOverview';
import './StaffInsights.css';
import './ProductionView.css';

/**
 * /staff/production/ - how the factory's production of dm sensors is going
 * (the manuSensor app's Produktion area, docs/specs/fertigung.md): the figures and
 * meters per day, the sensors with bad values and those with warnings - and
 * their QS check, which counts for the production bonus - the orders and the
 * rolls. Staff only (as GET /v1/werk/produktion/).
 */
const ProductionView = () => {
  const { t, i18n } = useTranslation();
  const { order, setOrder, data, selected, setSelected, busy, decide } =
    useProductionOverview();

  const flagged = data?.auffaellig ?? [];
  const bad = flagged.filter((row) => row.stufe === 'fehler');
  const warnings = flagged.filter((row) => row.stufe === 'warnung');
  const qs = { selected, setSelected, busy, decide };

  return (
    <div className="staff-insights pr-page" data-testid="page-production">
      <ProductionHeader data={data} order={order} setOrder={setOrder} />
      {data === null ? (
        <Spinner size="sm" />
      ) : (
        <>
          <PanelCard
            bodyClassName="staff-insights-strip"
            testId="production-kpis"
          >
            <KpiStrip
              tiles={productionKpis(data.kennzahlen, t, i18n.language)}
            />
          </PanelCard>
          <MetersChartPanel data={data} />
          <FlaggedPanel
            kind="bad"
            rows={bad}
            title={t('pr_bad_title', { count: bad.length })}
            hint={t('pr_bad_hint')}
            testId="production-bad"
            {...qs}
          />
          <FlaggedPanel
            kind="warning"
            rows={warnings}
            title={t('pr_warnings_title', { count: warnings.length })}
            hint={t('pr_warnings_hint')}
            testId="production-warnings"
            {...qs}
          />
          <OrdersPanel
            orders={data.auftraege}
            order={order}
            setOrder={setOrder}
          />
          <RollsPanel rolls={data.rollen} />
        </>
      )}
    </div>
  );
};

export default ProductionView;
