import { type ReactNode, useMemo, useState } from 'react';
import { Form, Spinner } from 'react-bootstrap';
import { Bluetooth, CheckCircleFill, ExclamationTriangleFill, Tag } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import { StatusBadge } from '../staff/FactorySensorStatus';
import type { Support } from './bleModule';
import type { ProjectChoice, ProjectSensors, SensorChoice } from './manusensorApi';
import { type LoggedMeasurement, shownVerdict } from './measurementLog';
import { BATTERY_MIN_MV, formatOhm, formatVolts, hasNfcReader, normalizeSensor } from './moduleProtocol';
import type { Chosen, Pending } from './useKontrollmessung';
import type { ModuleState } from './useModule';

/** Sensors shown at once in the picker (the app: 50). */
const MAX_CHOICES = 50;

const formatPercent = (value: number | null, locale: string) =>
  value == null ? '–' : `${value > 0 ? '+' : ''}${value.toLocaleString(locale, { maximumFractionDigits: 1 })} %`;

const timeOf = (iso: string, locale: string) =>
  new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

const SUPPORT_TEXT: Record<Exclude<Support, 'ok'>, string> = {
  kein_https: 'ms_support_https',
  kein_browser: 'ms_support_browser',
  ios: 'ms_support_ios',
};

/** Web Bluetooth missing: which browser, or HTTPS. */
export const SupportNotice = ({ support }: { support: Support }) => {
  const { t } = useTranslation();
  if (support === 'ok') {
    return null;
  }
  return (
    <div className="ms-notice ms-notice--error" data-testid="manusensor-support">
      <ExclamationTriangleFill aria-hidden />
      <span>{t(SUPPORT_TEXT[support])}</span>
    </div>
  );
};

type ModuleProps = {
  state: ModuleState;
  support: Support;
  /** `everyDevice`: the chooser lists every Bluetooth device, not only the modules. */
  onConnect: (everyDevice?: boolean) => void;
  onDisconnect: () => void;
  /** Below the module's state: who holds it (ModuleReservationNotice). */
  children?: ReactNode;
};

const HELP_STEPS = ['ms_help_busy', 'ms_help_pairing', 'ms_help_permission', 'ms_help_module'];

/** "Modul wird nicht gefunden?" - what keeps the browser from the module (open after a failed try). */
const ConnectHelp = ({ open, onEveryDevice }: { open: boolean; onEveryDevice: () => void }) => {
  const { t } = useTranslation();
  return (
    <details className="ms-help" open={open} data-testid="manusensor-help">
      <summary>{t('ms_help_title')}</summary>
      <ol>
        {HELP_STEPS.map((key) => (
          <li key={key}>{t(key)}</li>
        ))}
        <li>
          {t('ms_help_every_device')}{' '}
          <PillButton
            label={t('ms_help_every_device_button')}
            onClick={onEveryDevice}
            testId="manusensor-every-device"
          />
        </li>
      </ol>
    </details>
  );
};

/** The measuring module: connect through the browser's chooser, its state, battery and firmware. */
export const ModulePanel = ({ state, support, onConnect, onDisconnect, children }: ModuleProps) => {
  const { t, i18n } = useTranslation();
  const { connection, info } = state;
  const lowBattery = info.batteryMv != null && info.batteryMv < BATTERY_MIN_MV;
  const id = info.dev ?? state.name;
  return (
    <PanelCard
      title={t('ms_module_title')}
      testId="manusensor-module"
      actions={
        connection === 'getrennt' ? (
          <PillButton
            variant="accent"
            icon={<Bluetooth aria-hidden />}
            label={t('ms_module_connect')}
            onClick={() => onConnect()}
            disabled={support !== 'ok'}
            testId="manusensor-connect"
          />
        ) : (
          <PillButton label={t('ms_module_disconnect')} onClick={onDisconnect} testId="manusensor-disconnect" />
        )
      }
    >
      <div className={`ms-module ms-module--${connection}`} data-testid="manusensor-module-state">
        <span className="ms-dot" aria-hidden />
        <strong>{t(`ms_connection_${connection}`)}</strong>
        {id && connection !== 'getrennt' && <span>{t('ms_module_id', { id })}</span>}
        {info.batteryMv != null && (
          <span>{t('ms_module_battery', { value: formatVolts(info.batteryMv, i18n.language) })}</span>
        )}
        {info.firmware && <span>{t('ms_module_firmware', { value: info.firmware })}</span>}
        {info.usb && <span>{t('ms_module_usb')}</span>}
      </div>
      {children}
      {connection === 'getrennt' && support === 'ok' && <p className="ms-hint">{t('ms_module_hint')}</p>}
      {state.problem && (
        <div
          className={`ms-notice ms-notice--${state.problem.kind === 'abgebrochen' ? 'info' : 'error'}`}
          data-testid="manusensor-problem"
          data-test-key={state.problem.kind}
        >
          <span>
            {t(`ms_problem_${state.problem.kind}`)}
            {['belegt', 'unbekannt', 'falsches_modul'].includes(state.problem.kind) && (
              <span className="ms-problem-detail"> ({state.problem.message})</span>
            )}
          </span>
        </div>
      )}
      {connection !== 'verbunden' && support === 'ok' && (
        // Opened anew (key) when a try fails - the user may have closed it before.
        <ConnectHelp
          key={state.problem?.kind ?? 'none'}
          open={Boolean(state.problem)}
          onEveryDevice={() => onConnect(true)}
        />
      )}
      {lowBattery && <div className="ms-notice ms-notice--warning">{t('ms_warning_akku')}</div>}
      {connection === 'verbunden' && !info.nfcReady && (
        // A module without reader says "nfc":false as well - no fault there.
        <div className={`ms-notice ms-notice--${hasNfcReader(state.name) ? 'warning' : 'info'}`}>
          {t(hasNfcReader(state.name) ? 'ms_module_nfc_broken' : 'ms_module_no_nfc')}
        </div>
      )}
      {info.v1 === false && <div className="ms-notice ms-notice--info">{t('ms_module_old_firmware')}</div>}
      {state.cutMessages > 0 && (
        <div className="ms-notice ms-notice--warning" data-testid="manusensor-cut-messages">
          {t('ms_module_cut_messages')}
        </div>
      )}
    </PanelCard>
  );
};

type SensorProps = {
  projects: ProjectChoice[] | null;
  projectsError: string | null;
  sensors: ProjectSensors | null;
  sensorsLoading: boolean;
  sensorsError: string | null;
  project: string | null;
  setProject: (project: string | null) => void;
  chosen: Chosen | null;
  onChoose: (sensor: string, band: string | null) => void;
  onClear: () => void;
  tagNotice: 'unlesbar' | 'ohne_projekt' | null;
};

const matches = (sensor: SensorChoice, query: string) => {
  if (!query) {
    return true;
  }
  const q = query.trim().toLowerCase();
  return (
    sensor.sensor.includes(q) ||
    String(Number(sensor.sensor)) === q ||
    Boolean(sensor.band?.toLowerCase().includes(q)) ||
    Boolean(sensor.airtable_nr?.toLowerCase().includes(q))
  );
};

/** The chosen sensor: its factory values, or why they don't fit. */
const ChosenSensor = ({
  chosen,
  sensors,
  onClear,
}: {
  chosen: Chosen;
  sensors: ProjectSensors | null;
  onClear: () => void;
}) => {
  const { t, i18n } = useTranslation();
  const listed = sensors?.projekt === chosen.id.projekt ? sensors : null;
  const info = listed?.sensoren.find((s) => s.sensor === chosen.id.sensor) ?? null;
  const mismatch = Boolean(chosen.id.tagUid && info?.tag_uid && chosen.id.tagUid !== info.tag_uid);
  return (
    <div className="ms-chosen" data-testid="manusensor-chosen">
      <div className="ms-chosen-head">
        <div>
          <div className="ms-chosen-sensor">{t('ms_sensor_number', { sensor: chosen.id.sensor })}</div>
          <div className="ms-muted">
            {t('ms_project_number', { projekt: chosen.id.projekt })}
            {(chosen.id.band ?? info?.band) && ` · ${t('ms_band', { band: chosen.id.band ?? info?.band })}`}
            {chosen.source === 'tag' && (
              <span className="ms-source">
                <Tag aria-hidden /> {t('ms_from_tag')}
              </span>
            )}
          </div>
        </div>
        <PillButton label={t('ms_change')} onClick={onClear} testId="manusensor-clear" />
      </div>
      {listed && info && (
        <div className="ms-check ms-check--ok" data-testid="manusensor-check">
          <CheckCircleFill aria-hidden />{' '}
          {info.r_werk_ohm != null
            ? t('ms_check_found', { value: formatOhm(info.r_werk_ohm, i18n.language) })
            : t('ms_check_found_without_r')}
        </div>
      )}
      {listed && !info && (
        <div className="ms-check ms-check--warning" data-testid="manusensor-check">
          <ExclamationTriangleFill aria-hidden /> {t('ms_check_unknown')}
        </div>
      )}
      {mismatch && (
        <div className="ms-check ms-check--warning" data-testid="manusensor-uid-mismatch">
          <ExclamationTriangleFill aria-hidden /> {t('ms_check_uid_mismatch')}
        </div>
      )}
    </div>
  );
};

/** B1: the project, then the sensor - from the lists, by its number, or the tag on the module. */
export const SensorPanel = ({
  projects,
  projectsError,
  sensors,
  sensorsLoading,
  sensorsError,
  project,
  setProject,
  chosen,
  onChoose,
  onClear,
  tagNotice,
}: SensorProps) => {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const list = sensors?.projekt === project ? sensors : null;
  const shown = useMemo(() => (list?.sensoren ?? []).filter((s) => matches(s, query)), [list, query]);
  const typed = normalizeSensor(query);
  const typedListed = Boolean(typed && list?.sensoren.some((s) => s.sensor === typed));
  // A project from a tag that isn't in the picker (yet) stays choosable.
  const options = projects ?? [];
  const extra = project && !options.some((p) => p.projekt === project) ? [project] : [];

  return (
    <PanelCard title={t('ms_sensor_title')} testId="manusensor-sensor">
      <Form.Group className="mb-3" controlId="manusensor-project">
        <Form.Label>{t('ms_project_label')}</Form.Label>
        <Form.Select
          value={project ?? ''}
          onChange={(event) => {
            setProject(event.target.value || null);
            setQuery('');
          }}
          data-testid="manusensor-project"
        >
          <option value="">{projects ? t('ms_project_choose') : t('ms_loading')}</option>
          {extra.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
          {options.map((p) => (
            <option key={p.projekt} value={p.projekt}>
              {p.name ? `${p.projekt} – ${p.name}` : p.projekt} (
              {t('ms_project_measured', { gemessen: p.gemessen, sensoren: p.sensoren })})
            </option>
          ))}
        </Form.Select>
        {projectsError && <div className="ms-notice ms-notice--error">{projectsError}</div>}
        {projects?.length === 0 && <div className="ms-hint">{t('ms_project_none')}</div>}
      </Form.Group>

      {tagNotice && (
        <div className="ms-notice ms-notice--warning" data-testid="manusensor-tag-notice">
          {t(tagNotice === 'unlesbar' ? 'ms_tag_unreadable' : 'ms_tag_without_project')}
        </div>
      )}

      {chosen ? (
        <ChosenSensor chosen={chosen} sensors={list} onClear={onClear} />
      ) : (
        project && (
          <div data-testid="manusensor-sensor-picker">
            <Form.Label htmlFor="manusensor-sensor-search">{t('ms_sensor_label')}</Form.Label>
            <Form.Control
              id="manusensor-sensor-search"
              type="search"
              inputMode="numeric"
              placeholder={t('ms_sensor_search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="manusensor-sensor-search"
            />
            {sensorsLoading && !list && <Spinner size="sm" className="mt-2" />}
            {sensorsError && <div className="ms-notice ms-notice--error">{sensorsError}</div>}
            {typed && !typedListed && list && (
              <PillButton
                className="mt-2"
                label={t('ms_sensor_take_typed', { sensor: typed })}
                onClick={() => onChoose(typed, null)}
                testId="manusensor-take-typed"
              />
            )}
            {list && (
              <ul className="ms-sensor-list">
                {shown.slice(0, MAX_CHOICES).map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => onChoose(s.sensor, s.band)}
                      data-testid="manusensor-sensor-choice"
                      data-test-key={s.sensor}
                    >
                      <strong>{s.sensor}</strong>
                      {s.band && <span>{t('ms_band', { band: s.band })}</span>}
                      <span className="ms-muted">R_Werk {formatOhm(s.r_werk_ohm, i18n.language)}</span>
                      {s.letzte_messung && (
                        <span className="ms-measured" title={t('ms_sensor_measured')}>
                          <CheckCircleFill aria-hidden /> {t('ms_sensor_measured')}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {list && shown.length > MAX_CHOICES && (
              <div className="ms-hint">{t('ms_sensor_more', { count: shown.length - MAX_CHOICES })}</div>
            )}
            {list && !list.sensoren.length && <div className="ms-hint">{t('ms_sensor_none')}</div>}
          </div>
        )
      )}
      {!project && !chosen && <p className="ms-hint">{t('ms_sensor_hint')}</p>}
    </PanelCard>
  );
};

type MeasureProps = {
  state: ModuleState;
  blocked: boolean;
  onMeasure: () => void;
  onDismiss: () => void;
};

/** B3: the live value, "MESSEN" (or the module's button). */
export const MeasurePanel = ({ state, blocked, onMeasure, onDismiss }: MeasureProps) => {
  const { t, i18n } = useTranslation();
  const connected = state.connection === 'verbunden';
  const live = state.live;
  return (
    <PanelCard title={t('ms_measure_title')} testId="manusensor-measure">
      {connected && (
        <div className="ms-live" data-testid="manusensor-live">
          <span className="ms-muted">{t('ms_live')}</span>{' '}
          <strong>
            {live == null
              ? '–'
              : live.status === 'ok'
                ? formatOhm(live.r, i18n.language)
                : t(`ms_r_status_${live.status}`)}
          </strong>
          {state.tag && (
            <span className="ms-source">
              <Tag aria-hidden /> {t('ms_tag_on_module')}
            </span>
          )}
        </div>
      )}
      <button
        type="button"
        className="ms-measure-button"
        disabled={!connected || state.measuring || blocked}
        onClick={onMeasure}
        data-testid="manusensor-measure-button"
      >
        {state.measuring ? <Spinner size="sm" /> : t('ms_measure_button')}
      </button>
      <p className="ms-hint">
        {!connected
          ? t('ms_measure_connect_first')
          : state.info.v1 === false
            ? t('ms_measure_hint_old')
            : t('ms_measure_hint')}
      </p>
      {state.notice && (
        <div className="ms-notice ms-notice--error" data-testid="manusensor-notice">
          <span>{t(state.notice.key, state.notice.values ?? {})}</span>
          <button type="button" className="ms-notice-close" onClick={onDismiss} aria-label={t('ms_close')}>
            ×
          </button>
        </div>
      )}
    </PanelCard>
  );
};

type PendingProps = {
  pending: Pending;
  onConflict: (use: 'tag' | 'chosen') => void;
  onConfirm: () => void;
  onDiscard: () => void;
};

/** A measurement waiting for a decision: which sensor, or a doubtful value. */
export const PendingCard = ({ pending, onConflict, onConfirm, onDiscard }: PendingProps) => {
  const { t, i18n } = useTranslation();
  const value =
    pending.raw.status === 'ok' ? formatOhm(pending.raw.r, i18n.language) : t(`ms_r_status_${pending.raw.status}`);
  return (
    <div className="ms-pending" data-testid="manusensor-pending" data-test-key={pending.reason}>
      <strong>{t(`ms_pending_${pending.reason}`, { value })}</strong>
      <div className="ms-pending-actions">
        {pending.reason === 'konflikt' && (
          <>
            <PillButton
              variant="accent"
              label={t('ms_pending_use_tag', { sensor: pending.tag.sensor })}
              onClick={() => onConflict('tag')}
              testId="manusensor-use-tag"
            />
            <PillButton
              label={t('ms_pending_use_chosen', { sensor: pending.chosen.sensor })}
              onClick={() => onConflict('chosen')}
              testId="manusensor-use-chosen"
            />
          </>
        )}
        {pending.reason === 'bestaetigen' && (
          <PillButton
            variant="accent"
            label={t('ms_pending_send_anyway')}
            onClick={onConfirm}
            testId="manusensor-confirm"
          />
        )}
        <PillButton label={t('ms_pending_discard')} onClick={onDiscard} testId="manusensor-discard" />
      </div>
    </div>
  );
};

const SendState = ({ entry }: { entry: LoggedMeasurement }) => {
  const { t } = useTranslation();
  const key = entry.state === 'wartet' && entry.attempts > 0 ? 'ms_send_waiting_network' : `ms_send_${entry.state}`;
  return (
    <span className={`ms-send ms-send--${entry.state}`} title={entry.error ?? undefined}>
      {t(key)}
    </span>
  );
};

/** B4: the newest measurement - R, the backend's verdict, ΔR against R_Werk and its sending. */
export const ResultCard = ({ entry, onAgain }: { entry: LoggedMeasurement; onAgain: () => void }) => {
  const { t, i18n } = useTranslation();
  const { request, answer } = entry;
  const verdict = shownVerdict(entry);
  return (
    <PanelCard title={t('ms_result_title')} testId="manusensor-result">
      <div className="ms-result">
        <div className="ms-result-value" data-testid="manusensor-result-value">
          {request.r_status === 'ok' ? formatOhm(request.r_ohm, i18n.language) : t(`ms_r_status_${request.r_status}`)}
        </div>
        {verdict && <StatusBadge status={verdict} testId="manusensor-result-verdict" />}
      </div>
      <div className="ms-muted">
        {t('ms_sensor_number', { sensor: request.sensor })} · {t('ms_project_number', { projekt: request.projekt })}
      </div>
      {answer && (
        <div className="ms-result-delta" data-testid="manusensor-result-delta">
          {answer.r_werk_ohm == null
            ? t('ms_result_without_r_werk')
            : t('ms_result_delta', {
                delta: formatPercent(answer.delta_prozent, i18n.language),
                r_werk: formatOhm(answer.r_werk_ohm, i18n.language),
                tolerance: answer.toleranz_prozent.toLocaleString(i18n.language),
              })}
        </div>
      )}
      {entry.warnings.includes('akku') && <div className="ms-notice ms-notice--warning">{t('ms_warning_akku')}</div>}
      <div className="ms-result-foot">
        <SendState entry={entry} />
        {entry.state === 'abgelehnt' && entry.error && <span className="ms-muted">{entry.error}</span>}
        <PillButton label={t('ms_result_again')} onClick={onAgain} testId="manusensor-again" />
      </div>
    </PanelCard>
  );
};

type TodayProps = {
  entries: LoggedMeasurement[];
  waiting: number;
  busy: boolean;
  onSend: () => void;
  onRetry: (id: string) => void;
};

/** Today's measurements of this browser and what still waits to be sent. */
export const TodayPanel = ({ entries, waiting, busy, onSend, onRetry }: TodayProps) => {
  const { t, i18n } = useTranslation();
  return (
    <PanelCard
      title={t('ms_today_title', { count: entries.length })}
      testId="manusensor-today"
      actions={
        waiting > 0 && (
          <PillButton
            variant="accent"
            label={busy ? t('ms_today_sending') : t('ms_today_send_now', { count: waiting })}
            onClick={onSend}
            disabled={busy}
            testId="manusensor-send-now"
          />
        )
      }
    >
      {!entries.length && <p className="ms-hint">{t('ms_today_none')}</p>}
      <ul className="ms-today">
        {entries.map((entry) => {
          const verdict = shownVerdict(entry);
          const { request } = entry;
          return (
            <li key={request.mess_id} data-testid="manusensor-today-row" data-test-key={request.mess_id}>
              <span className="ms-muted">{timeOf(request.zeit, i18n.language)}</span>
              <strong>{request.sensor}</strong>
              <span className="ms-muted">
                {request.projekt} · {t(request.identifizierung === 'nfc' ? 'ms_method_nfc' : 'ms_method_manual')}
              </span>
              <span>
                {request.r_status === 'ok'
                  ? formatOhm(request.r_ohm, i18n.language)
                  : t(`ms_r_status_${request.r_status}`)}
              </span>
              {verdict ? <StatusBadge status={verdict} /> : <span />}
              <span className="ms-muted">{formatPercent(entry.answer?.delta_prozent ?? null, i18n.language)}</span>
              <SendState entry={entry} />
              {entry.state === 'abgelehnt' && (
                <PillButton
                  label={t('ms_today_retry')}
                  onClick={() => onRetry(request.mess_id)}
                  testId="manusensor-retry"
                  testKey={request.mess_id}
                />
              )}
            </li>
          );
        })}
      </ul>
    </PanelCard>
  );
};
