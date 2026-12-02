import { useTranslation } from 'react-i18next';
import PillButton from '../../components/ui/kit/PillButton';
import type { MeasureEventSensorSeries } from './measureEvents';

/** The sensor rows the charts show and the "+ N more" switch. */
export type SensorRows = {
  /** The event's sensors in the shown order, up to the cap unless expanded. */
  sensors: MeasureEventSensorSeries[];
  /** Sensors beyond the cap (0: none) - "+ N more" shows them, and hides them again. */
  moreCount: number;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
};

/** "+ N more" / "fewer" - nothing while all sensors fit. */
export const MoreSensorsButton = ({
  rows,
  testId,
}: {
  rows: SensorRows;
  testId: string;
}) => {
  const { t } = useTranslation();
  if (!(rows.moreCount > 0)) {
    return null;
  }
  return (
    <PillButton
      label={
        rows.expanded
          ? t('me_sensors_less')
          : t('me_sensors_more', { count: rows.moreCount })
      }
      variant="ghost"
      onClick={() => rows.onExpandedChange(!rows.expanded)}
      testId={testId}
    />
  );
};
