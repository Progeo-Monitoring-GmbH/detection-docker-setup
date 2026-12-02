import { createContext, useContext } from 'react';
import type { FineTuneEntry } from './thresholdFineTuneModel';

/** The picked thresholds - read by the cells, so the columns stay stable while sliding. */
export type Choices = {
  chosen: Record<string, number>;
  choose: (entry: FineTuneEntry, value: number) => void;
  buffer: number;
};
export const ChoiceContext = createContext<Choices>({
  chosen: {},
  choose: () => undefined,
  buffer: 25,
});

export const useChoices = () => useContext(ChoiceContext);
