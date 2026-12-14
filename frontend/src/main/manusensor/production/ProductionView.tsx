import { Spinner } from 'react-bootstrap';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import ManuSensorTabs from './ManuSensorTabs';
import OrderSheet from './OrderSheet';
import OrdersList from './OrdersList';
import { useWerkMe } from './useWerkMe';
import '../ManuSensorView.css';
import './ProductionView.css';

/**
 * /manusensor/produktion/ - the manuSensor app's Produktion area in the
 * browser: the digital production record dm (docs/specs/fertigung.md). The
 * production orders, then an order's protocol sheet by sheet (?auftrag=<id>):
 * the rolls in the machine, ①②③ and the Metrierung of each band (typed or
 * from the measuring module), release of a full sheet. Factory accounts only
 * (GET /v1/werk/ich/), as the app.
 */
const ProductionView = () => {
  const { t } = useTranslation();
  const werk = useWerkMe();
  const [searchParams, setSearchParams] = useSearchParams();
  const orderId = searchParams.get('auftrag');

  const open = (id: string | null) =>
    setSearchParams((params) => {
      if (id) {
        params.set('auftrag', id);
      } else {
        params.delete('auftrag');
      }
      return params;
    });

  return (
    <div className="ms-page mp-page" data-testid="page-production-dm">
      <header className="ms-header">
        <h1>{t('mp_title')}</h1>
        <p className="ms-muted">{t('mp_subtitle')}</p>
      </header>
      {werk.phase === 'loading' && <Spinner size="sm" />}
      {werk.phase === 'kein_werk' && (
        <div className="ms-notice ms-notice--error" data-testid="production-not-factory">
          <span>{t('mp_not_factory')}</span>
        </div>
      )}
      {werk.phase === 'error' && (
        <div className="ms-notice ms-notice--error" data-testid="production-me-error">
          <span>{werk.meldung}</span>
        </div>
      )}
      {werk.phase === 'ok' && (
        <>
          <ManuSensorTabs active="produktion" />
          {orderId ? (
            <OrderSheet key={orderId} orderId={orderId} me={werk.me} onBack={() => open(null)} />
          ) : (
            <OrdersList onOpen={(order) => open(order.id)} />
          )}
        </>
      )}
    </div>
  );
};

export default ProductionView;
