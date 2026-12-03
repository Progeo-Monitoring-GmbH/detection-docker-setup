import { useRef, useState, type ReactNode } from 'react';
import { Offcanvas, Spinner } from 'react-bootstrap';
import { ClockHistory, InfoCircle } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import BoldTrans from '../components/ui/kit/BoldTrans';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PanelCard from '../components/ui/kit/PanelCard';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import useElementWidth from '../components/ui/useElementWidth';
import {
  pointLetter,
  type ComputedSuspicionPoint,
  type SuspicionMode,
} from './computedSuspicion';
import { formatDate } from './dateFormat';
import { repeatedTestId } from '../testIds';
import './VerdachtsstellenPanel.css';
import './ComputedSuspicionPanel.css';
import { ComputedSuspicionItem } from './ComputedSuspicionPanelParts';
import ComputedSuspicionDetails from './ComputedSuspicionPanelDetails';

/** From this panel width (px) the points are tiles and their details a sheet
 * from below - the side column wrapped under the plan (a tablet held upright).
 * Narrower (the column beside the plan, phones): a list whose details replace it. */
const TILE_MIN_WIDTH = 560;

/** Below this panel width (px) the alarm history keeps date and value in the
 * row and folds the rest under it - four columns would scroll sideways. */
const COMPACT_TABLE_WIDTH = 460;

/** Staff: computed points or the per-sensor Verdachtsstellen - in the panel's header. */
export const SuspicionModeSwitch = ({
  mode,
  onChange,
}: {
  mode: SuspicionMode;
  onChange: (mode: SuspicionMode) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="computed-suspicion-mode">
      <SegmentedControl
        testId="suspicion-mode"
        options={[
          {
            value: 'computed',
            label: t('suspicion_mode_computed'),
            title: t('suspicion_mode_computed_hint'),
          },
          { value: 'sensors', label: t('suspicion_mode_sensors') },
        ]}
        value={mode}
        onChange={(value) => onChange(value as SuspicionMode)}
      />
    </div>
  );
};

type ComputedSuspicionPanelProps = {
  points: ComputedSuspicionPoint[];
  loading: boolean;
  /** No permission to see the location's alarms. */
  denied: boolean;
  sensorLabel: (sensorId: number) => string;
  acknowledging: Set<string>;
  onAcknowledge: (point: ComputedSuspicionPoint) => void;
  /** Demo view: no write actions. */
  readOnly: boolean;
  /** Right of the title (the staff's Berechnet / Je Sensor switch). */
  headerActions?: ReactNode;
  /** A member sensor hovered or tapped (null: none) - the plan points it out. */
  onSensorHover?: (sensorId: number | null) => void;
  /** Sets the plan's time slider to a moment (ISO-8601) - the detection
   * ("Jump to Event") - and the plan to the point's. */
  onShowMoment?: (at: string, plan?: number | null) => void;
  /** A point picked: the plan to its Lageplan (none for an unplaced sensor). */
  onPlanSelect?: (plan: number) => void;
  /** The point pointed out (its id - its lane on the slider or its marker
   * hovered) - a highlight border; hovering an entry reports its id. */
  highlightedId?: string | null;
  onPointHover?: (id: string | null) => void;
};

/** The selected point and the member sensor pinned in its details -
 * selecting a point shows its plan (onPlanSelect). */
const usePointSelection = (
  points: ComputedSuspicionPoint[],
  onSensorHover?: (sensorId: number | null) => void,
  onPlanSelect?: (plan: number) => void,
) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The sensor tapped in the details - it stays marked on the plan.
  const [pinnedSensor, setPinnedSensor] = useState<number | null>(null);

  const selectedIndex = points.findIndex((point) => point.id === selectedId);
  const selected = selectedIndex >= 0 ? points[selectedIndex] : null;

  const select = (id: string | null) => {
    if (pinnedSensor != null) {
      setPinnedSensor(null);
      onSensorHover?.(null);
    }
    setSelectedId(id);
    // Its ring is only on its own plan - show that one.
    const plan = points.find((point) => point.id === id)?.lageplan;
    if (plan != null) {
      onPlanSelect?.(plan);
    }
  };

  /** Tapping a member sensor pins it (again: unpins it). */
  const pinSensor =
    onSensorHover &&
    ((sensorId: number) => {
      const next = pinnedSensor === sensorId ? null : sensorId;
      setPinnedSensor(next);
      onSensorHover(next);
    });

  return {
    selectedId,
    selectedIndex,
    selected,
    select,
    pinnedSensor,
    pinSensor,
  };
};

/**
 * The computed suspicion points of the selected range (every product) -
 * the places a leak most likely is, aggregated from the sensors over their
 * threshold (computedSuspicion.ts). Each point is lettered like its ring on
 * the plan. Tapping one opens its details (sensors, alarm history, "Jump to
 * Event", acknowledgement): in a narrow panel they replace the list (with a
 * way back), in a wide one (TILE_MIN_WIDTH) the points are tiles and the
 * details a sheet from below, the plan staying in view above it.
 */
const ComputedSuspicionPanel = (props: ComputedSuspicionPanelProps) => {
  const { points, onAcknowledge, headerActions, onSensorHover, onPlanSelect } =
    props;
  const bodyRef = useRef<HTMLDivElement>(null);
  // 0 until measured (and in tests): the narrow list with the full table.
  const width = useElementWidth(bodyRef, 0);
  const wide = width >= TILE_MIN_WIDTH;
  const [hintOpen, setHintOpen] = useState(false);
  const selection = usePointSelection(points, onSensorHover, onPlanSelect);
  const { selected, selectedIndex, select } = selection;
  // The point whose pending alarms wait for the confirmation to be acknowledged.
  const [ackTarget, setAckTarget] = useState<AckTarget | null>(null);

  const details = selected && (
    <SelectedPointDetails
      {...props}
      point={selected}
      letter={pointLetter(selectedIndex)}
      wide={wide}
      compactTable={width > 0 && width < COMPACT_TABLE_WIDTH}
      selection={selection}
      onAskAcknowledge={setAckTarget}
    />
  );

  return (
    <PanelCard
      testId="computed-suspicion"
      title={
        <ComputedSuspicionTitle
          hintOpen={hintOpen}
          onToggleHint={() => setHintOpen((open) => !open)}
        />
      }
      actions={headerActions}
    >
      <div ref={bodyRef}>
        {hintOpen && <ComputedSuspicionHint />}
        <ComputedSuspicionBody
          {...props}
          wide={wide}
          selection={selection}
          details={details}
        />
      </div>
      {/* Tablets held upright: the details as a sheet below the plan. */}
      <DetailsSheet
        show={wide && selected !== null}
        onHide={() => select(null)}
      >
        {wide && details}
      </DetailsSheet>
      <AcknowledgePointDialog
        target={ackTarget}
        onAcknowledge={onAcknowledge}
        onClose={() => setAckTarget(null)}
      />
    </PanelCard>
  );
};

type AckTarget = { point: ComputedSuspicionPoint; letter: string };

/** The selected point's details, wired to the panel: back, pin, jump, acknowledge. */
const SelectedPointDetails = ({
  point,
  letter,
  wide,
  compactTable,
  selection: { select, pinnedSensor, pinSensor },
  onAskAcknowledge,
  acknowledging,
  readOnly,
  sensorLabel,
  onSensorHover,
  onShowMoment,
}: ComputedSuspicionPanelProps & {
  point: ComputedSuspicionPoint;
  letter: string;
  wide: boolean;
  compactTable: boolean;
  selection: ReturnType<typeof usePointSelection>;
  onAskAcknowledge: (target: AckTarget) => void;
}) => (
  <ComputedSuspicionDetails
    point={point}
    letter={letter}
    onBack={wide ? undefined : () => select(null)}
    compactTable={compactTable}
    onAcknowledge={() => onAskAcknowledge({ point, letter })}
    acknowledging={acknowledging.has(point.id)}
    readOnly={readOnly}
    sensorLabel={sensorLabel}
    pinnedSensor={pinnedSensor}
    onSensorHover={
      onSensorHover && ((sensorId) => onSensorHover(sensorId ?? pinnedSensor))
    }
    onSensorPin={pinSensor}
    onShowMoment={
      onShowMoment &&
      ((at, plan) => {
        onShowMoment(at, plan);
        // The sheet covers the plan - close it to show the moment there.
        if (wide) {
          select(null);
        }
      })
    }
  />
);

/** The details as a sheet from below (a wide panel). */
const DetailsSheet = ({
  show,
  onHide,
  children,
}: {
  show: boolean;
  onHide: () => void;
  children: ReactNode;
}) => {
  const { t } = useTranslation();
  return (
    <Offcanvas
      show={show}
      onHide={onHide}
      placement="bottom"
      className="computed-suspicion-sheet"
      data-testid="computed-suspicion-sheet"
    >
      <Offcanvas.Header
        closeButton
        closeLabel={t('suspicion_sheet_close')}
        className="computed-suspicion-sheet-head"
      />
      <Offcanvas.Body className="computed-suspicion-sheet-body">
        {children}
      </Offcanvas.Body>
    </Offcanvas>
  );
};

const ComputedSuspicionHint = () => {
  const { t } = useTranslation();
  return (
    <div
      className="computed-suspicion-hint"
      data-testid="computed-suspicion-hint"
    >
      {t('suspicion_computed_hint')}
    </div>
  );
};

/** The title with the toggle of its explanation. */
const ComputedSuspicionTitle = ({
  hintOpen,
  onToggleHint,
}: {
  hintOpen: boolean;
  onToggleHint: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <span className="computed-suspicion-title">
      {t('suspicion_computed_title')}
      <button
        type="button"
        className="computed-suspicion-hint-toggle"
        title={t('suspicion_computed_hint_toggle')}
        aria-label={t('suspicion_computed_hint_toggle')}
        aria-expanded={hintOpen}
        onClick={onToggleHint}
        data-testid="computed-suspicion-hint-toggle"
      >
        <InfoCircle size={15} />
      </button>
    </span>
  );
};

/** Denied, loading, empty, the details (narrow panel) or the points. */
const ComputedSuspicionBody = ({
  points,
  loading,
  denied,
  sensorLabel,
  highlightedId = null,
  onPointHover,
  wide,
  selection: { selectedId, selected, select },
  details,
}: ComputedSuspicionPanelProps & {
  wide: boolean;
  selection: ReturnType<typeof usePointSelection>;
  details: ReactNode;
}) => {
  const { t } = useTranslation();
  if (denied) {
    return (
      <div
        className="verdachtsstellen-denied"
        data-testid="computed-suspicion-denied"
      >
        {t('status_no_measurement_access')}
      </div>
    );
  }
  if (loading && points.length === 0) {
    return (
      <Spinner
        size="sm"
        animation="border"
        data-testid="computed-suspicion-loading"
      />
    );
  }
  if (points.length === 0) {
    return (
      <div
        className="verdachtsstellen-empty"
        data-testid="computed-suspicion-empty"
      >
        {t('suspicion_computed_empty')}
      </div>
    );
  }
  if (selected && !wide) {
    return details;
  }
  return (
    <PointList
      points={points}
      sensorLabel={sensorLabel}
      highlightedId={highlightedId}
      onPointHover={onPointHover}
      wide={wide}
      selectedId={selectedId}
      select={select}
    />
  );
};

/** The points: tiles (a wide panel) or a list - tapping one toggles its details. */
const PointList = ({
  points,
  sensorLabel,
  highlightedId,
  onPointHover,
  wide,
  selectedId,
  select,
}: Pick<
  ComputedSuspicionPanelProps,
  'points' | 'sensorLabel' | 'onPointHover'
> & {
  highlightedId: string | null;
  wide: boolean;
  selectedId: string | null;
  select: (id: string | null) => void;
}) => {
  return (
    <div
      className={wide ? 'computed-suspicion-tiles' : 'computed-suspicion-list'}
      data-testid="computed-suspicion-list"
    >
      {points.map((point, index) => (
        <ComputedSuspicionItem
          key={point.id}
          point={point}
          letter={pointLetter(index)}
          tile={wide}
          selected={point.id === selectedId}
          highlighted={point.id === highlightedId}
          onHover={onPointHover}
          sensorLabel={sensorLabel}
          onSelect={() => select(point.id === selectedId ? null : point.id)}
        />
      ))}
    </div>
  );
};

/** Acknowledge the pending alarms of a point - after this confirmation. */
const AcknowledgePointDialog = ({
  target,
  onAcknowledge,
  onClose,
}: {
  target: AckTarget | null;
  onAcknowledge: (point: ComputedSuspicionPoint) => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      testId="computed-suspicion-acknowledge-dialog"
      show={target !== null}
      title={t('acknowledge_alarms_title')}
      message={
        <BoldTrans
          i18nKey="acknowledge_alarms_point_message"
          values={{
            count: target?.point.pending_ack_alarm_ids.length ?? 0,
            letter: target?.letter ?? '',
            sensors: target?.point.sensor_ids.length ?? 0,
          }}
        />
      }
      confirmLabel={t('ui_quittieren')}
      cancelLabel={t('acknowledge_alarms_cancel')}
      danger={false}
      onCancel={onClose}
      onConfirm={() => {
        if (target) {
          onAcknowledge(target.point);
        }
        onClose();
      }}
    />
  );
};

/** "Erstes Auftreten anzeigen": the plan's time slider to the first detection
 * (also in VerdachtsstellenPanel). */
export const FirstDetectionButton = ({
  at,
  onShow,
  testId,
  testKey,
}: {
  at: string;
  onShow: (at: string) => void;
  testId: string;
  testKey: string;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="verdachtsstellen-jump"
      title={t('suspicion_show_first_seen_hint', { date: formatDate(at) })}
      onClick={() => onShow(at)}
      {...repeatedTestId(testId, testKey)}
    >
      <ClockHistory size={14} />
      <span>{t('suspicion_show_first_seen')}</span>
    </button>
  );
};

export default ComputedSuspicionPanel;
