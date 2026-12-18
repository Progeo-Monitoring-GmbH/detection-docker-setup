import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../../components/ui/kit/PanelCard';
import PillButton from '../../../components/ui/kit/PillButton';
import { OrderBars, OrderHeader, OrderNotices } from './OrderSheetHead';
import { ModuleSide, ReleaseDialogs, SheetNav } from './OrderSheetParts';
import RollDialog from './RollDialog';
import SheetTable from './SheetTable';
import { useOrderSession } from './useOrderSession';
import { useRollChoice } from './useRollChoice';
import { useSheetFocus } from './useSheetFocus';
import { useSheetModule } from './useSheetModule';
import { useSheetRelease } from './useSheetRelease';
import type { WerkMe } from './werkApi';

type OrderSheetProps = { orderId: string; me: WerkMe; onBack: () => void };

/**
 * One order's protocol, as the app's sheet screen: the rolls and the order's
 * progress on top, the sheet of 20 bands to type into, release of the sheet,
 * the measuring module whose values go into the marked cell ①–③.
 */
const OrderSheet = ({ orderId, me, onBack }: OrderSheetProps) => {
  const { t } = useTranslation();
  const session = useOrderSession(orderId, me);
  const { order, rows } = session;
  const focus = useSheetFocus(rows, session.phase, session.sheetIndex);
  const sheetModule = useSheetModule(session, focus);
  const rolls = useRollChoice(session, () => focus.activeRef.current?.id);
  const release = useSheetRelease(session);

  if (session.phase === 'loading' && !order) {
    return <Spinner size="sm" />;
  }
  if (session.phase === 'error' || !order) {
    return (
      <div className="ms-notice ms-notice--error" data-testid="production-order-error">
        <span>{session.error}</span>
        <PillButton label={t('mp_back')} onClick={onBack} />
      </div>
    );
  }

  return (
    <div className="mp-order" data-testid="production-order">
      <OrderHeader order={order} me={me} onBack={onBack} onReload={session.reload} />
      <OrderBars session={session} onRoll={rolls.askRoll} />
      <OrderNotices
        order={order}
        session={session}
        anyOpen={rolls.anyOpen}
        onChooseRolls={() => rolls.setRollTypes(['messband', 'vorlauf'])}
      />

      <div className="mp-layout">
        <PanelCard foldable={false} testId="production-sheet-panel" className="mp-sheet-panel">
          <SheetNav session={session} release={release} />
          <SheetTable
            session={session}
            me={me}
            active={focus.active}
            setActive={focus.setActive}
            register={focus.register}
            advance={focus.advance}
          />
          {session.meteringStartMissing && (
            <p className="mp-hint mp-hint--warn" data-testid="production-metering-start-missing">
              {t('mp_metering_start_missing', { roll: session.lead?.nummer })}
            </p>
          )}
          <p className="mp-hint">{t('mp_input_hint')}</p>
        </PanelCard>
        <ModuleSide sheetModule={sheetModule} rows={rows} active={focus.active} />
      </div>

      {rolls.rollTypes && (
        <RollDialog
          types={rolls.rollTypes}
          current={{ messband: session.tape, vorlauf: session.lead }}
          onCancel={() => rolls.setRollTypes(null)}
          onChosen={rolls.rollsChosen}
        />
      )}
      <ReleaseDialogs session={session} release={release} />
    </div>
  );
};

export default OrderSheet;
