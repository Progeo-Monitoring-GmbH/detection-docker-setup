import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Card,
  Col,
  Container,
  Form,
  ListGroup,
  Row,
  ProgressBar,
  Spinner,
} from 'react-bootstrap';
import {
  ArrowCounterclockwise,
  ArrowsFullscreen,
  BellFill,
  BellSlashFill,
  Trash3,
  Trash3Fill,
} from 'react-bootstrap-icons';
import {
  CircleMarker,
  MapContainer,
  Tooltip,
  useMap,
} from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { useTranslation } from 'react-i18next';

import { matchesLocationSearch } from '../components/location/locationSearch';
import PillButton from '../components/ui/kit/PillButton';
import { KeyChip } from '../components/ui/KeyHints';
import { useWheelHint, WheelZoomHint } from '../components/ui/wheelZoom';
import { useConsent } from '../components/privacy/ConsentProvider';
import MapConsentNotice from '../components/privacy/MapConsentNotice';
import { MapBaseTiles, MapLayerSwitch } from '../components/ui/MapBaseLayer';
import { useMapBaseLayer } from '../components/ui/mapLayers';
import { repeatedTestId } from '../testIds';
import {
  LOCATION_OFF_CLASS,
  LocationFlagIcons,
  useLocationFlags,
} from '../components/location/locationFlags';
import { AreaZoom, CtrlWheelZoom } from './LocationsMapControls';
import './LocationsMapView.css';
import {
  ageInfoFromDate,
  blendHexColor,
  buildLocationLabel,
  buildLocationMeta,
  hasCoordinates,
  isPurgeable,
  matchesStateFilter,
  PURGE_CANDIDATE_STATES,
  PURGEABLE_MARKER,
  STATE_BADGES,
  STATE_TITLES,
  stateStatsOf,
} from './locationsMapModel';
import {
  useLiveLocationEvents,
  useLocationMapRows,
  useMapPurgeToggle,
  useMarkerFlash,
  useToastsMuted,
} from './useLocationsMapData';

// Tiles: components/ui/mapLayers.ts (satellite / hybrid / street, or the
// own tile server of VITE_MAP_TILE_URL for offline deployments).

const DEFAULT_CENTER = [51.1657, 10.4515];

/**
 * Fits the map to the markers - until the user moves or zooms by hand
 * (`interactedRef`, also set by the zoom controls), so live updates never
 * yank the view away. `fitRequest` changes: fit again ("Show all").
 */
const MapViewportController = ({ markers, selectedLocation, interactedRef, fitRequest }) => {
  const map = useMap();
  // Signature of the markers' spatial content only (id + coordinates):
  // websocket updates that merely refresh last_measurement_at keep it.
  const fittedSignatureRef = useRef(null);
  const fitRequestRef = useRef(fitRequest);

  useEffect(() => {
    const markInteracted = () => {
      interactedRef.current = true;
    };
    map.on('dragstart', markInteracted);
    return () => {
      map.off('dragstart', markInteracted);
    };
  }, [map, interactedRef]);

  useEffect(() => {
    const requested = fitRequest !== fitRequestRef.current;
    fitRequestRef.current = fitRequest;
    if (interactedRef.current && !requested) {
      return;
    }
    const signature = markers
      .map((location) => `${location.id}:${location.latitude},${location.longitude}`)
      .sort()
      .join('|');
    if (signature === fittedSignatureRef.current && !requested) {
      return;
    }
    fittedSignatureRef.current = signature;
    interactedRef.current = false;

    if (!markers.length) {
      map.setView(DEFAULT_CENTER, 6);
      return;
    }
    map.fitBounds(
      markers.map((location) => [location.latitude, location.longitude]),
      { padding: [32, 32], maxZoom: 16 },
    );
  }, [map, markers, interactedRef, fitRequest]);

  useEffect(() => {
    if (!selectedLocation || !hasCoordinates(selectedLocation)) {
      return;
    }
    map.flyTo(
      [selectedLocation.latitude, selectedLocation.longitude],
      Math.max(map.getZoom(), 15),
      { duration: 0.35 },
    );
  }, [selectedLocation, map]);

  return null;
};


/** The marker's colours: by the age of its last measurement (grey and dashed when purgeable), whitened while it flashes. */
const markerPathOptions = (location, isSelected, flash) => {
  const ageInfo = ageInfoFromDate(location.last_measurement_at);
  const purgeable = isPurgeable(location);
  const fill = purgeable ? PURGEABLE_MARKER.fill : ageInfo.markerFill;
  const stroke = purgeable ? PURGEABLE_MARKER.stroke : ageInfo.markerStroke;
  const flashRatio = flash * 0.85;
  return {
    color: isSelected ? '#1d3557' : blendHexColor(stroke, '#ffffff', flashRatio),
    fillColor: blendHexColor(fill, '#ffffff', flashRatio),
    fillOpacity: purgeable ? 0.45 : Math.min(1, (isSelected ? 0.95 : 0.85) + flash * 0.12),
    weight: (isSelected ? 2 : 1) + flash,
    dashArray: purgeable ? '2 3' : undefined,
  };
};

/** The tooltip of a hovered or selected marker: the location's details. */
const MarkerTooltip = ({ location }) => {
  const { t } = useTranslation();
  const meta = buildLocationMeta(location);
  return (
    <Tooltip direction="top" offset={[0, -8]} opacity={1} permanent>
      <div className="locmap-tooltip" {...repeatedTestId('locations-map-tooltip', location.id)}>
        <div>
          <strong>{buildLocationLabel(location)}</strong>
        </div>
        {meta && <div>{meta}</div>}
        {location.manager && <div>Manager: {location.manager}</div>}
        {location.telefon && <div>Phone: {location.telefon}</div>}
        {location.mail && <div>Mail: {location.mail}</div>}
        <div>Devices: {location.device_count || 0}</div>
        <div>Last measurement: {ageInfoFromDate(location.last_measurement_at).label}</div>
        {isPurgeable(location) && (
          <div className="locmap-tooltip-purgeable" {...repeatedTestId('locations-map-tooltip-purgeable', location.id)}>
            <Trash3Fill size={11} className="me-1" />
            {t('locmap_purgeable_marked')}
          </div>
        )}
      </div>
    </Tooltip>
  );
};

/** The marker's radius: larger when hovered, largest when selected - and while it flashes. */
const markerRadius = (isHovered, isSelected, flash) => {
  const base = isSelected ? 6 : isHovered ? 5 : 4;
  return base + flash * 2.5;
};

/**
 * One location on the map. Memoized: a hover, a selection or a live update
 * re-renders the markers it concerns, not all of them. The tooltip only
 * exists while the marker is hovered or selected - one per marker made the
 * map slow with many locations.
 */
const LocationMarker = memo(({ location, isHovered, isSelected, flash, onHover, onLeave, onSelect }) => {
  const eventHandlers = useMemo(
    () => ({
      mouseover: () => onHover(location.id),
      mouseout: () => onLeave(location.id),
      click: () => onSelect(location.id),
    }),
    [location.id, onHover, onLeave, onSelect],
  );
  return (
    <CircleMarker
      center={[location.latitude, location.longitude]}
      radius={markerRadius(isHovered, isSelected, flash)}
      pathOptions={markerPathOptions(location, isSelected, flash)}
      eventHandlers={eventHandlers}
    >
      {(isHovered || isSelected) && <MarkerTooltip location={location} />}
    </CircleMarker>
  );
});
LocationMarker.displayName = 'LocationMarker';

/** The list item's classes: purgeable - and the stripes of every location table when switched off. */
const listItemClasses = (purgeable, notificationsOff) => {
  const classes = ['locmap-list-item'];
  if (purgeable) {
    classes.push('locmap-list-item--purgeable');
  }
  // Switched off (notifications off / purgeable): the stripes of every location table.
  if (purgeable || notificationsOff) {
    classes.push(LOCATION_OFF_CLASS);
  }
  return classes.join(' ');
};

/** The badge of a list item: "purgeable", the age of its last measurement - or (unmapped) its devices. */
const ListItemBadge = ({ location, purgeable, mapped, ageInfo }) => {
  const { t } = useTranslation();
  if (purgeable) {
    return (
      <Badge bg="light" text="dark">
        {t('locmap_purgeable_badge')}
      </Badge>
    );
  }
  return (
    <Badge bg={mapped ? ageInfo.badge : 'secondary'}>
      {mapped ? ageInfo.label : location.device_count || 0}
    </Badge>
  );
};

/** Mark a stale location purgeable - or take the mark back. */
const PurgeToggleButton = ({ location, purgeable, busy, onTogglePurgeable }) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="btn btn-sm locmap-purge-button"
      disabled={busy}
      title={purgeable ? t('locmap_purgeable_unmark_title') : t('locmap_purgeable_mark_title')}
      onClick={(event) => {
        event.stopPropagation();
        onTogglePurgeable(location);
      }}
      {...repeatedTestId('locations-map-purge-toggle', location.id)}
    >
      {purgeable ? <ArrowCounterclockwise size={12} className="me-1" /> : <Trash3 size={12} className="me-1" />}
      {purgeable ? t('locmap_purgeable_unmark') : t('locmap_purgeable_mark')}
    </button>
  );
};

/** Enter or space on the item itself (not on its button) selects it. */
const selectOnKey = (onSelect, id) => (event) => {
  if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    onSelect(id);
  }
};

/**
 * One location of the list - memoized like LocationMarker. Stale and
 * never-measured locations get a button to mark them purgeable (only the
 * flag, a later script deletes them); a marked location looks switched off
 * and can be unmarked. A div, not a button: it holds that button.
 */
const LocationListItem = memo(
  ({ location, notificationsOff, readinessScore, isFocused, busy, onHover, onLeave, onSelect, onTogglePurgeable }) => {
  const ageInfo = ageInfoFromDate(location.last_measurement_at);
  const mapped = hasCoordinates(location);
  const purgeable = isPurgeable(location);
  const candidate = purgeable || PURGE_CANDIDATE_STATES.has(ageInfo.state);
  return (
    <ListGroup.Item
      as="div"
      action
      role="button"
      tabIndex={0}
      active={isFocused}
      onMouseEnter={() => onHover(location.id)}
      onMouseLeave={() => onLeave(location.id)}
      onClick={() => onSelect(location.id)}
      onKeyDown={selectOnKey(onSelect, location.id)}
      className={listItemClasses(purgeable, notificationsOff)}
      {...repeatedTestId('locations-map-item', location.id)}
    >
      <div className="d-flex justify-content-between align-items-start gap-2">
        <div>
          <div className="fw-semibold">
            <LocationFlagIcons
              flags={{
                id: location.id,
                notifications_disabled: notificationsOff,
                purgeable,
                readiness_score: readinessScore,
              }}
              testKey={`map-${location.id}`}
            />
            {buildLocationLabel(location)}
          </div>
          <div className="small opacity-75">{buildLocationMeta(location) || 'No address data'}</div>
          <div className="small opacity-75">
            {mapped
              ? `${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`
              : 'No coordinates'}
          </div>
          <div className="small opacity-75">Last measurement: {ageInfo.label}</div>
        </div>
        <div className="d-flex flex-column align-items-end gap-1">
          <ListItemBadge location={location} purgeable={purgeable} mapped={mapped} ageInfo={ageInfo} />
          {candidate && (
            <PurgeToggleButton
              location={location}
              purgeable={purgeable}
              busy={busy}
              onTogglePurgeable={onTogglePurgeable}
            />
          )}
        </div>
      </div>
    </ListGroup.Item>
  );
  },
);
LocationListItem.displayName = 'LocationListItem';

/** The map card's head: the counts, "Show all", the message switch - and the activity load's progress. */
const MapCardHeader = ({ counts, toastsMuted, onToggleToasts, onShowAll, activityProgress }) => {
  const { t } = useTranslation();
  return (
    <Card.Header className="locmap-map-header">
      <span>Location Map</span>
      <span className="text-muted small" data-testid="locations-map-counts">
        {counts.mapped} mapped / {counts.filtered} filtered / {counts.total} total
      </span>
      <div className="locmap-toolbar">
        <span className="locmap-key-hint" data-testid="locations-map-zoom-hint">
          <KeyChip>Z</KeyChip> + {t('locmap_zoom_area_hint')}
        </span>
        <PillButton
          variant="ghost"
          icon={<ArrowsFullscreen size={13} />}
          label={t('locmap_show_all')}
          onClick={onShowAll}
          testId="locations-map-show-all"
        />
        <PillButton
          variant="ghost"
          active={toastsMuted}
          icon={toastsMuted ? <BellSlashFill size={13} /> : <BellFill size={13} />}
          label={toastsMuted ? t('locmap_toasts_off') : t('locmap_toasts_on')}
          title={t('locmap_toasts_title')}
          onClick={onToggleToasts}
          testId="locations-map-mute-toasts"
        />
      </div>
      {activityProgress && (
        <div className="locmap-progress" data-testid="locations-map-progress">
          <span className="small text-muted">
            {t('locmap_loading_activity', {
              done: activityProgress.done,
              total: activityProgress.total,
            })}
          </span>
          <ProgressBar
            now={activityProgress.done}
            max={Math.max(activityProgress.total, 1)}
            animated
            className="locmap-progress-bar"
          />
        </div>
      )}
    </Card.Header>
  );
};

/** A state badge's classes: the active one stands out, the others dim while one is active. */
const stateBadgeClasses = (state, stateFilter) => {
  const classes = ['locmap-state-badge'];
  if (stateFilter === state) {
    classes.push('locmap-state-badge--active');
  } else if (stateFilter !== 'all') {
    classes.push('locmap-state-badge--dimmed');
  }
  return classes.join(' ');
};

/** The state badges with their counts - each one filters the map and the list. */
const StateFilterBadges = ({ stateFilter, onStateFilter, total, stateStats }) => (
  <div className="d-flex flex-wrap gap-2 mb-3" data-testid="locations-map-state-counts">
    {STATE_BADGES.map(({ state, bg, text }) => (
      <Badge
        key={state}
        as="button"
        type="button"
        bg={bg}
        text={text}
        className={stateBadgeClasses(state, stateFilter)}
        aria-pressed={stateFilter === state}
        // A second click on the active state shows all again.
        onClick={() => onStateFilter((current) => (current === state ? 'all' : state))}
        {...repeatedTestId('locations-map-state-count', state)}
      >
        {state === 'purgeable' && <Trash3Fill size={10} className="me-1" />}
        {state === 'all' ? 'All' : STATE_TITLES[state]}:{' '}
        {state === 'all' ? total : stateStats[state]}
      </Badge>
    ))}
  </div>
);

/**
 * The map, its markers and controls - "Show all" (`fitRequest`) and the
 * zoom controls (`interactedRef`) steer its viewport.
 */
const LocationsMapCanvas = ({
  baseLayer,
  externalMaps,
  rows,
  selectedLocation,
  interactedRef,
  fitRequest,
  hoveredId,
  selectedId,
  flashOf,
  onHover,
  onLeave,
  onSelect,
  onShowWheelHint,
}) => {
  const markInteracted = useCallback(() => {
    interactedRef.current = true;
  }, [interactedRef]);
  return (
    <MapContainer
      center={DEFAULT_CENTER}
      zoom={6}
      className="locmap-map"
      // Canvas instead of one SVG element per marker - hundreds of markers stay fast.
      preferCanvas
      scrollWheelZoom={false}
    >
      {externalMaps && <MapBaseTiles layer={baseLayer} />}
      <MapViewportController
        markers={rows}
        selectedLocation={selectedLocation}
        interactedRef={interactedRef}
        fitRequest={fitRequest}
      />
      <AreaZoom onZoomed={markInteracted} />
      <CtrlWheelZoom onZoomed={markInteracted} onPlain={onShowWheelHint} />
      {rows.map((location) => (
        <LocationMarker
          key={location.id}
          location={location}
          isHovered={hoveredId === location.id}
          isSelected={selectedId === location.id}
          flash={flashOf(location.id)}
          onHover={onHover}
          onLeave={onLeave}
          onSelect={onSelect}
        />
      ))}
    </MapContainer>
  );
};

/** The search, state filter and selection of the map and its list. */
const useMapFilters = (rows) => {
  const [hoveredId, setHoveredId] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [searchText, setSearchText] = useState('');
  const [stateFilter, setStateFilter] = useState('all');
  const filteredRows = useMemo(
    () =>
      rows.filter(
        (location) => matchesStateFilter(location, stateFilter) && matchesLocationSearch(location, searchText),
      ),
    [rows, searchText, stateFilter],
  );
  const mappableRows = useMemo(() => filteredRows.filter(hasCoordinates), [filteredRows]);

  // A selection the filter hides is dropped (adjusted during render, not in
  // an effect) - it doesn't come back when the filter shows the row again.
  if (selectedId && !filteredRows.some((row) => row.id === selectedId)) {
    setSelectedId(null);
  }
  const selectedLocation = useMemo(
    () => filteredRows.find((row) => row.id === selectedId) || null,
    [selectedId, filteredRows],
  );

  // Stable handlers - the memoized markers and list items keep them.
  const hover = useCallback((id) => setHoveredId(id), []);
  const leave = useCallback((id) => setHoveredId((prev) => (prev === id ? null : prev)), []);
  const select = useCallback((id) => setSelectedId(id), []);
  return {
    hoveredId,
    selectedId,
    searchText,
    setSearchText,
    stateFilter,
    setStateFilter,
    filteredRows,
    mappableRows,
    selectedLocation,
    hover,
    leave,
    select,
  };
};

/**
 * Staff (superuser) map of every location: coloured by the age of its last
 * measurement, live updates over the websocket (marker flash + a message,
 * which can be muted). Data: GET /v1/location/map/ - only what the map
 * shows, cached for a minute by the backend.
 */
const LocationsMapView = () => {
  const { allows } = useConsent();
  const [baseLayer, setBaseLayer] = useMapBaseLayer();
  const { rows, setRows, loading, activityProgress, authRef } = useLocationMapRows();
  const { toastsMuted, toastsMutedRef, toggleToastsMuted } = useToastsMuted();
  const [fitRequest, setFitRequest] = useState(0);
  const [wheelHint, showWheelHint] = useWheelHint();
  const interactedRef = useRef(false);
  const { flash, flashOf } = useMarkerFlash();
  useLiveLocationEvents({ rows, setRows, flash, toastsMutedRef });

  const filters = useMapFilters(rows);
  const { filteredRows, mappableRows, hoveredId, selectedId } = filters;
  // Notifications switched off (the purge mark is in the rows): the list's stripes.
  const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);
  const { flagsOf } = useLocationFlags(rowIds);
  const stateStats = useMemo(() => stateStatsOf(rows), [rows]);
  const { purgeBusy, togglePurgeable } = useMapPurgeToggle(authRef, setRows);
  const externalMaps = allows('externalMaps');

  return (
    <Container fluid className="py-4" data-testid="page-locations-map">
      <Row className="g-3">
        <Col xl={9} lg={8}>
          <Card className="locmap-map-card" data-testid="locations-map-card">
            <MapCardHeader
              counts={{ mapped: mappableRows.length, filtered: filteredRows.length, total: rows.length }}
              toastsMuted={toastsMuted}
              onToggleToasts={toggleToastsMuted}
              onShowAll={() => setFitRequest((value) => value + 1)}
              activityProgress={activityProgress}
            />
            <Card.Body className="locmap-map-body" data-testid="locations-map-map">
              {loading ? (
                <div
                  className="d-flex justify-content-center align-items-center locmap-loading"
                  data-testid="locations-map-loading"
                >
                  <Spinner animation="border" />
                </div>
              ) : (
                <LocationsMapCanvas
                  baseLayer={baseLayer}
                  externalMaps={externalMaps}
                  rows={mappableRows}
                  selectedLocation={filters.selectedLocation}
                  interactedRef={interactedRef}
                  fitRequest={fitRequest}
                  hoveredId={hoveredId}
                  selectedId={selectedId}
                  flashOf={flashOf}
                  onHover={filters.hover}
                  onLeave={filters.leave}
                  onSelect={filters.select}
                  onShowWheelHint={showWheelHint}
                />
              )}
              {!loading && (
                <>
                  <WheelZoomHint visible={wheelHint} testId="locations-map-wheel-hint" />
                  {externalMaps && <MapLayerSwitch value={baseLayer} onChange={setBaseLayer} />}
                  <MapConsentNotice placement="top" />
                </>
              )}
            </Card.Body>
          </Card>
        </Col>

        <Col xl={3} lg={4}>
          <Card className="mb-3" data-testid="locations-map-filters">
            <Card.Header>Statistics & Filters</Card.Header>
            <Card.Body className="m-2">
              <div className="small text-muted mb-2">Location states - click one to filter</div>
              <StateFilterBadges
                stateFilter={filters.stateFilter}
                onStateFilter={filters.setStateFilter}
                total={rows.length}
                stateStats={stateStats}
              />

              <Form.Group className="mb-3" controlId="location-map-search">
                <Form.Label className="small mb-1">Search locations</Form.Label>
                <Form.Control
                  size="sm"
                  type="text"
                  placeholder="Name, address, postcode, city, project id…"
                  value={filters.searchText}
                  onChange={(event) => filters.setSearchText(event.target.value)}
                  data-testid="locations-map-search"
                />
              </Form.Group>
            </Card.Body>
          </Card>

          <Card className="locmap-list-card" data-testid="locations-map-list-card">
            <Card.Header data-testid="locations-map-list-count">
              Existing Locations ({filteredRows.length})
            </Card.Header>
            <ListGroup variant="flush" className="locmap-list" data-testid="locations-map-list">
              {filteredRows.map((location) => (
                <LocationListItem
                  key={location.id}
                  location={location}
                  isFocused={hoveredId === location.id || selectedId === location.id}
                  notificationsOff={flagsOf(location.id)?.notifications_disabled === true}
                  readinessScore={flagsOf(location.id)?.readiness_score ?? null}
                  busy={Boolean(purgeBusy[location.id])}
                  onHover={filters.hover}
                  onLeave={filters.leave}
                  onSelect={filters.select}
                  onTogglePurgeable={togglePurgeable}
                />
              ))}
              {!filteredRows.length && !loading && (
                <ListGroup.Item className="text-muted" data-testid="locations-map-empty">
                  No locations found for this filter.
                </ListGroup.Item>
              )}
            </ListGroup>
          </Card>
        </Col>
      </Row>
    </Container>
  );
};

export default LocationsMapView;
