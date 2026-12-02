import { type CSSProperties, type ReactNode, useMemo } from 'react';
import { Form } from 'react-bootstrap';
import {
  CheckCircleFill,
  ExclamationTriangleFill,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../dateFormat';
import {
  ChoiceContext,
  type Choices,
  useChoices,
} from './thresholdFineTuneChoices';
import {
  chosenOf,
  clampToRange,
  entryAction,
  expectedThreshold,
  type FineTuneEntry,
  formatMargin,
  MARK_LABEL,
  marginLevel,
  parseThreshold,
  safetyMargin,
  type SliderMark,
  sliderMarks,
  sliderRange,
  sliderZones,
} from './thresholdFineTuneModel';

/** Hands the picked thresholds to the cells (stable while nothing changes). */
export const ChoiceProvider = ({
  chosen,
  choose,
  buffer,
  children,
}: Choices & { children: ReactNode }) => {
  const choices = useMemo(
    () => ({ chosen, choose, buffer }),
    [chosen, choose, buffer],
  );
  return (
    <ChoiceContext.Provider value={choices}>{children}</ChoiceContext.Provider>
  );
};

type EntryProps = { entry: FineTuneEntry };

/** The unsafe range (below the maximum) and the buffer above it as stripes on the track. */
const SliderZones = ({
  entry,
  range,
}: EntryProps & { range: { min: number; max: number } }) => {
  const { t } = useTranslation();
  const { buffer } = useChoices();
  const { unsafeEnd, bufferEnd } = sliderZones(entry, range, buffer);
  return (
    <div className="ftt-track">
      {unsafeEnd > 0 && (
        <i
          className="ftt-zone ftt-zone--unsafe"
          style={{ width: `${unsafeEnd * 100}%` }}
          title={t('ftt_zone_unsafe', { max: entry.max_value })}
          data-testid="ftt-zone-unsafe"
        />
      )}
      {bufferEnd > unsafeEnd && (
        <i
          className="ftt-zone ftt-zone--buffer"
          style={{
            left: `${unsafeEnd * 100}%`,
            width: `${(bufferEnd - unsafeEnd) * 100}%`,
          }}
          title={t('ftt_zone_buffer', { buffer })}
          data-testid="ftt-zone-buffer"
        />
      )}
    </div>
  );
};

const SliderMarkLabel = ({ mark }: { mark: SliderMark }) => {
  const { t } = useTranslation();
  return (
    <span
      className={`ftt-mark ftt-mark--${mark.kind}${mark.row ? ' ftt-mark--low' : ''}`}
      style={{ '--ftt-at': mark.position } as CSSProperties}
      title={`${t(MARK_LABEL[mark.kind])}: ${mark.value}`}
      data-testid="ftt-mark"
      data-test-key={mark.kind}
    >
      <span className="ftt-mark-value">{mark.value}</span>
      <i className="ftt-mark-tick" />
    </span>
  );
};

export const ThresholdCell = ({ entry }: EntryProps) => {
  const { t } = useTranslation();
  const { chosen, choose } = useChoices();
  const value = chosenOf(chosen, entry);
  const range = sliderRange(entry);
  const changed = value !== expectedThreshold(entry);
  const set = (raw: string) => {
    const next = parseThreshold(raw);
    if (next != null) {
      choose(entry, next);
    }
  };
  return (
    <div
      className="ftt-threshold"
      data-testid="ftt-threshold"
      data-test-key={entry.key}
    >
      <div className="ftt-rail">
        <SliderZones entry={entry} range={range} />
        {sliderMarks(entry, range).map((mark) => (
          <SliderMarkLabel key={mark.kind} mark={mark} />
        ))}
        <Form.Range
          min={range.min}
          max={range.max}
          step={1}
          value={clampToRange(value, range)}
          onChange={(event) => set(event.target.value)}
          aria-label={t('ftt_col_new')}
          className="ftt-slider"
          data-testid="ftt-slider"
        />
      </div>
      <Form.Control
        type="number"
        size="sm"
        min={1}
        value={value}
        onChange={(event) => set(event.target.value)}
        className={changed ? 'ftt-number ftt-number--changed' : 'ftt-number'}
        aria-label={t('ftt_col_new')}
        data-testid="ftt-number"
      />
    </div>
  );
};

export const MarginCell = ({ entry }: EntryProps) => {
  const { t } = useTranslation();
  const { chosen, buffer } = useChoices();
  const value = chosenOf(chosen, entry);
  const margin = safetyMargin(value, entry.max_value);
  const level = marginLevel(margin, buffer);
  return (
    <span
      className={`ftt-margin ftt-margin--${level}`}
      title={
        entry.max_value == null
          ? t('ftt_margin_no_data')
          : t('ftt_margin_hint', { value, max: entry.max_value })
      }
      data-testid="ftt-margin"
      data-test-key={entry.key}
    >
      <span className="fw-bold">{formatMargin(margin)}</span>
      {entry.max_value != null && (
        <span className="ftt-margin-abs">
          {value - entry.max_value >= 0 ? '+' : ''}
          {value - entry.max_value}
        </span>
      )}
    </span>
  );
};

export const ActionBadge = ({ entry }: EntryProps) => {
  const { t } = useTranslation();
  const action = entryAction(entry);
  return (
    <span className="d-inline-flex flex-column gap-1">
      <span className={`ftt-action ftt-action--${action}`}>
        {t(`ftt_action_${action}`)}
      </span>
      {entry.applied && (
        <span
          className="ftt-applied"
          title={t('ftt_applied_hint', {
            at: formatDate(entry.applied.at, 'dateTime'),
            by: entry.applied.by ?? '–',
            old: entry.applied.old,
            new: entry.applied.new,
          })}
        >
          <CheckCircleFill aria-hidden /> {t('ftt_applied')}
        </span>
      )}
    </span>
  );
};

/** A value column's header with the colour of its mark on the slider (legend). */
export const ValueHead = ({
  kind,
  label,
}: {
  kind: SliderMark['kind'];
  label: string;
}) => (
  <span className="ftt-value-head">
    <i className={`ftt-swatch ftt-value--${kind}`} aria-hidden />
    {label}
  </span>
);

/** Project number and name of a location (the confirm dialogs). */
export const EntryName = ({ entry }: EntryProps) => (
  <span className="fw-bold">
    {entry.project_id != null && `#${entry.project_id} `}
    {entry.name ?? '–'}
  </span>
);

export const LocationCell = ({ entry }: EntryProps) => (
  <div className="small">
    <div className="fw-bold text-truncate" title={entry.name ?? undefined}>
      {entry.name ?? '–'}
    </div>
    <div className="text-muted">
      {entry.project_id != null ? `#${entry.project_id}` : '–'}
    </div>
  </div>
);

export const MaxCell = ({ entry }: EntryProps) => {
  const { t } = useTranslation();
  return (
    <span
      className="small staff-insights-num"
      title={
        entry.max_at
          ? t('ftt_max_hint', {
              sensor: entry.max_at.sensor_order,
              at: formatDate(entry.max_at.at, 'dateTime'),
            })
          : undefined
      }
    >
      <span className="fw-bold ftt-value ftt-value--max">
        {entry.max_value ?? '–'}
      </span>
      {entry.max_at && (
        <span className="text-muted"> · S{entry.max_at.sensor_order}</span>
      )}
    </span>
  );
};

export const CurrentCell = ({ entry }: EntryProps) => {
  const { t } = useTranslation();
  const expected = expectedThreshold(entry);
  const drift = entry.live_threshold !== expected;
  return (
    <span className="small staff-insights-num">
      <span className="fw-bold ftt-value ftt-value--current">{expected}</span>
      {entry.applied && (
        <span className="text-muted">
          {' '}
          ({t('ftt_scanned', { value: entry.current_threshold })})
        </span>
      )}
      {drift && (
        <span
          className="ftt-drift"
          title={t('ftt_drift_hint')}
          data-testid="ftt-drift"
        >
          <ExclamationTriangleFill aria-hidden />{' '}
          {entry.live_threshold == null
            ? t('ftt_gone')
            : t('ftt_now', { value: entry.live_threshold })}
        </span>
      )}
    </span>
  );
};

export const ProposedCell = ({ entry }: EntryProps) => {
  const proposal = entry.scan_proposal ?? entry;
  return (
    <span className="small staff-insights-num">
      <span className="fw-bold ftt-value ftt-value--proposed">
        {proposal.proposed ?? '–'}
      </span>
      {proposal.change_percent != null && (
        <span className="text-muted">
          {' '}
          ({proposal.change_percent > 0 ? '+' : ''}
          {proposal.change_percent} %)
        </span>
      )}
    </span>
  );
};

export const WarningsCell = ({ entry }: EntryProps) =>
  entry.warnings.length === 0 ? (
    <span className="small text-muted">–</span>
  ) : (
    <span className="ftt-warnings" title={entry.warnings.join('\n')}>
      <ExclamationTriangleFill aria-hidden /> {entry.warnings[0]}
      {entry.warnings.length > 1 && ` (+${entry.warnings.length - 1})`}
    </span>
  );
