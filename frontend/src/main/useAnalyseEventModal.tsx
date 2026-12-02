import { useMemo, useState } from 'react';
import type { EventLanes } from '../components/device/FrameSlider';
import { EventClassHelpBody } from './staff/EventClassHelp';
import type { EventClass } from './staff/measureEvents';
import MeasureEventModal from './staff/MeasureEventModal';

/**
 * Staff on the Analyse page: the frame slider's measure events completed -
 * Ctrl/⌘ + click on one shows it in a modal (`modal`, rendered by the page),
 * and each class in the legend explains itself with an example plot.
 */
export const useAnalyseEventModal = (lanes: EventLanes | null) => {
  const [openId, setOpenId] = useState<number | null>(null);
  const events = useMemo(
    () =>
      lanes && {
        ...lanes,
        onOpen: setOpenId,
        kinds: lanes.kinds.map((kind) => ({
          ...kind,
          help: <EventClassHelpBody cls={kind.key as EventClass} />,
        })),
      },
    [lanes],
  );
  const modal = <MeasureEventModal id={openId} onHide={() => setOpenId(null)} />;
  return { events, modal };
};
