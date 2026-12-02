import {
  ACTION_COLORS,
  NOTE_ACTIONS,
  isArea,
  isArrow,
  type DraftShape,
  type NoteAction,
  type ScreenNote,
} from './screenReview';

/** The colour of the shape being drawn. */
const DRAFT_COLOR = '#094b81';

/** A note or the draft as drawn over the parts, numbered in list order. */
type ShownShape = {
  key: string;
  number: number;
  note: Pick<ScreenNote, 'id' | 'action' | 'geometry' | 'done'>;
  draft: boolean;
};

/** The saved notes, then the draft (not a general note) numbered after them. */
export const shapesOf = (
  notes: ScreenNote[],
  draft: DraftShape | null,
): ShownShape[] => [
  ...notes.map((note, index) => ({
    key: `note-${note.id}`,
    number: index + 1,
    note,
    draft: false,
  })),
  ...(draft && draft.kind !== 'note'
    ? [
        {
          key: 'draft',
          number: notes.length + 1,
          note: { ...draft, action: 'select' as NoteAction, id: -1 },
          draft: true,
        },
      ]
    : []),
];

/** One arrow head per action colour (and the draft's), referenced as `${markerId}-<action>`. */
const ArrowMarkers = ({
  markerId,
  scale,
}: {
  markerId: string;
  scale: number;
}) => (
  <defs>
    {[...NOTE_ACTIONS, 'draft'].map((action) => (
      <marker
        key={action}
        id={`${markerId}-${action}`}
        viewBox="0 0 10 10"
        refX="8"
        refY="5"
        // In image pixels, ~14 px on screen whatever the zoom.
        markerUnits="userSpaceOnUse"
        markerWidth={14 / scale}
        markerHeight={14 / scale}
        orient="auto-start-reverse"
      >
        <path
          d="M0,0 L10,5 L0,10 z"
          fill={
            action === 'draft'
              ? DRAFT_COLOR
              : ACTION_COLORS[action as NoteAction]
          }
        />
      </marker>
    ))}
  </defs>
);

/** An area or arrow with its number badge (`badge`: radius in image pixels). */
const ShapeMark = ({
  shape: { number, note, draft: isDraft },
  badge,
  markerId,
  selected,
  onSelect,
}: {
  shape: ShownShape;
  badge: number;
  markerId: string;
  selected: boolean;
  onSelect?: () => void;
}) => {
  const color = isDraft ? DRAFT_COLOR : ACTION_COLORS[note.action];
  const isDone = !isDraft && 'done' in note && Boolean(note.done);
  const className = `stitched-shape${selected ? ' stitched-shape--selected' : ''}${isDraft ? ' stitched-shape--draft' : ''}${isDone ? ' stitched-shape--done' : ''}${onSelect ? ' stitched-shape--clickable' : ''}`;
  if (isArea(note.geometry)) {
    const { x, y, w, h } = note.geometry;
    return (
      <g className={className} onClick={onSelect}>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          fill={color}
          fillOpacity={0.12}
          stroke={color}
        />
        <circle cx={x} cy={y} r={badge} fill={color} />
        <text x={x} y={y} fontSize={badge * 1.2}>
          {number}
        </text>
      </g>
    );
  }
  if (isArrow(note.geometry)) {
    const { x1, y1, x2, y2 } = note.geometry;
    return (
      <g className={className} onClick={onSelect}>
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={color}
          markerEnd={`url(#${markerId}-${isDraft ? 'draft' : note.action})`}
        />
        <circle cx={x1} cy={y1} r={badge} fill={color} />
        <text x={x1} y={y1} fontSize={badge * 1.2}>
          {number}
        </text>
      </g>
    );
  }
  return null;
};

/** The arrow heads and all shapes over one part (the same on each part). */
export const PartShapes = ({
  shapes,
  markerId,
  scale,
  selectedNoteId,
  selectOf,
}: {
  shapes: ShownShape[];
  markerId: string;
  scale: number;
  selectedNoteId: number | null;
  /** The click handler of a shape - none: not selectable. */
  selectOf: (shape: ShownShape) => (() => void) | undefined;
}) => {
  // Screen sizes in image pixels (the overlay is in image pixels).
  const badge = 11 / scale;
  return (
    <>
      <ArrowMarkers markerId={markerId} scale={scale} />
      {shapes.map((shape) => (
        <ShapeMark
          key={shape.key}
          shape={shape}
          badge={badge}
          markerId={markerId}
          selected={!shape.draft && shape.note.id === selectedNoteId}
          onSelect={selectOf(shape)}
        />
      ))}
    </>
  );
};
