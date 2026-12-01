import type { ComponentProps } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PillButton from '../components/ui/kit/PillButton';
import ClimateChart, { type ClimateMetric } from '../components/device/ClimateChart';
import PanelCard from '../components/ui/kit/PanelCard';
import PlotHelp from '../components/ui/PlotHelp';
import { childTestId } from '../testIds';
import TimeRangeSelect from './TimeRangeSelect';
import type { TimeRange } from './timeRanges';
import type { ClimateMeasurementTools } from './useClimateMeasurementTools';

/** Superuser: rename the devices - and (pure climate objects) export, import, delete all measurements. */
const ClimateTools = ({
  testId,
  tools,
  offerMeasurementTools,
  onRename,
}: {
  testId: string;
  tools: ClimateMeasurementTools;
  offerMeasurementTools: boolean;
  onRename: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="climate-tools" data-testid={childTestId(testId, 'tools')}>
      <PillButton
        testId={childTestId(testId, 'rename-devices')}
        variant="ghost"
        label={t('device_rename_title')}
        disabled={tools.busy}
        onClick={onRename}
      />
      {offerMeasurementTools && (
        <>
          <PillButton
            testId={childTestId(testId, 'export')}
            variant="ghost"
            label={t('measurements_export')}
            disabled={tools.busy}
            onClick={tools.exportMeasurements}
          />
          <PillButton
            testId={childTestId(testId, 'import')}
            variant="ghost"
            label={t('measurements_import')}
            disabled={tools.busy}
            onClick={() => tools.importInputRef.current?.click()}
          />
          <input
            ref={tools.importInputRef}
            type="file"
            accept="application/json"
            className="climate-file-input"
            data-testid={childTestId(testId, 'import-file')}
            onChange={(event) => {
              tools.readImport(event.target.files);
              event.target.value = '';
            }}
          />
          <PillButton
            testId={childTestId(testId, 'clean')}
            variant="ghost"
            label={t('measurements_clean')}
            disabled={tools.busy}
            onClick={() => tools.setCleanOpen(true)}
          />
        </>
      )}
    </div>
  );
};

/** The toolbar above the charts: the own range toggle, the bucket of averaged data, the superuser tools. */
export const ClimateToolbar = ({
  testId,
  ranges,
  range,
  onRange,
  bucket,
  isSuperuser,
  ...toolProps
}: {
  testId: string;
  /** The offered ranges - null: the parent picks the range. */
  ranges: TimeRange[] | null;
  range: TimeRange;
  onRange: (range: TimeRange) => void;
  bucket: { key: string; count: number } | null;
  isSuperuser: boolean;
  tools: ClimateMeasurementTools;
  offerMeasurementTools: boolean;
  onRename: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="climate-toolbar" data-testid={childTestId(testId, 'toolbar')}>
      {ranges && (
        <TimeRangeSelect
          testId={childTestId(testId, 'range')}
          ranges={ranges}
          value={range}
          onChange={onRange}
        />
      )}
      {bucket && (
        <span className="climate-muted" data-testid={childTestId(testId, 'bucket')}>
          {t(bucket.key, { count: bucket.count })}
        </span>
      )}
      {isSuperuser && <ClimateTools testId={testId} {...toolProps} />}
    </div>
  );
};

type ChartProps = Omit<ComponentProps<typeof ClimateChart>, 'metric' | 'axisTitle' | 'unit' | 'emptyLabel'>;

/** One chart panel (humidity, temperature, battery): no access, loading - or the chart. */
export const ClimatePanel = ({
  testId,
  metric,
  title,
  axisTitle,
  unit,
  denied,
  loading,
  chart,
}: {
  testId: string;
  metric: ClimateMetric;
  title: string;
  axisTitle: string;
  unit: string;
  denied: boolean;
  /** Loading without data yet: the spinner. */
  loading: boolean;
  chart: ChartProps;
}) => {
  const { t } = useTranslation();
  const body = () => {
    if (denied) {
      return (
        <div className="climate-muted climate-muted--large" data-testid={childTestId(testId, metric, 'denied')}>
          {t('status_no_measurement_access')}
        </div>
      );
    }
    if (loading) {
      return (
        <div className="d-flex justify-content-center py-5 text-muted" data-testid={childTestId(testId, metric, 'loading')}>
          <Spinner animation="border" className="me-2" /> {t('ui_loading')}
        </div>
      );
    }
    return (
      <ClimateChart
        {...chart}
        metric={metric}
        axisTitle={axisTitle}
        unit={unit}
        emptyLabel={t('climate_empty')}
      />
    );
  };
  return (
    <PanelCard
      testId={childTestId(testId, metric)}
      title={title}
      actions={<PlotHelp topic="climate_chart" testId={childTestId(testId, metric, 'help')} />}
    >
      {body()}
    </PanelCard>
  );
};

/** The confirmations of the measurement tools: delete all, import the read file. */
export const ClimateToolDialogs = ({ testId, tools }: { testId: string; tools: ClimateMeasurementTools }) => {
  const { t } = useTranslation();
  const { pendingImport } = tools;
  return (
    <>
      <ConfirmDialog
        show={tools.cleanOpen}
        title={t('measurements_clean')}
        message={t('measurements_clean_confirm')}
        confirmLabel={t('measurements_clean')}
        cancelLabel={t('measurements_cancel')}
        onConfirm={tools.cleanMeasurements}
        onCancel={() => tools.setCleanOpen(false)}
        testId={childTestId(testId, 'clean-dialog')}
      />
      <ConfirmDialog
        show={pendingImport !== null}
        title={t('measurements_import')}
        message={t('measurements_import_confirm', { file: pendingImport?.file ?? '', count: pendingImport?.rows ?? 0 })}
        confirmLabel={t('measurements_import')}
        cancelLabel={t('measurements_cancel')}
        onConfirm={tools.importMeasurements}
        onCancel={tools.cancelImport}
        testId={childTestId(testId, 'import-dialog')}
      />
    </>
  );
};
