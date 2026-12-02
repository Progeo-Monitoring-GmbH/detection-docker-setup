import { Button, Form, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { HEAT_PROFILES, type HeatProfile } from './sensorHeatmapTypes';
import { HEAT_EXPONENT_MAX, HEAT_EXPONENT_MIN } from '../../styles/chartTheme';
import { formatNumber } from '../../main/numberFormat';
import { childTestId } from '../../testIds';
import './HeatmapDisplayControls.css';

type Toggle = { value: boolean; onChange: (value: boolean) => void };

type HeatmapDisplayControlsProps = {
  /** The sensor markers (dots). */
  dots: Toggle;
  /** The sensors' labels (numbers) - null: not offered. `hint`: the
   * tooltip's i18n key where the labels are something else (the zone
   * overlay's field, zone and line names). */
  labels?: (Toggle & { hint?: string }) | null;
  /** The area selection mode (drag selects sensors) - null: not offered. */
  area?: Toggle | null;
  /** smartex® dm: the band lines - null without lines. */
  lines?: Toggle | null;
  /** Staff: the sensors' names ("15-2") as their labels - null: not offered. */
  names?: Toggle | null;
  /** Staff: the absolute scale - the heat scaled to the period's highest
   * value, its ticks in mV - `forced` while the profile has no threshold to
   * scale against. null: not offered. */
  normalize?: (Toggle & { forced: boolean }) | null;
  /** Staff: the value per sensor the heat shows - null: not offered. */
  profile?: { value: HeatProfile; onChange: (value: HeatProfile) => void; loading?: boolean } | null;
  /** The "Potenzierungsfaktor" (1 = linear): the larger, the more of the
   * field stays green and only the peaks keep their colour - null: not offered. */
  exponent?: { value: number; onChange: (value: number) => void } | null;
  /** data-testid of the controls; the toggles are "<testId>-dots" / "-labels" / "-names" / "-lines" / "-area" / "-normalize", the select "-profile", the slider "-exponent". */
  testId?: string;
};
const ToggleButton = ({ label, title, toggle, disabled = false, testId }: {
  label: string;
  testId?: string;
  title?: string;
  toggle: Toggle;
  disabled?: boolean;
}) => (
  <Button
    size="sm"
    variant={toggle.value ? 'primary' : 'light'}
    aria-pressed={toggle.value}
    title={title}
    disabled={disabled}
    className="heatmap-display-toggle py-0"
    data-testid={testId}
    onClick={() => toggle.onChange(!toggle.value)}
  >
    {label}
  </Button>
);

type ProfileSelectProps = {
  profile: NonNullable<HeatmapDisplayControlsProps['profile']>;
  testId: string;
};

/** Staff: the value per sensor the heat shows, with a spinner while it loads. */
const ProfileSelect = ({ profile, testId }: ProfileSelectProps) => {
  const { t } = useTranslation();
  return (
    <>
      <Form.Select
        size="sm"
        aria-label={t('heatmap_profile')}
        title={t('heatmap_profile_hint')}
        value={profile.value}
        onChange={(event) => profile.onChange(event.target.value as HeatProfile)}
        className="heatmap-display-profile"
        data-testid={childTestId(testId, 'profile')}
      >
        {HEAT_PROFILES.map((value) => (
          <option key={value} value={value}>
            {t(`heatmap_profile_${value}`)}
          </option>
        ))}
      </Form.Select>
      {profile.loading && <Spinner size="sm" animation="border" className="text-muted mx-1" data-testid={childTestId(testId, 'profile-loading')} />}
    </>
  );
};

type ExponentSliderProps = {
  exponent: NonNullable<HeatmapDisplayControlsProps['exponent']>;
  testId: string;
};

/** The "Potenzierungsfaktor" slider with its current value. */
const ExponentSlider = ({ exponent, testId }: ExponentSliderProps) => {
  const { t } = useTranslation();
  return (
    <label className="heatmap-display-exponent" title={t('heatmap_exponent_hint')}>
      <span className="heatmap-display-exponent-label" data-testid={childTestId(testId, 'exponent-value')}>
        {t('heatmap_exponent')} {formatNumber(exponent.value, 1)}
      </span>
      <Form.Range
        min={HEAT_EXPONENT_MIN}
        max={HEAT_EXPONENT_MAX}
        step={0.1}
        value={exponent.value}
        onChange={(event) => exponent.onChange(Number(event.target.value))}
        aria-label={t('heatmap_exponent')}
        data-testid={childTestId(testId, 'exponent')}
      />
    </label>
  );
};

/**
 * What the heatmap shows, floating over its top left (beside the zoom
 * buttons): the dots, their labels and - smartex® dm - the band lines; staff
 * also the sensor names, the absolute scale and the profile (|WP - EP|, WP,
 * EP, WP + EP).
 */
const HeatmapDisplayControls = ({
  dots,
  labels = null,
  area = null,
  lines = null,
  names = null,
  normalize = null,
  profile = null,
  exponent = null,
  testId = 'heatmap-display-controls',
}: HeatmapDisplayControlsProps) => {
  const { t } = useTranslation();
  return (
    <div
      data-testid={testId}
      className="heatmap-display-controls d-flex flex-wrap align-items-center gap-1"
    >
      <ToggleButton label={t('heatmap_show_dots')} title={t('heatmap_show_dots_hint')} toggle={dots} testId={childTestId(testId, 'dots')} />
      {labels && <ToggleButton label={t('heatmap_show_labels')} title={t(labels.hint ?? 'heatmap_show_labels_hint')} toggle={labels} testId={childTestId(testId, 'labels')} />}
      {names && <ToggleButton label={t('heatmap_show_names')} title={t('heatmap_show_names_hint')} toggle={names} testId={childTestId(testId, 'names')} />}
      {lines && <ToggleButton label={t('heatmap_show_lines')} title={t('heatmap_show_lines_hint')} toggle={lines} testId={childTestId(testId, 'lines')} />}
      {area && <ToggleButton label={t('heatmap_area_select')} title={t('heatmap_area_select_hint')} toggle={area} testId={childTestId(testId, 'area')} />}
      {normalize && (
        <ToggleButton
          label={t('heatmap_normalize')}
          title={t(normalize.forced ? 'heatmap_normalize_forced' : 'heatmap_normalize_hint')}
          toggle={{ value: normalize.value || normalize.forced, onChange: normalize.onChange }}
          disabled={normalize.forced}
          testId={childTestId(testId, 'normalize')}
        />
      )}
      {profile && <ProfileSelect profile={profile} testId={testId} />}
      {exponent && <ExponentSlider exponent={exponent} testId={testId} />}
    </div>
  );
};

export default HeatmapDisplayControls;
