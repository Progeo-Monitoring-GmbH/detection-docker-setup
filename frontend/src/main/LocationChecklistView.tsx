import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import { ArrowClockwise } from 'react-bootstrap-icons';
import { useAirtableEnabled } from '../../hooks/usePermissions';
import LocationPicker, {
  type PickableLocation,
} from '../components/location/LocationPicker';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import QaScoreboard from './QaScoreboard';
import useLocationParam from './useLocationParam';
import usePickableLocations from '../components/location/usePickableLocations';
import { ChecklistDetails } from './LocationChecklistParts';
import { ChecklistOverview } from './LocationChecklistOverview';
import {
  AirtableConfirmDialog,
  useAirtableFix,
} from './LocationChecklistAirtable';
import { useLocationReadiness } from './useLocationReadiness';
import './LocationChecklistView.css';

// The pure rules live in locationChecklistModel.ts (tested via this module).
export { checkDetail, checkPoints, fixPath } from './locationChecklistModel';
export type { ReadinessCheck } from './locationChecklistModel';

/**
 * "Is the location ready?" (staff): the checklist of one location
 * (?location=<id>) - every check of the backend's location_readiness with
 * what is missing and a link to where it is fixed - and, without a
 * location, every location's stored score, lowest first.
 */

/** The title with "check again" and the location picker. */
const ChecklistHeader = ({
  locations,
  locationsLoading,
  locationId,
  selectLocation,
  busy,
  recheck,
}: {
  locations: PickableLocation[];
  locationsLoading: boolean;
  locationId: number | null;
  selectLocation: (location: PickableLocation | null) => void;
  busy: boolean;
  recheck: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <PanelCard
      title={t('readiness_title')}
      testId="checklist-header"
      actions={
        <PillButton
          variant="ghost"
          icon={<ArrowClockwise size={14} />}
          label={t('readiness_recheck')}
          disabled={busy}
          onClick={recheck}
          testId="checklist-recheck"
        />
      }
    >
      <div className="checklist-picker">
        <LocationPicker
          id="checklist-location"
          locations={locations}
          value={locationId}
          onChange={selectLocation}
          loading={locationsLoading}
          testId="checklist-location"
        />
      </div>
      <div className="small text-muted mt-2">{t('readiness_intro')}</div>
    </PanelCard>
  );
};

const LocationChecklistView = () => {
  const { locationId, selectLocation } = useLocationParam();

  const { locations, setLocations, locationsLoading } = usePickableLocations(
    'devices_locations_failed',
  );
  const readiness = useLocationReadiness(locationId, setLocations);
  const airtable = useAirtableFix(readiness.applyReadiness);
  const airtableEnabled = useAirtableEnabled();

  return (
    <div className="location-checklist" data-testid="location-checklist">
      {/* Above the checklist, with or without a location - loaded on demand. */}
      <QaScoreboard />
      <ChecklistHeader
        locations={locations}
        locationsLoading={locationsLoading}
        locationId={locationId}
        selectLocation={selectLocation}
        busy={readiness.loading || readiness.overviewLoading}
        recheck={() =>
          void (locationId !== null
            ? readiness.loadReadiness(locationId)
            : readiness.loadOverview())
        }
      />

      {locationId === null && (
        <ChecklistOverview
          overview={readiness.overview}
          loading={readiness.overviewLoading}
          selectLocation={selectLocation}
        />
      )}
      {locationId !== null && readiness.loading && !readiness.readiness && (
        <div className="text-center py-4" data-testid="checklist-loading">
          <Spinner animation="border" size="sm" />
        </div>
      )}
      {locationId !== null && readiness.readiness && (
        <ChecklistDetails
          data={readiness.readiness}
          airtable={{
            enabled: airtableEnabled,
            linking: airtable.linkingAirtable,
            preview: airtable.previewAirtable,
          }}
        />
      )}

      <AirtableConfirmDialog fix={airtable} />
    </div>
  );
};

export default LocationChecklistView;
