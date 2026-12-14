import { CheckCircleFill, ExclamationTriangleFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import BoldTrans from '../../components/ui/kit/BoldTrans';
import PillButton from '../../components/ui/kit/PillButton';
import type { ReservationState } from './useModuleReservation';

type Props = {
  state: ReservationState;
  /** The page is connected to the module (else: only reserved by its QR code). */
  connected: boolean;
  onTakeOver: () => void;
  /** Gives a module back that the page holds but isn't connected to. */
  onRelease: () => void;
};

const timeOf = (iso: string | null, locale: string) =>
  iso ? new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : '–';

/**
 * Who holds the page's module: reserved for the user (with the hint to
 * connect, after the QR code), or already connected with a colleague - then
 * the page may take it over and doesn't measure until then.
 */
const ModuleReservationNotice = ({ state, connected, onTakeOver, onRelease }: Props) => {
  const { t, i18n } = useTranslation();
  if (state.phase === 'idle' || state.phase === 'pending') {
    return null;
  }
  if (state.phase === 'error') {
    return (
      <div className="ms-notice ms-notice--info" data-testid="manusensor-reservation" data-test-key="error">
        <span>{t('ms_reservation_error', { modul: state.modul })}</span>
      </div>
    );
  }
  if (state.phase === 'own') {
    return (
      <div className="ms-notice ms-notice--info ms-reservation" data-testid="manusensor-reservation" data-test-key="own">
        <CheckCircleFill aria-hidden />
        <span>
          <BoldTrans i18nKey="ms_reservation_own" values={{ modul: state.modul }} />
          {!connected && ` ${t('ms_reservation_connect')}`}
        </span>
        {!connected && (
          <PillButton label={t('ms_reservation_release')} onClick={onRelease} testId="manusensor-release" />
        )}
      </div>
    );
  }
  const { reservation } = state;
  return (
    <div className="ms-notice ms-notice--warning ms-reservation" data-testid="manusensor-reservation" data-test-key="taken">
      <ExclamationTriangleFill aria-hidden />
      <span>
        <BoldTrans
          i18nKey="ms_reservation_taken"
          values={{
            modul: state.modul,
            benutzer: reservation.benutzer ?? '?',
            zeit: timeOf(reservation.seit, i18n.language),
          }}
        />
        {connected && ` ${t('ms_reservation_blocked')}`}
      </span>
      <PillButton
        variant="accent"
        label={t('ms_reservation_take_over')}
        onClick={onTakeOver}
        testId="manusensor-take-over"
      />
    </div>
  );
};

export default ModuleReservationNotice;
