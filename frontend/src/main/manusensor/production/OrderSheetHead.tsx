import type { TFunction } from 'i18next';
import { ArrowClockwise, ArrowLeft, FileEarmarkPdf } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import BoldTrans from '../../../components/ui/kit/BoldTrans';
import PillButton from '../../../components/ui/kit/PillButton';
import { formatDate } from '../../dateFormat';
import { orderTitle } from './OrdersList';
import { formatMeters2 } from './sheetRules';
import type { OrderSession } from './useOrderSession';
import type { RollType, WerkMe } from './werkApi';

/** The top of OrderSheet: the order's title, its rolls and progress, the notices. */

type Order = NonNullable<OrderSession['order']>;

type BarProps = {
  label: string;
  value: string;
  share: number;
  hint?: string | null;
  warn?: boolean;
  onClick?: () => void;
  testId: string;
};

/** A bar of the header: what is used of a roll, or how far the order is. */
const Bar = ({ label, value, share, hint, warn, onClick, testId }: BarProps) => {
  const body = (
    <>
      <span className="mp-bar-head">
        <span>{label}</span>
        <strong>{value}</strong>
      </span>
      <span className="mp-bar">
        {/* The share as width: the one dynamic value. */}
        <span className="mp-bar-fill" style={{ width: `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%` }} />
      </span>
      {hint && <span className={warn ? 'mp-bar-hint mp-bar-hint--warn' : 'mp-bar-hint'}>{hint}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="mp-bar-box mp-bar-box--button" onClick={onClick} data-testid={testId}>
      {body}
    </button>
  ) : (
    <div className="mp-bar-box" data-testid={testId}>
      {body}
    </div>
  );
};

type RollBar = Omit<BarProps, 'onClick' | 'testId'>;

/** The tape roll: what is left of it and up to which sensor it reaches. */
const tapeBarOf = (t: TFunction, session: OrderSession, locale: string): RollBar => {
  const { tape, tapeLeft, lastTapeNr } = session;
  if (!tape) {
    return { label: t('mp_roll_tape'), value: '–', share: 0, hint: t('mp_roll_missing'), warn: true };
  }
  const rest = tape.rest_m ?? tape.nennlaenge_m;
  const reaches = lastTapeNr ? t('mp_tape_reaches', { nr: lastTapeNr }) : null;
  return {
    label: t('mp_bar_tape', { nummer: tape.nummer }),
    value: `${formatMeters2(rest, locale)} / ${formatMeters2(tape.nennlaenge_m, locale)} m`,
    share: rest / tape.nennlaenge_m,
    hint: tapeLeft === 0 ? t('mp_tape_empty') : reaches,
    warn: tapeLeft === 0,
  };
};

/** The lead roll: what is left of it and for how many sensors it lasts. */
const leadBarOf = (t: TFunction, session: OrderSession, locale: string): RollBar => {
  const { lead, leadRest, leadLeft } = session;
  if (!lead) {
    return { label: t('mp_roll_lead'), value: '–', share: 0, hint: t('mp_roll_missing'), warn: true };
  }
  const known = leadRest != null;
  return {
    label: t('mp_bar_lead', { nummer: lead.nummer }),
    value: known ? `${formatMeters2(leadRest, locale)} / ${formatMeters2(lead.nennlaenge_m, locale)} m` : '–',
    share: known ? leadRest / lead.nennlaenge_m : 0,
    hint: leadLeft != null ? t('mp_lead_reaches', { count: leadLeft }) : null,
    warn: leadLeft === 0,
  };
};

/** Back, the order's title, who works on it, its PDFs, reload. */
export const OrderHeader = ({
  order,
  me,
  onBack,
  onReload,
}: {
  order: Order;
  me: WerkMe;
  onBack: () => void;
  onReload: () => void;
}) => {
  const { t } = useTranslation();
  const pdfs = (order.pdf_auftrag ?? []).filter((pdf) => pdf.url);
  return (
    <header className="mp-head">
      <PillButton icon={<ArrowLeft aria-hidden />} label={t('mp_back')} onClick={onBack} testId="production-back" />
      <h2>{t('mp_order_title', { title: orderTitle(order) })}</h2>
      <span className="mp-me" data-testid="production-me">
        {me.name || me.benutzer}
        {me.kuerzel && ` (${me.kuerzel})`}
      </span>
      {pdfs.map((pdf) => (
        <a key={pdf.url} className="mp-pdf" href={pdf.url ?? undefined} target="_blank" rel="noreferrer">
          <FileEarmarkPdf aria-hidden /> {pdf.name || t('mp_pdf')}
        </a>
      ))}
      <PillButton
        icon={<ArrowClockwise aria-hidden />}
        label={t('mp_reload')}
        onClick={onReload}
        testId="production-reload"
      />
    </header>
  );
};

/** The two rolls (a click changes one) and the order's progress. */
export const OrderBars = ({
  session,
  onRoll,
}: {
  session: OrderSession;
  onRoll: (type: RollType) => void;
}) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const done = session.captured + session.producedOnPaper;
  return (
    <div className="mp-bars">
      <Bar {...tapeBarOf(t, session, locale)} onClick={() => onRoll('messband')} testId="production-bar-tape" />
      <Bar {...leadBarOf(t, session, locale)} onClick={() => onRoll('vorlauf')} testId="production-bar-lead" />
      <Bar
        label={t('mp_bar_order', { released: session.released.size, sheets: session.sheetCount })}
        value={t('mp_sensors_done', { done, total: session.total })}
        share={session.total ? done / session.total : 0}
        hint={session.producedOnPaper ? t('mp_paper_count', { count: session.producedOnPaper }) : null}
        testId="production-bar-order"
      />
    </div>
  );
};

/** Another device on the order since (dismissable). */
const OtherDeviceNotice = ({ session }: { session: OrderSession }) => {
  const { t } = useTranslation();
  const other = session.otherDevice;
  if (!other) {
    return null;
  }
  return (
    <div className="ms-notice ms-notice--warning" data-testid="production-other-device">
      <span>
        <BoldTrans
          i18nKey="mp_other_device"
          values={{
            benutzer: other.benutzer ?? '–',
            geraet: other.id,
            zeit: formatDate(other.zuletzt, 'dateTime'),
          }}
        />
      </span>
      <button type="button" className="ms-notice-close" onClick={session.dismissOtherDevice} aria-label={t('ms_close')}>
        ×
      </button>
    </div>
  );
};

/** The order's note, another device, missing rolls, values to send later or refused. */
export const OrderNotices = ({
  order,
  session,
  anyOpen,
  onChooseRolls,
}: {
  order: Order;
  session: OrderSession;
  anyOpen: boolean;
  onChooseRolls: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      {(order.hinweis || order.bemerkung) && (
        <div className="ms-notice ms-notice--info" data-testid="production-note">
          <span>{[order.hinweis, order.bemerkung].filter(Boolean).join(' · ')}</span>
        </div>
      )}
      <OtherDeviceNotice session={session} />
      {session.needsRolls && anyOpen && (
        <div className="ms-notice ms-notice--warning" data-testid="production-needs-rolls">
          <span>{t('mp_needs_rolls')}</span>
          <PillButton label={t('mp_roll_choose')} onClick={onChooseRolls} />
        </div>
      )}
      {session.sendError && (
        <div className="ms-notice ms-notice--warning" data-testid="production-send-later">
          <span>{t('mp_send_later', { count: session.unsent, meldung: session.sendError })}</span>
        </div>
      )}
      {session.rejectedCount > 0 && (
        <div className="ms-notice ms-notice--error" data-testid="production-rejected">
          <span>{t('mp_rejected', { count: session.rejectedCount })}</span>
          <PillButton label={t('mp_retry')} onClick={session.retryRejected} testId="production-retry" />
        </div>
      )}
    </>
  );
};
