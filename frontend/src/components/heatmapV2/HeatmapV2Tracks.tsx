import { useMemo } from 'react';
import { Alert, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatDate } from '../../main/dateFormat';
import SearchableDataTable, { type SearchableColumn } from '../ui/kit/SearchableDataTable';
import SegmentedControl from '../ui/kit/SegmentedControl';
import type { PeakHistory, TrackFilter, TrackSummary } from './heatmapV2PeakHistory';

type HeatmapV2TracksProps = {
  history: PeakHistory | null;
  loading: boolean;
  failed: boolean;
  filter: TrackFilter;
  onFilter: (filter: TrackFilter) => void;
  selected: number | null;
  /** A track picked in the table (again: none) - drawn bold on the map. */
  onSelect: (track: number | null) => void;
};

const fmt = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value) ? '—' : value.toFixed(digits);

/**
 * The course of the heatmap maxima (staff): the stored snapshots of the
 * reference configuration in the page's period, one row per track - where
 * the maximum stood, how long and how far it stood out, the measure events
 * it led to. The conspicuous ones first; a row picks its track on the map.
 */
const HeatmapV2Tracks = ({ history, loading, failed, filter, onFilter, selected, onSelect }: HeatmapV2TracksProps) => {
  const { t } = useTranslation();
  const unit = history?.unit ?? 'mV';

  const columns: SearchableColumn<TrackSummary>[] = useMemo(
    () => [
      {
        id: 'track',
        name: t('heatmap_v2_tracks_col_track'),
        sortable: true,
        selector: (row) => row.track,
        searchText: (row) => `T${row.track}`,
        cell: (row) => (
          <span>
            <strong>{`T${row.track}`}</strong>
            {row.conspicuous && (
              <span className="badge heatmap-v2-track-badge" title={t('heatmap_v2_tracks_conspicuous_title')}>
                {t('heatmap_v2_tracks_conspicuous')}
              </span>
            )}
          </span>
        ),
        width: '150px',
      },
      {
        id: 'sensor',
        name: t('heatmap_v2_col_point'),
        sortable: true,
        selector: (row) => row.sensor ?? -Infinity,
        searchText: (row) => `${row.sensor ?? ''} ${row.sensor_name ?? ''}`,
        cell: (row) => <strong>{row.sensor == null ? '—' : row.sensor_name ? `${row.sensor} · ${row.sensor_name}` : row.sensor}</strong>,
        width: '140px',
      },
      {
        id: 'period',
        name: t('heatmap_v2_tracks_col_period'),
        sortable: true,
        selector: (row) => row.first,
        cell: (row) => (
          <span>
            <strong>{formatDate(row.first)}</strong> – <strong>{formatDate(row.last)}</strong>
          </span>
        ),
        minWidth: '260px',
      },
      { id: 'count', name: t('heatmap_v2_tracks_col_count'), sortable: true, selector: (row) => row.count, width: '110px' },
      {
        id: 'z',
        name: t('heatmap_v2_tracks_col_z'),
        sortable: true,
        selector: (row) => row.max_z ?? -Infinity,
        cell: (row) => <strong>{fmt(row.max_z, 1)}</strong>,
        width: '90px',
      },
      {
        id: 'value',
        name: `${t('heatmap_v2_tracks_col_value')} [${unit}]`,
        sortable: true,
        selector: (row) => row.max_value,
        cell: (row) => fmt(row.max_value),
        width: '120px',
      },
      {
        id: 'position',
        name: 'x / y [m]',
        cell: (row) => `${fmt(row.x_m, 1)} / ${fmt(row.y_m, 1)}`,
        width: '120px',
      },
      {
        id: 'edge',
        name: t('heatmap_v2_tracks_col_edge'),
        sortable: true,
        selector: (row) => row.edge_share,
        cell: (row) => `${Math.round(row.edge_share * 100)} %`,
        width: '80px',
      },
      {
        id: 'events',
        name: t('heatmap_v2_tracks_col_events'),
        ignoreRowClick: true,
        cell: (row) =>
          row.events.length ? (
            <span className="heatmap-v2-track-events">
              {row.events.map((id) => (
                <Link key={id} to={`/staff/measure-events/?event=${id}`} data-testid="heatmap-v2-track-event">
                  {`#${id}`}
                </Link>
              ))}
            </span>
          ) : (
            '—'
          ),
        minWidth: '110px',
      },
    ],
    [t, unit],
  );

  const config = history?.config;
  return (
    <section className="heatmap-v2-tracks" data-testid="heatmap-v2-tracks">
      <div className="heatmap-v2-tracks-head">
        <h3 className="heatmap-v2-tracks-title">{t('heatmap_v2_tracks_title')}</h3>
        <SegmentedControl
          options={[
            { value: 'conspicuous', label: t('heatmap_v2_tracks_filter_conspicuous') },
            { value: 'all', label: t('heatmap_v2_tracks_filter_all') },
          ]}
          value={filter}
          onChange={(value) => onFilter(value as TrackFilter)}
          testId="heatmap-v2-tracks-filter"
        />
        {loading && <Spinner animation="border" size="sm" />}
      </div>
      {history && config && (
        <div className="small text-muted" data-testid="heatmap-v2-tracks-info">
          {t('heatmap_v2_tracks_info', {
            count: config.count,
            hours: history.block_hours,
            snapshots: history.snapshots.length,
            z: history.z_min,
            streak: history.streak_min,
          })}
        </div>
      )}
      {failed && (
        <Alert variant="warning" className="heatmap-v2-alert">
          {t('heatmap_v2_tracks_failed')}
        </Alert>
      )}
      {history && history.other_config > 0 && (
        <Alert variant="info" className="heatmap-v2-alert" data-testid="heatmap-v2-tracks-other">
          {t('heatmap_v2_tracks_other_config', { count: history.other_config })}
        </Alert>
      )}
      {history && history.snapshots.length === 0 && history.other_config === 0 && (
        <div className="small" data-testid="heatmap-v2-tracks-empty">
          {t('heatmap_v2_tracks_empty')}
        </div>
      )}
      {history && history.tracks.length > 0 && (
        <SearchableDataTable
          columns={columns}
          data={history.tracks}
          keyField="track"
          dense
          highlightOnHover
          pointerOnHover
          onRowClicked={(row: TrackSummary) => onSelect(row.track === selected ? null : row.track)}
          conditionalRowStyles={[
            { when: (row: TrackSummary) => row.track === selected, classNames: ['heatmap-v2-track-row--selected'] },
          ]}
          labels={{
            placeholder: t('heatmap_v2_search'),
            count: (count, total) => t('devices_search_count', { count, total }),
          }}
          mobileColumns={['track', 'sensor', 'z']}
          testId="heatmap-v2-tracks-table"
        />
      )}
    </section>
  );
};

export default HeatmapV2Tracks;
