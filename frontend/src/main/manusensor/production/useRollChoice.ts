import { useEffect, useRef, useState } from 'react';
import type { OrderSession } from './useOrderSession';
import type { Roll, RollType } from './werkApi';

/** Both rolls, or the one of `type` with the other one kept - null while one is missing. */
const pairWith = (session: OrderSession, type: RollType, roll: Roll) => {
  const other = type === 'messband' ? session.lead : session.tape;
  if (!other) {
    return null;
  }
  return type === 'messband' ? { tape: roll, lead: other } : { tape: other, lead: roll };
};

/**
 * The roll dialog of the order: asked once at the start (as in the app), or
 * from a bar - both rolls chosen, or one changed from the marked cell on.
 */
export const useRollChoice = (session: OrderSession, activeId: () => string | undefined) => {
  const [rollTypes, setRollTypes] = useState<RollType[] | null>(null);
  const askedRolls = useRef(false);
  const { needsRolls, phase } = session;
  const anyOpen = session.captured + session.producedOnPaper < session.total;
  // The order starts with the choice of the rolls (as in the app) - once.
  useEffect(() => {
    if (phase === 'ready' && needsRolls && anyOpen && !askedRolls.current) {
      askedRolls.current = true;
      setRollTypes(['messband', 'vorlauf']);
    }
  }, [anyOpen, needsRolls, phase]);

  const rollsChosen = (chosen: Partial<Record<RollType, Roll>>) => {
    const types = rollTypes ?? [];
    setRollTypes(null);
    if (types.length > 1) {
      if (chosen.messband && chosen.vorlauf) {
        session.chooseRolls(chosen.messband, chosen.vorlauf);
      }
      return;
    }
    const type = types[0];
    const roll = type && chosen[type];
    if (!roll) {
      return;
    }
    // The first roll of a kind: chosen, not changed.
    const first = (type === 'messband' ? session.tape : session.lead) == null;
    const pair = first ? pairWith(session, type, roll) : null;
    if (pair) {
      session.chooseRolls(pair.tape, pair.lead);
      return;
    }
    session.changeRoll(type, roll, activeId());
  };

  /** A bar clicked: its roll - both while one is missing. */
  const askRoll = (type: RollType) =>
    setRollTypes(session.tape && session.lead ? [type] : ['messband', 'vorlauf']);

  return { rollTypes, setRollTypes, rollsChosen, askRoll, anyOpen };
};
