import { useMemo, useState } from 'react';
import type { CanvasMode, CanvasPicks } from './DmTransferCanvas';
import {
  assignLine,
  type BandLine,
  type BandProposal,
  drawLine,
  type Fraction,
  joinLines,
  lineOf,
  moveEnd,
  type PlanSize,
  pointLookup,
  removeLine,
  splitLine,
} from './dmTransferBands';
import type { BandEditor } from './useBandEdit';

/** A measure point (its band, if it has one) or a loose piece. */
export type Selection = { sensor: number } | { line: string } | null;

/** The edit actions of the toolbar and the keys. */
const useEditActions = (
  editor: BandEditor,
  proposals: BandProposal[],
  selection: Selection,
  setSelection: (selection: Selection) => void,
) => {
  const selectedKey =
    selection && 'line' in selection
      ? (editor.edit.lines.find((line) => line.key === selection.line)?.key ?? null)
      : selection
        ? (lineOf(editor.edit, selection.sensor)?.key ?? null)
        : null;
  const remove = () => {
    if (selectedKey) {
      editor.apply((edit) => removeLine(edit, selectedKey));
      if (selection && 'line' in selection) {
        setSelection(null);
      }
    }
  };
  const discard = () => {
    editor.discard(proposals);
    setSelection(null);
  };
  return { selectedKey, remove, discard };
};

/**
 * What is selected on the plan of DmTransferEditor, the tool picked (split,
 * join, draw) and what a click on a band, a point or the plan does with them.
 */
export const useBandPicks = (editor: BandEditor, proposals: BandProposal[], size: PlanSize) => {
  const [selection, setSelection] = useState<Selection>(null);
  const [mode, setMode] = useState<CanvasMode>('select');
  const [draft, setDraft] = useState<Fraction | null>(null);
  const pointOf = useMemo(() => pointLookup(proposals), [proposals]);
  const { selectedKey, remove, discard } = useEditActions(editor, proposals, selection, setSelection);
  const selectedSensor = selection && 'sensor' in selection ? selection.sensor : null;
  const selectedLine = editor.edit.lines.find((line) => line.key === selectedKey) ?? null;

  const done = () => {
    setMode('select');
    setDraft(null);
  };
  const selectLine = (line: BandLine) =>
    setSelection(line.sensor !== null ? { sensor: line.sensor } : { line: line.key });
  const toggleMode = (next: CanvasMode) => {
    setDraft(null);
    setMode((current) => (current === next ? 'select' : next));
  };

  const joinTo = (line: BandLine) => {
    if (selectedLine && selectedLine.key !== line.key) {
      const sensor = selectedLine.sensor ?? line.sensor;
      const key = selectedLine.key;
      editor.apply((edit) => joinLines(edit, key, line.key, size, pointOf));
      setSelection(sensor !== null ? { sensor } : { line: key });
    } else if (!selectedLine && selectedSensor !== null) {
      // A measure point without a band takes the line clicked.
      editor.apply((edit) => assignLine(edit, line.key, selectedSensor, size, pointOf));
    }
    done();
  };

  const onPlan = (at: Fraction) => {
    if (mode === 'draw' && selectedSensor !== null) {
      if (!draft) {
        setDraft(at);
        return;
      }
      const from = draft;
      editor.apply((edit) => drawLine(edit, selectedSensor, from, at, size, pointOf));
    } else if (mode === 'select') {
      setSelection(null);
    }
    done();
  };

  const picks: Omit<CanvasPicks, 'onHighlight'> = {
    onLine: (line, at) => {
      if (mode === 'split') {
        editor.apply((edit) => splitLine(edit, line.key, at, size, pointOf));
        selectLine(line);
        done();
      } else if (mode === 'join') {
        joinTo(line);
      } else if (mode === 'draw') {
        onPlan(at);
      } else {
        selectLine(line);
      }
    },
    onPoint: (sensor) => {
      const pointLine = lineOf(editor.edit, sensor);
      if (mode === 'draw') {
        const point = pointOf(sensor);
        if (point) {
          onPlan(point);
        }
      } else if (mode === 'join' && selectedLine?.sensor === null) {
        // A loose piece given to the measure point clicked.
        const key = selectedLine.key;
        editor.apply((edit) => assignLine(edit, key, sensor, size, pointOf));
        setSelection({ sensor });
        done();
      } else if (mode === 'join' && pointLine) {
        joinTo(pointLine);
      } else {
        setSelection({ sensor });
        done();
      }
    },
    onPlan,
    onDragBegin: editor.begin,
    onDragMove: (key, which, to, free) => editor.update((edit) => moveEnd(edit, key, which, to, size, free)),
  };

  return {
    selection,
    setSelection,
    selectedKey,
    selectedSensor,
    selectedLine,
    mode,
    draft,
    done,
    toggleMode,
    remove,
    discard,
    picks,
  };
};
