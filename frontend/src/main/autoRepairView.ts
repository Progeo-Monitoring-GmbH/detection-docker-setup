/** How the Auto-Repair's review (LageplanAutoRepair) shows a line's label. */
import type { ReviewedCable } from './autoRepair';

type LineStatus = 'read' | 'inferred' | 'unreadable';

export const statusOf = (cable: ReviewedCable): LineStatus => {
  if (cable.inferred) {
    return 'inferred';
  }
  return cable.head_known ? 'read' : 'unreadable';
};

export const STATUS_LABELS: Record<LineStatus, string> = { read: 'Read', inferred: 'Inferred', unreadable: 'Unreadable' };

/** A line's colour on the overview: without a number unreadable, a number given by hand read. */
export const overviewStatus = (cable: ReviewedCable): LineStatus => {
  if (cable.number == null) {
    return 'unreadable';
  }
  return cable.numberEdited ? 'read' : statusOf(cable);
};

/** Class names joined - the empty ones left out. */
export const classNames = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');
