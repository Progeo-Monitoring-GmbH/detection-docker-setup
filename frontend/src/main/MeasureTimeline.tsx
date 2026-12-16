import { useMemo, useRef, useState } from 'react';
import { Alert, Spinner } from 'react-bootstrap';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import { FullscreenButton, FullscreenFrame, useFullscreen } from '../components/ui/kit/Fullscreen';
import PanelCard from '../components/ui/kit/PanelCard';
import SearchableDataTable, { ROW_CLICK, type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import useIsMobile from '../components/ui/useIsMobile';
import { WheelZoomHint, usePlotlyTouchScroll, usePlotlyWheelZoom, useWheelHint } from '../components/ui/wheelZoom';
import { plotConfig } from '../styles/chartTheme';
import { formatDate } from './dateFormat';
import {
  DAY_MS,
  SECONDS_PER_MUX,
  SENSORS_PER_MUX,
  TIMELINE_RANGES,
  findOverlaps,
  type Overlap,
  type TimelineRange,
} from './measureTimelineModel';
import { timelineFigure, timelineHeight } from './measureTimelineFigure';
import useMeasureTimeline from './useMeasureTimeline';
import './MeasureTimeline.css';

// Ctrl + wheel zooms (usePlotlyWheelZoom stops the plain wheel), so Plotly's scrollZoom is on.
const CONFIG = { ...plotConfig, scrollZoom: true };

/** Around an overlap the table zooms to: a few times its length, at least this (ms). */
const FOCUS_PAD_MS = 20_000;
/** Overlaps per table page. */
const OVERLAP_PAGE = 10;

type Focus = { start: number; end: number; key: number };

const useOverlapColumns = (labelOf: (id: number) => string): SearchableColumn<Overlap>[] => {
  const { t } = useTranslation();
  return useMemo(
    () => [
      {
        id: 'start',
        name: t('measure_timeline_col_start'),
        sortable: true,
        selector: (overlap) => overlap.start,
        searchText: (overlap) => formatDate(overlap.start, 'dateTimeSeconds'),
        cell: (overlap) => <strong {...ROW_CLICK}>{formatDate(overlap.start, 'dateTimeSeconds')}</strong>,
        width: '200px',
      },
      {
        id: 'length',
        name: t('measure_timeline_col_length'),
        sortable: true,
        selector: (overlap) => overlap.end - overlap.start,
        cell: (overlap) => <span {...ROW_CLICK}>{((overlap.end - overlap.start) / 1000).toFixed(1)} s</span>,
        width: '140px',
      },
      {
        id: 'devices',
        name: t('measure_timeline_col_devices'),
        searchText: (overlap) => overlap.devices.map(labelOf).join(' '),
        cell: (overlap) => <strong {...ROW_CLICK}>{overlap.devices.map(labelOf).join(' / ')}</strong>,
        wrap: true,
        grow: 2,
      },
    ],
    [t, labelOf],
  );
};

/** Whether the loaded range holds overlaps - with how far it reaches. */
const OverlapStatus = ({ count, from, loading }: { count: number; from: number; loading: boolean }) => {
  const { t } = useTranslation();
  const since = formatDate(from, 'date');
  return (
    <Alert
      variant={count ? 'danger' : 'success'}
      className="measure-timeline-status"
      data-testid="measure-timeline-status"
    >
      {count
        ? t('measure_timeline_overlaps', { count, since })
        : t('measure_timeline_no_overlaps', { since })}
      {loading && (
        <span className="measure-timeline-loading">
          <Spinner animation="border" size="sm" /> {t('measure_timeline_loading_more')}
        </span>
      )}
    </Alert>
  );
};

/**
 * When the devices of a location measured: a row per device, each
 * measurement a bar from its start to its receive time (it lasts
 * sensors / 16 * 3 s). Devices measuring at the same time disturb each
 * other - those measurements and spans are red, listed below (a click
 * zooms there). Loaded after the device overview (`enabled`), the last 7
 * days first; a longer range up to a year loads on, chunk by chunk, the
 * timeline and its overlaps growing with it. Ctrl + wheel zooms.
 */
const MeasureTimeline = ({ locationId, enabled }: { locationId: number | null; enabled: boolean }) => {
  const { t } = useTranslation();
  const { data, range, loading, now, showRange } = useMeasureTimeline(locationId, enabled);
  const [focus, setFocus] = useState<Focus | null>(null);
  const fullscreen = useFullscreen();
  const [graphDiv, setGraphDiv] = useState<HTMLElement | null>(null);
  const [wheelHint, showWheelHint] = useWheelHint();
  usePlotlyWheelZoom(graphDiv, showWheelHint);
  usePlotlyTouchScroll(graphDiv);
  const plotRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();

  const overlaps = useMemo(() => (data ? findOverlaps(data.measurements) : null), [data]);
  const labels = useMemo(() => new Map((data?.devices ?? []).map((device) => [device.id, device.label])), [data]);
  const labelOf = useMemo(() => (id: number) => labels.get(id) ?? `#${id}`, [labels]);
  const columns = useOverlapColumns(labelOf);
  // Newest first.
  const spans = useMemo(() => [...(overlaps?.spans ?? [])].reverse(), [overlaps]);
  // Built only when its inputs change: a year holds tens of thousands of measurements.
  const figure = useMemo(() => {
    if (!data || !overlaps) {
      return null;
    }
    const pad = focus ? Math.max(FOCUS_PAD_MS, (focus.end - focus.start) * 3) : 0;
    const xRange: [number, number] = focus ? [focus.start - pad, focus.end + pad] : [now - range * DAY_MS, now];
    return timelineFigure({
      data,
      overlaps,
      xRange,
      // A new range or a picked overlap resets the zoom - arriving chunks keep it.
      revision: `${range}-${focus?.key ?? 0}`,
      fullscreen: fullscreen.active,
      compact: isMobile,
      t,
    });
  }, [data, overlaps, focus, now, range, fullscreen.active, isMobile, t]);

  if (!data || !overlaps || !figure) {
    return loading ? (
      <PanelCard title={t('measure_timeline_title')} testId="measure-timeline">
        <div className="measure-timeline-wait">
          <Spinner animation="border" size="sm" /> {t('measure_timeline_loading')}
        </div>
      </PanelCard>
    ) : null;
  }

  const pickRange = (value: string) => {
    setFocus(null);
    showRange(Number(value) as TimelineRange);
  };
  const zoomTo = (overlap: Overlap) => {
    setFocus({ start: overlap.start, end: overlap.end, key: (focus?.key ?? 0) + 1 });
    plotRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <FullscreenFrame state={fullscreen}>
      <PanelCard
        testId="measure-timeline"
        title={t('measure_timeline_title')}
        actions={
          <div className="measure-timeline-actions">
            <SegmentedControl
              options={TIMELINE_RANGES.map((days) => ({
                value: String(days),
                label: t(days === 365 ? 'measure_timeline_range_year' : 'measure_timeline_range_days', { count: days }),
              }))}
              value={String(range)}
              onChange={pickRange}
              testId="measure-timeline-range"
            />
            <FullscreenButton state={fullscreen} testId="measure-timeline-fullscreen" />
          </div>
        }
      >
        <p className="measure-timeline-hint">
          {t('measure_timeline_hint', { sensors: SENSORS_PER_MUX, seconds: SECONDS_PER_MUX })}
        </p>
        <OverlapStatus count={overlaps.spans.length} from={data.from} loading={loading} />
        {figure.rows.length === 0 ? (
          <div className="measure-timeline-empty" data-testid="measure-timeline-empty">
            {t('measure_timeline_empty')}
          </div>
        ) : (
          <div className="measure-timeline-plot" ref={plotRef}>
            <WheelZoomHint visible={wheelHint} testId="measure-timeline-wheel-hint" />
            <Plot
              data={figure.traces}
              layout={figure.layout as never}
              config={CONFIG}
              onInitialized={(_, div) => setGraphDiv(div as HTMLElement)}
              useResizeHandler
              className="measure-timeline-figure"
              style={{ height: fullscreen.active ? '80vh' : `${timelineHeight(figure.rows.length)}px` }}
            />
          </div>
        )}
        {spans.length > 0 && (
          <SearchableDataTable
            columns={columns}
            data={spans}
            keyField="start"
            defaultSortFieldId="start"
            defaultSortAsc={false}
            onRowClicked={zoomTo}
            pointerOnHover
            highlightOnHover
            dense
            pagination={spans.length > OVERLAP_PAGE}
            paginationPerPage={OVERLAP_PAGE}
            paginationComponentOptions={{
              rowsPerPageText: t('locations_rows_per_page'),
              rangeSeparatorText: t('locations_range_separator'),
            }}
            labels={{
              placeholder: t('measure_timeline_search'),
              count: (shown, total) => t('devices_search_count', { count: shown, total }),
            }}
            mobileColumns={['start', 'devices']}
            testId="measure-timeline-overlaps"
          />
        )}
      </PanelCard>
    </FullscreenFrame>
  );
};

export default MeasureTimeline;
