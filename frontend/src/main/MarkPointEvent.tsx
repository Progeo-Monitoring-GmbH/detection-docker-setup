/**
 * Staff on the Analyse page: the moment picked on the frame slider as a
 * manual measure event - a modal like the rating prompt after a login
 * (RatePromptModal): the device, the moment, the span around it and the
 * selected sensors; "Create" only creates it (a toast links to it), "Create
 * and rate" opens its rating right in the modal (RatePromptRating).
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Button, Modal, Spinner } from 'react-bootstrap';
import { Bullseye } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import PillSelect from '../components/ui/kit/PillSelect';
import { errorReason, showErrorBar } from '../components/ui/Snackbar.jsx';
import { formatDate } from './dateFormat';
import { useMarkedEventToast } from './MarkMeasureEventButton';
import {
  DEFAULT_POINT_SPAN_HOURS,
  MANUAL_EVENT_URL,
  MANUAL_MAX_SENSORS,
  manualEventBody,
  manualRegionProblem,
  measureEventLink,
  POINT_SPAN_HOURS,
  pointRange,
  type MeasureEventRow,
} from './staff/measureEvents';
import './MarkMeasureEventButton.css';
import './staff/RatePromptModal.css';

const RatePromptRating = lazy(() => import('./staff/RatePromptRating'));

type Stage = 'ask' | 'rate' | 'done';

type MarkPointEventProps = {
  projectId: number;
  deviceId: number;
  deviceName?: string | null;
  /** The frame slider's moment (epoch ms). */
  time: number;
  /** The selected pairs (0-based) of the shown device - numbered by the server as at the start. */
  pairIndices: number[];
  /** Today's sensor number of each pair (its plan point) - null: none known. */
  sensorNumbers: (number | null)[];
};

/** The device, the moment, the span around it and the sensors - the span to pick. */
const AskFacts = ({
  deviceName,
  time,
  hours,
  onHoursChange,
  labels,
  problem,
}: {
  deviceName?: string | null;
  time: number;
  hours: number;
  onHoursChange: (hours: number) => void;
  labels: string[];
  problem: string | null;
}) => {
  const { t } = useTranslation();
  const range = pointRange(time, hours);
  return (
    <>
      <p>{t('me_point_text')}</p>
      <dl className="mark-event-facts" data-testid="analyse-point-event-facts">
        {deviceName && (
          <div>
            <dt>{t('me_col_device')}</dt>
            <dd>
              <b>{deviceName}</b>
            </dd>
          </div>
        )}
        <div>
          <dt>{t('me_point_time')}</dt>
          <dd>
            <b data-testid="analyse-point-event-time">{formatDate(time)}</b>
          </dd>
        </div>
        <div>
          <dt>{t('me_point_span')}</dt>
          <dd>
            <PillSelect
              testId="analyse-point-event-span"
              options={POINT_SPAN_HOURS.map((value) => ({
                value: String(value),
                label: t('me_point_span_option', { count: value }),
              }))}
              value={String(hours)}
              onChange={(value) => onHoursChange(Number(value))}
            />{' '}
            <span data-testid="analyse-point-event-range">
              <b>{formatDate(range.from)}</b> – <b>{formatDate(range.to)}</b>
            </span>
          </dd>
        </div>
        <div>
          <dt>{t('me_col_sensors')}</dt>
          <dd>
            <b>{labels.length ? labels.join(', ') : '–'}</b>
          </dd>
        </div>
        <div className="mark-event-note">{t('me_mark_numbers_hint')}</div>
        {problem && (
          <div className="mark-event-problem" data-testid="analyse-point-event-problem">
            {t(problem, { max: MANUAL_MAX_SENSORS })}
            {problem === 'me_mark_no_sensors' && ` ${t('me_point_select_sensors')}`}
          </div>
        )}
      </dl>
    </>
  );
};

/** The new event's rating - its keys (digits, Enter, N) work at once. */
const RateBody = ({ id, onDone, onLeave }: { id: number; onDone: () => void; onLeave: () => void }) => {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.focus();
  }, [id]);
  return (
    <div ref={body} tabIndex={-1} className="me-keys-scope me-prompt-body" data-testid="analyse-point-event-rating">
      <Suspense fallback={<Spinner size="sm" />}>
        {/* "Next event" (key N) has no other event to go on to: it leaves the rating. */}
        <RatePromptRating id={id} onDone={onDone} onSkip={onLeave} />
      </Suspense>
    </div>
  );
};

/** Creating the event: POST manual/ - then the toast or the rating. */
const useCreatePointEvent = (
  { projectId, deviceId, pairIndices }: Pick<MarkPointEventProps, 'projectId' | 'deviceId' | 'pairIndices'>,
  onCreated: (id: number, rate: boolean) => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [saving, setSaving] = useState<'create' | 'rate' | null>(null);
  const create = (range: ReturnType<typeof pointRange>, rate: boolean) => {
    setSaving(rate ? 'rate' : 'create');
    axiosConfig.perform_post(
      auth,
      MANUAL_EVENT_URL,
      manualEventBody(projectId, deviceId, range, { pair_indices: pairIndices }),
      (response: { data: MeasureEventRow }) => {
        setSaving(null);
        onCreated(response.data.id, rate);
      },
      (error: unknown) => {
        setSaving(null);
        showErrorBar(enqueueSnackbar, t('me_mark_failed', { reason: errorReason(error) }));
      },
    );
  };
  return { saving, create };
};

const MarkPointEvent = (props: MarkPointEventProps) => {
  const { projectId, deviceName, time, pairIndices, sensorNumbers } = props;
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useMarkedEventToast();
  const [stage, setStage] = useState<Stage | null>(null);
  const [hours, setHours] = useState<number>(DEFAULT_POINT_SPAN_HOURS);
  const [eventId, setEventId] = useState<number | null>(null);
  const close = () => setStage(null);
  const { saving, create } = useCreatePointEvent(props, (id, rate) => {
    setEventId(id);
    if (rate) {
      setStage('rate');
    } else {
      close();
      toast(id, projectId);
    }
  });

  const range = pointRange(time, hours);
  const problem = manualRegionProblem(range, pairIndices.length);
  const labels = pairIndices.map((pair, index) =>
    sensorNumbers[index] != null ? String(sensorNumbers[index]) : t('me_mark_input', { input: pair + 1 }),
  );
  const rating = stage === 'rate';
  // Leaving the rating before it is done: the event stays - the toast links to it.
  const leaveRating = () => {
    close();
    if (eventId != null) {
      toast(eventId, projectId);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline-primary"
        className="d-inline-flex align-items-center gap-1 py-0"
        onClick={() => setStage('ask')}
        title={t('me_point_button_title')}
        data-testid="analyse-point-event"
      >
        <Bullseye size={12} />
        {t('me_point_button')}
      </Button>
      {stage !== null && (
        <Modal
          show
          onHide={rating ? leaveRating : close}
          className="mark-point-modal"
          dialogClassName={`me-prompt-modal${rating ? ' me-prompt-modal--rating' : ''}`}
          // While rating Escape belongs to the rating, and a click beside the
          // modal must not drop a half-done rating.
          keyboard={!rating}
          backdrop={rating ? 'static' : true}
          data-testid="analyse-point-event-modal"
        >
          <Modal.Header closeButton>
            <Modal.Title>{rating ? t('me_point_rating_title') : t('me_point_title')}</Modal.Title>
          </Modal.Header>
          {stage === 'ask' && (
            <>
              <Modal.Body data-testid="analyse-point-event-ask">
                <AskFacts
                  deviceName={deviceName}
                  time={time}
                  hours={hours}
                  onHoursChange={setHours}
                  labels={labels}
                  problem={problem}
                />
              </Modal.Body>
              <Modal.Footer>
                <Button variant="outline-secondary" onClick={close} data-testid="analyse-point-event-cancel">
                  {t('me_cancel')}
                </Button>
                <Button
                  variant="outline-primary"
                  onClick={() => create(range, false)}
                  disabled={problem !== null || saving !== null}
                  data-testid="analyse-point-event-create"
                >
                  {saving === 'create' && <Spinner size="sm" className="me-1" />}
                  {t('me_point_create')}
                </Button>
                <Button
                  variant="primary"
                  onClick={() => create(range, true)}
                  disabled={problem !== null || saving !== null}
                  data-testid="analyse-point-event-create-rate"
                >
                  {saving === 'rate' && <Spinner size="sm" className="me-1" />}
                  {t('me_point_create_rate')}
                </Button>
              </Modal.Footer>
            </>
          )}
          {rating && eventId != null && (
            <>
              <Modal.Body>
                <RateBody id={eventId} onDone={() => setStage('done')} onLeave={leaveRating} />
              </Modal.Body>
              <Modal.Footer>
                <Button variant="outline-secondary" onClick={leaveRating} data-testid="analyse-point-event-later">
                  {t('me_point_rate_later')}
                </Button>
              </Modal.Footer>
            </>
          )}
          {stage === 'done' && eventId != null && (
            <>
              <Modal.Body data-testid="analyse-point-event-done">{t('me_point_done')}</Modal.Body>
              <Modal.Footer>
                <Button
                  variant="outline-secondary"
                  onClick={() => {
                    close();
                    navigate(measureEventLink(eventId, projectId));
                  }}
                  data-testid="analyse-point-event-open"
                >
                  {t('me_point_open')}
                </Button>
                <Button variant="primary" onClick={close} data-testid="analyse-point-event-close">
                  {t('me_prompt_close')}
                </Button>
              </Modal.Footer>
            </>
          )}
        </Modal>
      )}
    </>
  );
};

export default MarkPointEvent;
