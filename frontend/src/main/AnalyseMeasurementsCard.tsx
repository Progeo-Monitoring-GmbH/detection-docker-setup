import type { ReactNode } from 'react';
import { Button, Form, Spinner } from 'react-bootstrap';
import { ToggleOff, ToggleOn } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import MeasurementSamplesCompareChart, {
  type MeasurementCompareRow,
} from '../components/device/MeasurementSamplesCompareChart.tsx';
import type { SensorNaming } from '../components/device/sensorNaming';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import type { ProfileRange } from './NoiseProfilePanel';

type AnalyseMeasurementsCardProps = {
  devices: { id: number; display_name: string }[];
  shownDevice: number | null;
  onDeviceChange: (device: number) => void;
  /** Every device's measurements at once - the select then shows none. */
  allDevices: boolean;
  onAllDevicesChange: (all: boolean) => void;
  sensorNaming: SensorNaming | null;
  /** Spans without a measurement for over 24 h - gray on the third plot. */
  offlineSpans: { from: number; to: number }[];
  canSwitchSensors: boolean;
  sensors: number[];
  selectedEnabled: number[];
  selectedDisabled: number[];
  switchingSensors: boolean;
  onRequestDisable: () => void;
  onEnable: () => void;
  measurementTotal: number;
  measurements: MeasurementCompareRow[];
  measurementsLoading: boolean;
  shownMeasurements: MeasurementCompareRow[];
  onChartZoom: (range: { from: number; to: number } | null) => void;
  frameTime: number | null;
  onFrameTimeChange: (time: number | null) => void;
  onSensorsChange: (sensors: number[]) => void;
  offerSensorHistory: boolean;
  shownSensorHistory: MeasurementCompareRow[] | null;
  sensorHistoryLoading: boolean;
  onToggleSensorHistory: (() => void) | null;
  threshold: number | null;
  sensorThresholds: Map<number, number>;
  disabledSensors: Set<number>;
  maskLines: { ep: number[]; wp: number[] } | null;
  offerNoiseProfiles: boolean;
  profileRange: ProfileRange | null;
  onProfileRangeChange: (range: ProfileRange | null) => void;
  /** Staff: "mark as event" for the picked span and sensors (MarkMeasureEventButton). */
  markAction?: ReactNode;
};

const AnalyseMeasurementsCard = ({
  devices,
  shownDevice,
  onDeviceChange,
  allDevices,
  onAllDevicesChange,
  sensorNaming,
  offlineSpans,
  canSwitchSensors,
  sensors,
  selectedEnabled,
  selectedDisabled,
  switchingSensors,
  onRequestDisable,
  onEnable,
  measurementTotal,
  measurements,
  measurementsLoading,
  shownMeasurements,
  onChartZoom,
  frameTime,
  onFrameTimeChange,
  onSensorsChange,
  offerSensorHistory,
  shownSensorHistory,
  sensorHistoryLoading,
  onToggleSensorHistory,
  threshold,
  sensorThresholds,
  disabledSensors,
  maskLines,
  offerNoiseProfiles,
  profileRange,
  onProfileRangeChange,
  markAction,
}: AnalyseMeasurementsCardProps) => {
  const { t } = useTranslation();

  return (
    <PanelCard
      testId="analyse-measurements"
      title={t('analyse_measurements_title')}
      actions={
        <div className="d-flex flex-wrap align-items-center gap-3">
          {devices.length > 1 && (
            <div className="d-flex align-items-center gap-2">
              <Form.Select
                size="sm"
                aria-label={t('analyse_device')}
                title={t('analyse_device')}
                value={allDevices ? '' : (shownDevice ?? '')}
                onChange={(event) =>
                  onDeviceChange(Number(event.target.value))
                }
                className="analyse-device-select"
                data-testid="analyse-device-select"
              >
                {allDevices && (
                  <option value="" disabled>
                    {t('analyse_all_devices_selected', {
                      count: devices.length,
                    })}
                  </option>
                )}
                {devices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.display_name}
                  </option>
                ))}
              </Form.Select>
              <PillButton
                testId="analyse-all-devices"
                variant={allDevices ? 'accent' : 'ghost'}
                label={t('analyse_all_devices', { count: devices.length })}
                title={t('analyse_all_devices_title')}
                onClick={() => onAllDevicesChange(!allDevices)}
              />
            </div>
          )}
          {canSwitchSensors && sensors.length > 0 && (
            <div
              className="d-flex flex-wrap gap-2"
              data-testid="analyse-sensor-switch"
            >
              {selectedEnabled.length > 0 && (
                <Button
                  size="sm"
                  variant="outline-secondary"
                  disabled={switchingSensors}
                  onClick={onRequestDisable}
                  title={t('analyse_sensors_disable_title')}
                  data-testid="analyse-sensor-disable"
                >
                  <ToggleOff className="me-1" />
                  {t('analyse_sensors_disable', {
                    count: selectedEnabled.length,
                  })}
                </Button>
              )}
              {selectedDisabled.length > 0 && (
                <Button
                  size="sm"
                  variant="outline-success"
                  disabled={switchingSensors}
                  onClick={onEnable}
                  title={t('analyse_sensors_enable_title')}
                  data-testid="analyse-sensor-enable"
                >
                  <ToggleOn className="me-1" />
                  {t('analyse_sensors_enable', {
                    count: selectedDisabled.length,
                  })}
                </Button>
              )}
            </div>
          )}
          {markAction}
          {/* Disabling is only offered for picked sensors - without this
              line nobody finds out that a click on a column (or a sensor on
              the plan) is what brings the button up. */}
          {canSwitchSensors &&
            sensors.length === 0 &&
            measurements.length > 0 && (
              <span
                className="text-muted small"
                data-testid="analyse-sensor-switch-hint"
              >
                {t('analyse_sensors_pick_hint')}
              </span>
            )}
        </div>
      }
    >
      {measurementTotal > measurements.length && (
        <div
          className="text-muted small mb-2"
          data-testid="analyse-measurements-spread"
        >
          {t('analyse_spread', {
            count: measurements.length,
            total: measurementTotal,
          })}
        </div>
      )}
      {measurementsLoading && measurements.length === 0 ? (
        <div
          className="d-flex justify-content-center align-items-center py-5 text-muted"
          data-testid="analyse-measurements-loading"
        >
          <Spinner animation="border" className="me-2" /> {t('ui_loading')}
        </div>
      ) : measurements.length === 0 ? (
        <div
          className="text-muted py-4 text-center"
          data-testid="analyse-measurements-empty"
        >
          {t('analyse_no_measurements')}
        </div>
      ) : (
        <MeasurementSamplesCompareChart
          rows={shownMeasurements}
          frameSlider
          hideFrameSlider
          onVisibleRangeChange={onChartZoom}
          sliderPlayKey={false}
          hideChrome
          time={frameTime}
          onTimeChange={onFrameTimeChange}
          sensors={sensors}
          onSensorsChange={onSensorsChange}
          sensorHistoryRows={offerSensorHistory ? shownSensorHistory : null}
          onToggleSensorHistory={
            offerSensorHistory ? onToggleSensorHistory : null
          }
          isLoadingSensorHistory={sensorHistoryLoading}
          threshold={threshold}
          sensorThresholds={sensorThresholds}
          disabledSensors={disabledSensors}
          maskLines={maskLines}
          selectedRange={offerNoiseProfiles ? profileRange : null}
          onRangeSelect={offerNoiseProfiles ? onProfileRangeChange : null}
          sensorNaming={sensorNaming}
          offlineSpans={offlineSpans}
        />
      )}
    </PanelCard>
  );
};

export default AnalyseMeasurementsCard;
