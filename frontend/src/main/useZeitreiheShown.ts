import {
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { TREND_COLORS } from '../components/device/ThresholdTrendChart';
import { DISABLED_SENSOR_STROKE } from '../components/device/disabledSensors';
import { useLatestRef } from '../components/ui/useLatestRef';
import {
  byPeak,
  defaultZeitreiheIds,
  selectedFirst,
  toggledId,
  type ZeitreiheSensor,
} from './zeitreiheSensors';

/** The sensors of the plot as by id, the triggered ones (by peak) and the default choice. */
const useSensorLists = (sensors: ZeitreiheSensor[]) => {
  const byId = useMemo(
    () => new Map(sensors.map((sensor) => [sensor.id, sensor])),
    [sensors],
  );
  const triggeredIds = useMemo(
    () =>
      sensors
        .filter((sensor) => sensor.triggered)
        .sort(byPeak)
        .map((sensor) => sensor.id),
    [sensors],
  );
  const defaultIds = useMemo(() => defaultZeitreiheIds(sensors), [sensors]);
  return { byId, triggeredIds, defaultIds };
};

/**
 * Takes `key` over once it changes (a request, a pick on the plan) - once
 * `ready` (the sensors are there). Adjusted during render, not in an effect.
 */
const useAdoptOnChange = <K>(
  key: K,
  initial: K,
  ready: boolean,
  adopt: () => void,
) => {
  const [applied, setApplied] = useState<K>(initial);
  if (key !== applied && ready) {
    setApplied(key);
    adopt();
  }
};

/** The picked sensors (null: the default selection) and "only the triggered ones". */
const useZeitreiheChoice = () => {
  // null: the default selection (it follows the data, e.g. another period).
  const [picked, setPicked] = useState<string[] | null>(null);
  const [onlyTriggered, setOnlyTriggered] = useState(false);
  /** Plots exactly `ids`, as if picked. */
  const choose = (ids: string[]) => {
    setPicked(ids);
    setOnlyTriggered(false);
  };
  const reset = () => {
    setPicked(null);
    setOnlyTriggered(false);
  };
  return {
    picked,
    setPicked,
    onlyTriggered,
    choose,
    reset,
    /** "Nur ausgelöste Sensoren": on - or off again (the default). */
    toggleOnlyTriggered: () => (onlyTriggered ? reset() : setOnlyTriggered(true)),
  };
};

/**
 * A new period can drop sensors - keep the choice of the others (none
 * left: the default again - the plot never goes empty). Not before the
 * sensors are there: a requested choice would be lost.
 */
const useKeepKnownSensors = (
  byId: Map<string, ZeitreiheSensor>,
  setPicked: Dispatch<SetStateAction<string[] | null>>,
  setHighlighted: Dispatch<SetStateAction<string | null>>,
) => {
  useEffect(() => {
    if (byId.size === 0) {
      return;
    }
    setPicked((current) => {
      const kept = current?.filter((id) => byId.has(id)) ?? null;
      return kept && kept.length > 0 ? kept : null;
    });
    setHighlighted((current) =>
      current && byId.has(current) ? current : null,
    );
  }, [byId, setPicked, setHighlighted]);
};

/** Tells `onShownChange` the plotted ids whenever they change. */
const useReportShown = (
  shownKey: string,
  onShownChange: ((ids: string[]) => void) | undefined,
) => {
  const onShownRef = useLatestRef(onShownChange);
  useEffect(() => {
    onShownRef.current?.(shownKey ? shownKey.split(',') : []);
  }, [shownKey, onShownRef]);
};

/** A plotted disabled sensor is gray - the others keep their slot's colour. */
const slotColor = (
  shownIds: string[],
  byId: Map<string, ZeitreiheSensor>,
  id: string,
) => {
  const index = shownIds.indexOf(id);
  if (index < 0) {
    return null;
  }
  return byId.get(id)?.disabled
    ? DISABLED_SENSOR_STROKE
    : TREND_COLORS[index % TREND_COLORS.length];
};

/**
 * Which sensors "Messwerte im Zeitverlauf" plots: the default choice, the
 * picked ones, only the triggered ones - plus the requested entries (an
 * escalation's quick link), the sensor picked on the plan, and the row or
 * line hovered right now.
 */
const useZeitreiheShown = ({
  sensors,
  selectedSensorId,
  requestedIds,
  onShownChange,
}: {
  sensors: ZeitreiheSensor[];
  selectedSensorId: number | null;
  requestedIds: string[] | null;
  onShownChange?: (ids: string[]) => void;
}) => {
  const { picked, setPicked, onlyTriggered, choose, ...choice } =
    useZeitreiheChoice();
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const { byId, triggeredIds, defaultIds } = useSensorLists(sensors);
  const ready = byId.size > 0;

  // The requested entries (once per request, once the sensors are there).
  useAdoptOnChange(requestedIds?.join(',') ?? '', '', ready, () => {
    const known = (requestedIds ?? []).filter((id) => byId.has(id));
    if (known.length) {
      choose(known);
    }
  });

  useKeepKnownSensors(byId, setPicked, setHighlighted);

  // A sensor picked on the plan joins the plot (once per pick - it can be
  // taken out again like any other).
  const selectedId =
    selectedSensorId != null ? `sensor-${selectedSensorId}` : null;
  const chosenIds = onlyTriggered ? triggeredIds : (picked ?? defaultIds);
  useAdoptOnChange(selectedId, null, ready, () => {
    if (selectedId && byId.has(selectedId)) {
      choose(
        chosenIds.includes(selectedId) ? chosenIds : [selectedId, ...chosenIds],
      );
    }
  });
  const shownIds = selectedFirst(chosenIds, selectedId);
  const shownKey = shownIds.join(',');
  useReportShown(shownKey, onShownChange);

  return {
    byId,
    triggeredIds,
    shownIds,
    shownKey,
    // The first entry is the selected sensor.
    primaryId: shownIds[0] ?? null,
    colorOf: (id: string) => slotColor(shownIds, byId, id),
    customized: onlyTriggered || picked != null,
    onlyTriggered,
    highlighted,
    setHighlighted,
    toggleSensor: (id: string) => choose(toggledId(shownIds, id)),
    ...choice,
  };
};

export default useZeitreiheShown;
