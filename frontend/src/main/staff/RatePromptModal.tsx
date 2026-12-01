/**
 * After a staff login: asks to rate a few rule "leak" events for the training of the
 * leak model (docs/measure_events_nn.md) - "Rate now" loads the rating of
 * /staff/measure-events/ into the modal, one event after the other; "Later" closes
 * it. Mounted once in App; renders nothing until a login of a staff member marked
 * the prompt (ratePrompt.ts) and the server has events for them - at most once a
 * day per user (in this browser).
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Button, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { useConsent } from '../../components/privacy/ConsentProvider';
import { useLatestRef } from '../../components/ui/useLatestRef';
import type { MeasureEventRow } from './measureEvents';
import {
  PROMPT_COUNT,
  PROMPT_URL,
  markPrompted,
  promptedToday,
  takeRatePrompt,
  type PromptAnswer,
} from './ratePrompt';
import './RatePromptModal.css';

const RatePromptRating = lazy(() => import('./RatePromptRating'));

type Stage = 'ask' | 'rate' | 'done';

export const RatePromptModal = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [events, setEvents] = useState<MeasureEventRow[]>([]);
  const [stage, setStage] = useState<Stage | null>(null);
  const [position, setPosition] = useState(0);
  const [rated, setRated] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const latestAuth = useLatestRef(auth);
  const { consent } = useConsent();
  // A staff login, once the cookie choice is made (the app is locked until then).
  const staff = Boolean(auth.token) && auth.canViewAsUser && consent !== null;
  const userId = (auth.user as { user_id?: number } | null)?.user_id ?? null;

  useEffect(() => {
    // Only a staff member's login asks - the mark is taken once - and at most once a day.
    if (!staff || !takeRatePrompt() || promptedToday(userId)) {
      return;
    }
    void axiosConfig.perform_get(
      latestAuth.current,
      `${PROMPT_URL}?count=${PROMPT_COUNT}`,
      (response: { data?: PromptAnswer }) => {
        const found = response?.data?.events ?? [];
        if (found.length) {
          // Shown: not again today (a login without events does not count).
          markPrompted(userId);
          setEvents(found);
          setPosition(0);
          setRated(0);
          setStage('ask');
        }
      },
      // Quiet: no prompt this time.
      () => undefined,
    );
  }, [staff, userId, latestAuth]);

  // The keys of the rating (digits, Enter, N) work right away: focus inside the scope.
  useEffect(() => {
    if (stage === 'rate') {
      body.current?.focus();
    }
  }, [stage, position]);

  const close = () => setStage(null);
  const advance = (ratedThis: boolean) => {
    const count = rated + (ratedThis ? 1 : 0);
    setRated(count);
    if (position + 1 < events.length) {
      setPosition(position + 1);
    } else {
      setStage('done');
    }
  };
  const stop = () => (rated ? setStage('done') : close());

  if (stage === null) {
    return null;
  }
  const rating = stage === 'rate';
  return (
    <Modal
      show
      onHide={rating ? stop : close}
      dialogClassName={`me-prompt-modal${rating ? ' me-prompt-modal--rating' : ''}`}
      // While rating Escape belongs to the rating (it releases a class row), and a
      // click beside the modal must not drop a half-done rating.
      keyboard={!rating}
      backdrop={rating ? 'static' : true}
      data-testid="me-prompt"
    >
      <Modal.Header closeButton>
        <Modal.Title>
          {rating
            ? t('me_prompt_progress', {
                position: position + 1,
                count: events.length,
              })
            : t('me_prompt_title')}
        </Modal.Title>
      </Modal.Header>
      {stage === 'ask' && (
        <>
          <Modal.Body data-testid="me-prompt-ask">
            <p>
              {t('me_prompt_text_before')}{' '}
              <b>{t('me_prompt_count', { count: events.length })}</b>{' '}
              {t('me_prompt_text_after')}
            </p>
            <ul className="me-prompt-guide">
              <li>
                <b>{t('me_level_definite')}</b> –{' '}
                {t('me_prompt_guide_definite')}
              </li>
              <li>
                <b>{t('me_level_excluded')}</b> –{' '}
                {t('me_prompt_guide_excluded')}
              </li>
              <li>
                <b>25–75 %</b> – {t('me_prompt_guide_between')}
              </li>
            </ul>
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="outline-secondary"
              onClick={close}
              data-testid="me-prompt-later"
            >
              {t('me_prompt_later')}
            </Button>
            <Button
              variant="primary"
              onClick={() => setStage('rate')}
              data-testid="me-prompt-start"
            >
              {t('me_prompt_start')}
            </Button>
          </Modal.Footer>
        </>
      )}
      {rating && (
        <>
          <Modal.Body>
            <div
              ref={body}
              tabIndex={-1}
              className="me-keys-scope me-prompt-body"
              data-testid="me-prompt-rating"
            >
              <Suspense fallback={<Spinner size="sm" />}>
                <RatePromptRating
                  id={events[position].id}
                  onDone={() => advance(true)}
                  onSkip={() => advance(false)}
                />
              </Suspense>
            </div>
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="outline-secondary"
              onClick={stop}
              data-testid="me-prompt-stop"
            >
              {t('me_prompt_stop')}
            </Button>
            <Button
              variant="outline-primary"
              onClick={() => advance(false)}
              data-testid="me-prompt-skip"
            >
              {t('me_prompt_skip')}
            </Button>
          </Modal.Footer>
        </>
      )}
      {stage === 'done' && (
        <>
          <Modal.Body data-testid="me-prompt-done">
            {t('me_prompt_thanks_before')}{' '}
            <b>{t('me_prompt_count', { count: rated })}</b>{' '}
            {t('me_prompt_thanks_after')}
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="outline-secondary"
              onClick={() => {
                close();
                navigate('/staff/measure-events/');
              }}
              data-testid="me-prompt-more"
            >
              {t('me_prompt_more')}
            </Button>
            <Button
              variant="primary"
              onClick={close}
              data-testid="me-prompt-close"
            >
              {t('me_prompt_close')}
            </Button>
          </Modal.Footer>
        </>
      )}
    </Modal>
  );
};
