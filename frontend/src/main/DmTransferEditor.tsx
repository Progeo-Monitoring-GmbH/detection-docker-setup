import { type KeyboardEvent, useMemo, useRef, useState } from 'react';
import { type TableColumn } from 'react-data-table-component';
import { Arrow90degLeft, Link45deg, Pencil, Scissors, Trash } from 'react-bootstrap-icons';
import { usePlanViewBox } from '../components/device/usePlanViewBox';
import PillButton from '../components/ui/kit/PillButton';
import SearchableDataTable, { ROW_CLICK } from '../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../testIds';
import DmTransferCanvas, { type CanvasMode, type CanvasPicks } from './DmTransferCanvas';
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
  STATUS_LABELS,
  STATUSES,
} from './dmTransferBands';
import { type BandEditor } from './useBandEdit';

/**
 * The bands of dm-Transfer on the plan and in a table - and their editing,
 * for plans whose bands the detection got wrong (old drawings): an end
 * dragged (shorter or longer), a band split or joined, a loose piece given
 * to a measure point, a band drawn or removed. Every edit can be undone.
 */

/** A measure point (its band, if it has one) or a loose piece. */
type Selection = { sensor: number } | { line: string } | null;

const MODE_HINTS: Record<CanvasMode, string> = {
  select:
    'Click a band to select it, then drag its ends to make it shorter or longer (Shift: freely). ' +
    'Ctrl + wheel or the buttons zoom, dragging moves the plan, a double click shows it whole.',
  split:
    'Click the band where it is to be split. The measure point keeps the piece it lies on; ' +
    'the other becomes a loose piece (grey) - join it to a band or give it to a measure point.',
  join:
    'Click the band or piece to join to the selected one - the band then runs from end to end of both. ' +
    'With a loose piece selected, a measure point (ring) clicked gets it as its band.',
  draw: "Click the band's two ends - a click on the measure point's ring starts it exactly there.",
};

const ROWS_PER_PAGE = 15;

const columns: TableColumn<BandProposal>[] = [
  {
    id: 'sensor',
    name: 'Sensor',
    selector: (row) => row.sensor_order,
    sortable: true,
    cell: (row) => (
      <span {...ROW_CLICK} {...repeatedTestId('dm-transfer-row', row.id)}>
        {row.sensor_order}
        {row.name ? (
          <span {...ROW_CLICK} className="lageplan-muted">
            {' '}
            · {row.name}
          </span>
        ) : null}
      </span>
    ),
  },
  {
    id: 'status',
    name: 'Band',
    selector: (row) => STATUSES.indexOf(row.status),
    sortable: true,
    cell: (row) => (
      <span {...ROW_CLICK} className={`dm-transfer-status dm-transfer-status--${row.status}`}>
        {STATUS_LABELS[row.status]}
      </span>
    ),
  },
  {
    id: 'length',
    name: 'Length',
    selector: (row) => row.length ?? -1,
    sortable: true,
    right: true,
    format: (row) => (row.length !== null ? `${Math.round(row.length * 100)} %` : '–'),
  },
  {
    id: 'had-end',
    name: 'Had an end',
    selector: (row) => Number(row.had_end),
    sortable: true,
    format: (row) => (row.had_end ? 'yes' : '–'),
  },
];

/** The part of the plan (image pixels) to show for a measure point: its band, else its point. */
const focusArea = (row: BandProposal, line: BandLine | null, size: PlanSize) => {
  const ends: Fraction[] = line ? [line.start, line.end] : row.point ? [row.point] : [];
  if (!ends.length) {
    return null;
  }
  const xs = ends.map(([fx]) => fx * size.width);
  const ys = ends.map(([, fy]) => fy * size.height);
  // A short band or a lone point: still some of the plan around it.
  const least = 0.06 * Math.max(size.width, size.height);
  const w = Math.max(Math.max(...xs) - Math.min(...xs), least);
  const h = Math.max(Math.max(...ys) - Math.min(...ys), least);
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
};

const selectionLabel = (selection: Selection, rows: Map<number, BandProposal>) => {
  if (!selection) {
    return 'Nothing selected';
  }
  if ('line' in selection) {
    return 'Loose piece (not stored)';
  }
  const row = rows.get(selection.sensor);
  if (!row) {
    return 'Nothing selected';
  }
  return `Sensor ${row.sensor_order}${row.name ? ` · ${row.name}` : ''} - ${STATUS_LABELS[row.status]}`;
};

type EditorProps = {
  src: string;
  size: PlanSize;
  proposals: BandProposal[];
  /** The proposals as edited (editedRows). */
  rows: BandProposal[];
  editor: BandEditor;
  /** Edits allowed (permission, and the plan's frame known). */
  editable: boolean;
};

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

const DmTransferEditor = ({ src, size, proposals, rows, editor, editable }: EditorProps) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const view = usePlanViewBox(svgRef, size.width, size.height);
  const [selection, setSelection] = useState<Selection>(null);
  const [mode, setMode] = useState<CanvasMode>('select');
  const [draft, setDraft] = useState<Fraction | null>(null);
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const pointOf = useMemo(() => pointLookup(proposals), [proposals]);
  const rowsById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const { selectedKey, remove, discard } = useEditActions(editor, proposals, selection, setSelection);
  const selectedSensor = selection && 'sensor' in selection ? selection.sensor : null;
  const lines = editor.edit.lines;
  const selectedLine = lines.find((line) => line.key === selectedKey) ?? null;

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

  const picks: CanvasPicks = {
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
    onHighlight: setHighlighted,
  };

  const onRowClicked = (row: BandProposal) => {
    setSelection({ sensor: row.id });
    done();
    const area = focusArea(row, lineOf(editor.edit, row.id), size);
    if (area) {
      view.zoomTo(area);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      done();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && editable) {
      event.preventDefault();
      remove();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && editable) {
      event.preventDefault();
      editor.undo();
    }
  };

  const looseCount = lines.filter((line) => line.sensor === null).length;
  const conditionalRowStyles = useMemo(
    () => [
      {
        when: (row: BandProposal) => row.id === selectedSensor,
        style: { backgroundColor: 'var(--progeo-track-soft)' },
      },
    ],
    [selectedSensor],
  );

  return (
    // Focusable for its keys (Escape, Delete, Ctrl + Z) - a click on the plan focuses it.
    <div className="dm-transfer-editor" tabIndex={0} onKeyDown={onKeyDown} data-testid="dm-transfer-editor">
      <div className="dm-transfer-toolbar">
        <PillButton
          label="Split"
          icon={<Scissors />}
          variant="ghost"
          active={mode === 'split'}
          onClick={() => toggleMode('split')}
          disabled={!editable}
          title="Split a band in two"
          testId="dm-transfer-split"
        />
        <PillButton
          label="Join"
          icon={<Link45deg />}
          variant="ghost"
          active={mode === 'join'}
          onClick={() => toggleMode('join')}
          disabled={!editable || (!selectedLine && selectedSensor === null)}
          title="Join the selected band with another band or a loose piece"
          testId="dm-transfer-join"
        />
        <PillButton
          label="Draw band"
          icon={<Pencil />}
          variant="ghost"
          active={mode === 'draw'}
          onClick={() => toggleMode('draw')}
          disabled={!editable || selectedSensor === null}
          title="Draw the band of the selected measure point (in place of its band)"
          testId="dm-transfer-draw"
        />
        <PillButton
          label="Remove"
          icon={<Trash />}
          variant="ghost"
          onClick={remove}
          disabled={!editable || !selectedKey}
          title="Remove the selected band or piece (Delete)"
          testId="dm-transfer-remove"
        />
        <PillButton
          label="Undo"
          icon={<Arrow90degLeft />}
          variant="ghost"
          onClick={editor.undo}
          disabled={!editable || !editor.canUndo}
          title="Undo the last edit (Ctrl + Z)"
          testId="dm-transfer-undo"
        />
        <PillButton
          label="Discard edits"
          variant="ghost"
          onClick={discard}
          disabled={!editable || !editor.edit.edited.length}
          title="Back to the detected bands"
          testId="dm-transfer-discard"
        />
        <span className="dm-transfer-selection lageplan-muted" data-testid="dm-transfer-selection">
          {selectionLabel(selection, rowsById)}
          {looseCount > 0 ? ` · ${looseCount} loose piece(s), not stored` : ''}
        </span>
      </div>
      <div className="lageplan-muted dm-transfer-hint" data-testid="dm-transfer-hint">
        {mode === 'draw' && draft ? "Click the band's other end." : MODE_HINTS[mode]}
      </div>
      <DmTransferCanvas
        src={src}
        size={size}
        view={view}
        svgRef={svgRef}
        rows={rowsById}
        lines={lines}
        selectedKey={selectedKey}
        selectedSensor={selectedSensor}
        highlighted={highlighted}
        mode={mode}
        draft={draft}
        editable={editable}
        picks={picks}
      />
      <div onMouseLeave={() => setHighlighted(null)}>
        <SearchableDataTable
          columns={columns}
          data={rows}
          hideSearch
          keyField="id"
          dense
          highlightOnHover
          pointerOnHover
          pagination={rows.length > ROWS_PER_PAGE}
          paginationPerPage={ROWS_PER_PAGE}
          defaultSortFieldId="sensor"
          onRowMouseEnter={(row) => setHighlighted(row.id)}
          onRowClicked={onRowClicked}
          conditionalRowStyles={conditionalRowStyles}
        />
      </div>
    </div>
  );
};

export default DmTransferEditor;
