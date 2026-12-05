/** The review of the Auto-Repair's lines (LageplanAutoRepair): badges, the overview, the table and applying. */
import { createContext, useContext, useState } from 'react';
import { Form } from 'react-bootstrap';
import PillButton from '../components/ui/kit/PillButton';
import SearchableDataTable, { ROW_CLICK, type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../testIds';
import { type AutoOrderResult, mpleLabel, newBadges, type ReviewedCable } from './autoRepair';
import CableOverview from './AutoRepairCableOverview';
import { STATUS_LABELS, statusOf } from './autoRepairView';
import type { AutoRepairReview, useAutoRepairPoints } from './useAutoRepair';

/** The review's edits for the cells (the columns stay constant). */
const EditContext = createContext<AutoRepairReview['context']>({
  edit: () => undefined,
});

/** The MPLE number of a line (given with the badges, AutoRepairBadges). */
const NumberCell = ({ cable }: { cable: ReviewedCable }) => (
  <span
    className={cable.number == null ? 'auto-repair-number auto-repair-number--open' : 'auto-repair-number'}
    {...repeatedTestId('auto-repair-number', cable.index)}
    {...ROW_CLICK}
  >
    {cable.number == null ? 'no number' : mpleLabel(cable.number)}
  </span>
);

/** The line the next badge numbers - and its number to remove. */
const BadgesHead = ({ selected, onClear }: { selected: ReviewedCable | null; onClear: () => void }) => (
  <div className="auto-repair-badges-head">
    {selected ? (
      <span data-testid="auto-repair-selected">
        Line with <b>{selected.marks.length}</b> sensor(s)
        {selected.number != null ? (
          <>
            {' '}
            - now <b>{mpleLabel(selected.number)}</b>
          </>
        ) : (
          ' - no number yet'
        )}
        : click its number
      </span>
    ) : (
      <span className="auto-repair-muted">Click a line on the plan or in the table, then its number.</span>
    )}
    {selected?.number != null && (
      <PillButton variant="ghost" label="Remove number" onClick={onClear} testId="auto-repair-clear" />
    )}
  </div>
);

/** Numbers no line has, added as badges - one ("7") or a range ("50-56":
 * all seven) - or why they can't be. */
const NewBadge = ({
  free,
  cables,
  onCreate,
}: {
  free: number[];
  cables: ReviewedCable[];
  onCreate: (numbers: number[]) => void;
}) => {
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<number[]>([]);
  const create = () => {
    const added = newBadges(draft, cables, free);
    setProblem(added.problem);
    setSkipped(added.skipped);
    if (added.numbers.length) {
      onCreate(added.numbers);
      setDraft('');
    }
  };
  return (
    <>
      <span className="auto-repair-badge-new">
        <Form.Control
          size="sm"
          type="text"
          value={draft}
          placeholder="e.g. 7 or 50-56"
          aria-label="New MPLE number or range"
          onChange={(event) => {
            setDraft(event.target.value);
            setProblem(null);
            setSkipped([]);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              create();
            }
          }}
          data-testid="auto-repair-badge-input"
        />
        <PillButton variant="ghost" label="Add badge(s)" onClick={create} testId="auto-repair-badge-add" />
      </span>
      {problem && (
        <span className="auto-repair-problem" data-testid="auto-repair-badge-problem">
          {problem}
        </span>
      )}
      {skipped.length > 0 && (
        <span className="auto-repair-muted" data-testid="auto-repair-badge-skipped">
          Already a line's or a badge: {skipped.map(mpleLabel).join(', ')}
        </span>
      )}
    </>
  );
};

/**
 * The numbers to give: click a line in the table, then its badge - the next
 * line without a number is picked at once. A number no line has can be added
 * as a badge.
 */
const AutoRepairBadges = ({ review }: { review: AutoRepairReview }) => {
  const { free, selectedCable: selected } = review;
  return (
    <div className="auto-repair-badges" data-testid="auto-repair-badges">
      <BadgesHead selected={selected} onClear={review.clearNumber} />
      <div className="auto-repair-badge-row">
        {free.map((number) => (
          <button
            key={number}
            type="button"
            className="auto-repair-badge"
            onClick={() => review.assign(number)}
            disabled={!selected}
            title={selected ? `Give the selected line ${mpleLabel(number)}` : 'Select a line on the plan or in the table first'}
            {...repeatedTestId('auto-repair-badge', number)}
          >
            {mpleLabel(number)}
          </button>
        ))}
        {!free.length && <span className="auto-repair-muted">No free number - add one:</span>}
        <NewBadge free={free} cables={review.cables} onCreate={review.addBadges} />
      </div>
    </div>
  );
};

/** Where a line's numbering starts - turned on demand. */
const directionText = (cable: ReviewedCable) => {
  if (!cable.head_known) {
    return 'unknown';
  }
  return cable.reversed ? 'turned' : 'from the label';
};

const DirectionCell = ({ cable }: { cable: ReviewedCable }) => {
  const { edit } = useContext(EditContext);
  return (
    <span className="auto-repair-direction">
      <span className={cable.head_known && !cable.reversed ? '' : 'auto-repair-muted'}>{directionText(cable)}</span>
      {cable.marks.length > 1 && (
        <PillButton
          variant="ghost"
          label="Turn"
          title="Number this line from its other end"
          onClick={() => edit(cable.index, { reversed: !cable.reversed })}
          testId={`auto-repair-turn-${cable.index}`}
        />
      )}
    </span>
  );
};

/** A line's label state, with the recognition's confidence. */
const StatusCell = ({ cable }: { cable: ReviewedCable }) => {
  const status = statusOf(cable);
  return (
    <span className={`auto-repair-status auto-repair-status--${status}`} {...ROW_CLICK}>
      {STATUS_LABELS[status]}
      {status !== 'unreadable' && cable.confidence ? ` ${Math.round(cable.confidence * 100)} %` : ''}
    </span>
  );
};

const COLUMNS: SearchableColumn<ReviewedCable>[] = [
  {
    id: 'mple',
    name: 'MPLE',
    // The lines still without a number first - they are the ones to give one.
    selector: (row) => row.number ?? -1,
    sortable: true,
    searchText: (row) => (row.number != null ? mpleLabel(row.number) : 'no number'),
    cell: (row) => <NumberCell cable={row} />,
    width: '120px',
  },
  {
    id: 'status',
    name: 'Label',
    selector: (row) => ['unreadable', 'inferred', 'read'].indexOf(statusOf(row)),
    sortable: true,
    searchText: (row) => STATUS_LABELS[statusOf(row)],
    cell: (row) => <StatusCell cable={row} />,
  },
  {
    id: 'sensors',
    name: 'Sensors',
    selector: (row) => row.marks.length,
    sortable: true,
    right: true,
    cell: (row) => <b {...ROW_CLICK}>{row.marks.length}</b>,
  },
  {
    id: 'direction',
    name: 'Start',
    selector: (row) => Number(row.head_known),
    sortable: true,
    cell: (row) => <DirectionCell cable={row} />,
  },
];

/** What the analysis found: lines, labels, marks - and the location's points. */
const AutoRepairSummary = ({ shown, planPointCount }: { shown: AutoOrderResult; planPointCount: number }) => (
  <div className="auto-repair-summary" data-testid="auto-repair-summary">
    <span>
      <b>{shown.cables.length}</b> MPLE lines
    </span>
    <span>
      <b>{shown.labels}</b> labels read
    </span>
    {shown.inferred > 0 && (
      <span>
        <b>{shown.inferred}</b> inferred
      </span>
    )}
    {shown.unlabelled > 0 && (
      <span className="auto-repair-summary--warn">
        <b>{shown.unlabelled}</b> unreadable
      </span>
    )}
    <span>
      <b>{shown.marks}</b> sensor marks
    </span>
    <span>
      <b>{planPointCount}</b> measure points
    </span>
  </div>
);

type AutoRepairPoints = ReturnType<typeof useAutoRepairPoints>;

/** Applying the order (or discarding it) - and why it can't be applied yet. */
const ApplyBar = ({
  points,
  busy,
  canEdit,
  onApply,
  onDiscard,
}: {
  points: AutoRepairPoints;
  busy: 'reading' | 'storing' | null;
  canEdit: boolean;
  onApply: () => void;
  onDiscard: () => void;
}) => {
  const { places, created, problem } = points;
  return (
    <div className="auto-repair-actions">
      <PillButton
        variant="accent"
        label={
          busy === 'storing'
            ? 'Storing…'
            : `Apply order (${places.length + created.length} points${created.length ? `, ${created.length} new` : ''})`
        }
        onClick={onApply}
        disabled={busy !== null || problem !== null || !points.marks.length || !canEdit}
        testId="auto-repair-apply"
      />
      <PillButton variant="ghost" label="Discard" onClick={onDiscard} disabled={busy !== null} testId="auto-repair-discard" />
      <span className={problem ? 'auto-repair-problem' : 'auto-repair-muted'} data-testid="auto-repair-problem">
        {problem ?? 'The canvas shows the new order - the numbers stay, the points move onto the marks.'}
      </span>
    </div>
  );
};

/** The review of an analysis (`review.shown`): summary, badges, overview and table, warnings, applying. */
const AutoRepairReviewPanel = ({
  shown,
  review,
  points,
  planUrl,
  planPointCount,
  highlight,
  apply,
}: {
  shown: AutoOrderResult;
  review: AutoRepairReview;
  points: AutoRepairPoints;
  planUrl: string | null | undefined;
  planPointCount: number;
  /** The line hovered in the table - it stands out on the overview. */
  highlight: { value: number | null; set: (index: number | null) => void };
  apply: Omit<Parameters<typeof ApplyBar>[0], 'points'>;
}) => {
  const { cables } = review;
  return (
    <EditContext.Provider value={review.context}>
      <AutoRepairSummary shown={shown} planPointCount={planPointCount} />
      {!shown.ocr && (
        <div className="lageplan-notice lageplan-notice--warning" data-testid="auto-repair-no-ocr">
          Text recognition is not available on the server - give the lines their numbers with the badges
          (add a badge for each number).
        </div>
      )}
      <AutoRepairBadges review={review} />
      <div className="auto-repair-body">
        <CableOverview
          imageUrl={planUrl}
          cables={cables}
          highlighted={highlight.value}
          selected={review.selected}
          onSelect={review.setSelected}
          onHighlight={highlight.set}
        />
        <div className="auto-repair-table" onMouseLeave={() => highlight.set(null)}>
          <SearchableDataTable<ReviewedCable, number>
            columns={COLUMNS}
            data={cables}
            dense
            keyField="index"
            testId="auto-repair-table"
            defaultSortFieldId="mple"
            pointerOnHover
            onRowClicked={(row) => review.setSelected(row.index)}
            conditionalRowStyles={review.rowStyles}
            onRowMouseEnter={(row) => highlight.set(row.index)}
            pagination={cables.length > 20}
            paginationPerPage={20}
            mobileColumns={['mple', 'sensors']}
          />
        </div>
      </div>
      {points.warnings.length > 0 && (
        <ul className="auto-repair-warnings" data-testid="auto-repair-warnings">
          {points.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <ApplyBar points={points} {...apply} />
    </EditContext.Provider>
  );
};

export default AutoRepairReviewPanel;
