import { Bullseye } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PillButton from '../../components/ui/kit/PillButton';
import {
  FullscreenButton,
  type useFullscreen,
} from '../../components/ui/kit/Fullscreen';
import type { ChartView } from './measureEvents';
import { MoreSensorsButton, type SensorRows } from './MeasureEventMoreSensors';
import type { ChartSelection, RegionMarking } from './measureEventChartHooks';

type ChartHeadProps = {
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  marking: boolean;
  onMarkingChange: (marking: boolean) => void;
  fullscreen: ReturnType<typeof useFullscreen>;
};

/** The title, the view toggle (event / whole window), "Mark a region" and fullscreen. */
export const ChartHead = ({
  view,
  onViewChange,
  marking,
  onMarkingChange,
  fullscreen,
}: ChartHeadProps) => {
  const { t } = useTranslation();
  return (
    <div className="me-chart-head">
      <div className="me-chart-title">
        <b>{t('me_chart_title')}</b>
        <div className="me-chart-sub">{t('me_chart_sub')}</div>
      </div>
      <div className="me-chart-tools">
        <span className="me-view-toggle">
          <PillButton
            label={t('me_view_event')}
            variant="ghost"
            active={view === 'event'}
            onClick={() => onViewChange('event')}
            testId="measure-events-view-event"
          />
          <PillButton
            label={t('me_view_full')}
            variant="ghost"
            active={view === 'full'}
            onClick={() => onViewChange('full')}
            testId="measure-events-view-full"
          />
        </span>
        <PillButton
          label={t('me_mark_region')}
          icon={<Bullseye size={12} />}
          variant="ghost"
          active={marking}
          title={t('me_mark_region_title')}
          onClick={() => onMarkingChange(!marking)}
          testId="measure-events-mark"
        />
        <FullscreenButton
          state={fullscreen}
          testId="measure-events-chart-fullscreen"
        />
      </div>
    </div>
  );
};

type ChartHintsProps = {
  region: RegionMarking;
  selection: ChartSelection;
  label: (order: number) => string;
};

/**
 * How to mark a region (marking, nothing dragged yet); the reviewer's pick
 * staying in the EP/WP pane - "unpin" lets a hovered row show there again.
 */
export const ChartHints = ({
  region: { marking, draft },
  selection: { pinned, focus, onUnpin },
  label,
}: ChartHintsProps) => {
  const { t } = useTranslation();
  return (
    <>
      {marking && !draft && (
        <div className="me-mark-hint" data-testid="measure-events-mark-hint">
          {t('me_mark_hint')}
        </div>
      )}
      {pinned && focus != null && (
        <div className="me-pinned" data-testid="measure-events-pinned">
          {t('me_chart_pinned_hint', { sensor: label(focus) })}
          <PillButton
            label={t('me_chart_unpin')}
            variant="ghost"
            onClick={onUnpin}
            testId="measure-events-unpin"
          />
        </div>
      )}
    </>
  );
};

/** "+ N more" and, with roles, their legend (● founder, ○ recruit). */
export const ChartFoot = ({
  rows,
  hasRoles,
}: {
  rows: SensorRows;
  hasRoles: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <div className="me-chart-foot">
      <MoreSensorsButton rows={rows} testId="measure-events-sensors-more" />
      {hasRoles && (
        <span
          className="me-roles-legend"
          data-testid="measure-events-roles-legend"
        >
          {t('me_roles_legend')}
        </span>
      )}
    </div>
  );
};

/** Open-Meteo's licence (CC BY 4.0) asks for the attribution. */
export const WeatherAttribution = () => {
  const { t } = useTranslation();
  return (
    <div
      className="me-chart-attribution"
      data-testid="measure-events-weather-attribution"
    >
      {t('me_chart_weather_data')}{' '}
      <a
        href="https://open-meteo.com/"
        target="_blank"
        rel="noopener noreferrer"
      >
        Open-Meteo
      </a>{' '}
      (CC BY 4.0)
    </div>
  );
};
