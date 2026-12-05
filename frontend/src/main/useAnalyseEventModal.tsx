import { useMemo, useState } from 'react';
import type { EventLanes } from '../components/device/FrameSlider';
import type { EventSpan } from '../components/device/frameSliderMath';
import { EventClassHelpBody } from './staff/EventClassHelp';
import type { EventClass } from './staff/measureEvents';
import MeasureEventModal from './staff/MeasureEventModal';

/**
 * Staff on the Analyse page: the frame slider's measure events completed -
 * Ctrl/⌘ + click on one shows it in a modal (`modal`, rendered by the page),
 * each class in the legend explains itself with an example plot, and the
 * sensors of the event hovered are pointed out on the plan (`hoveredSensors`).
 */
export const useAnalyseEventModal = (lanes: EventLanes | null) => {
  const [openId, setOpenId] = useState<number | null>(null);
  const [hovered, setHovered] = useState<{ lanes: EventLanes; sensors: number[] } | null>(null);
  const events = useMemo(
    () =>
      lanes && {
        ...lanes,
        onOpen: setOpenId,
        onHover: (span: EventSpan | null) => setHovered(span?.sensors?.length ? { lanes, sensors: span.sensors } : null),
        kinds: lanes.kinds.map((kind) => ({
          ...kind,
          help: <EventClassHelpBody cls={kind.key as EventClass} />,
        })),
      },
    [lanes],
  );
  const modal = <MeasureEventModal id={openId} onHide={() => setOpenId(null)} />;
  // Only while its lanes are shown: other ones (another period) drop it.
  const hoveredSensors = hovered && hovered.lanes === lanes ? hovered.sensors : null;
  return { events, modal, hoveredSensors };
};
