import type { TFunction } from 'i18next';
import { useState } from 'react';
import { Button } from 'react-bootstrap';
import { Bullseye } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { errorReason, showErrorBar } from '../components/ui/Snackbar.jsx';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { formatDate } from './dateFormat';
import {
  MANUAL_EVENT_URL,
  MANUAL_MAX_SENSORS,
  manualEventBody,
  manualRegionProblem,
  measureEventLink,
  type MarkRange,
  type MeasureEventRow,
} from './staff/measureEvents';
import './MarkMeasureEventButton.css';

type MarkMeasureEventButtonProps = {
  projectId: number;
  deviceId: number;
  deviceName?: string | null;
  /** The span picked with S + drag on the measurements' time plots (epoch ms). */
  range: MarkRange | null;
  /**
   * The selected pairs (0-based) of the shown device - sent as such: the
   * server numbers them as at the span's start (sensor mapping), the plan's
   * numbers are today's.
   */
  pairIndices: number[];
  /** Today's sensor number of each pair (its plan point) - null: none known. */
  sensorNumbers: (number | null)[];
};

/** The selected sensors' names: today's sensor number, else "input <pair + 1>". */
export const markedSensorLabels = (pairIndices: number[], sensorNumbers: (number | null)[], t: TFunction) =>
  pairIndices.map((pair, index) =>
    sensorNumbers[index] != null ? String(sensorNumbers[index]) : t('me_mark_input', { input: pair + 1 }),
  );

/** The toast after a manual event was created - linking to it on the measure
 * events page (the toasts sit outside the router: the link navigates itself). */
export const useMarkedEventToast = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { enqueueSnackbar } = useSnackbar();
  return (id: number, projectId: number, message: string = t('me_mark_saved')) => {
    const link = measureEventLink(id, projectId);
    enqueueSnackbar(
      <span>
        {message}{' '}
        <a
          href={link}
          className="mark-event-link"
          data-testid="analyse-mark-event-link"
          onClick={(event) => {
            event.preventDefault();
            navigate(link);
          }}
        >
          {t('me_mark_open')}
        </a>
      </span>,
      { variant: 'success' },
    );
  };
};

/**
 * Staff on the Analyse page: the picked span and the selected sensors of
 * the shown device as a manual measure event ("Als Ereignis markieren") -
 * a dialog with from, to and the sensors, then POST manual/ with the pairs
 * (pair_indices: numbered by the server as at the start); the success
 * toast links to the event on the measure events page. Nothing without a
 * span or sensors.
 */
const MarkMeasureEventButton = ({
  projectId,
  deviceId,
  deviceName,
  range,
  pairIndices,
  sensorNumbers,
}: MarkMeasureEventButtonProps) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const toast = useMarkedEventToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  if (!range || !pairIndices.length) {
    return null;
  }
  const problem = manualRegionProblem(range, pairIndices.length);
  const labels = markedSensorLabels(pairIndices, sensorNumbers, t);

  const confirm = () => {
    setSaving(true);
    axiosConfig.perform_post(
      auth,
      MANUAL_EVENT_URL,
      manualEventBody(projectId, deviceId, range, {
        pair_indices: pairIndices,
      }),
      (response: { data: MeasureEventRow }) => {
        setSaving(false);
        setOpen(false);
        toast(response.data.id, projectId);
      },
      (error: unknown) => {
        setSaving(false);
        showErrorBar(
          enqueueSnackbar,
          t('me_mark_failed', { reason: errorReason(error) }),
        );
      },
    );
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline-primary"
        onClick={() => setOpen(true)}
        title={t('me_mark_analyse_title')}
        data-testid="analyse-mark-event"
      >
        <Bullseye className="me-1" />
        {t('me_mark_analyse')}
      </Button>
      <ConfirmDialog
        show={open}
        danger={false}
        title={t('me_mark_title')}
        message={
          <dl
            className="mark-event-facts"
            data-testid="analyse-mark-event-facts"
          >
            {deviceName && (
              <div>
                <dt>{t('me_col_device')}</dt>
                <dd>
                  <b>{deviceName}</b>
                </dd>
              </div>
            )}
            <div>
              <dt>{t('me_mark_from')}</dt>
              <dd>
                <b>{formatDate(range.from)}</b>
              </dd>
            </div>
            <div>
              <dt>{t('me_mark_to')}</dt>
              <dd>
                <b>{formatDate(range.to)}</b>
              </dd>
            </div>
            <div>
              <dt>{t('me_col_sensors')}</dt>
              <dd>
                <b>{labels.join(', ')}</b>
              </dd>
            </div>
            <div className="mark-event-note">{t('me_mark_numbers_hint')}</div>
            {problem && (
              <div
                className="mark-event-problem"
                data-testid="analyse-mark-event-problem"
              >
                {t(problem, { max: MANUAL_MAX_SENSORS })}
              </div>
            )}
          </dl>
        }
        confirmLabel={t('me_mark_confirm')}
        cancelLabel={t('me_cancel')}
        onConfirm={confirm}
        onCancel={() => setOpen(false)}
        confirming={saving}
        confirmDisabled={problem !== null}
        testId="analyse-mark-event-dialog"
      />
    </>
  );
};

export default MarkMeasureEventButton;
