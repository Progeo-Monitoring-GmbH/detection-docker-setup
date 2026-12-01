import { useCallback, useEffect, useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';
import { mergeTestState, type TestState } from './testMeasurements';

/** How often the list is fetched while the card is open. */
export const POLL_MS = 5000;

/**
 * The test measurements of a device, polled every POLL_MS (after the first
 * full fetch only the newer rows), and what can be done with them: request
 * one, emulate one (superusers) and clear the listed ones.
 */
const useTestMeasurements = (locationId: number, deviceId: number) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [state, setState] = useState<TestState | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [emulating, setEmulating] = useState(false);
  // Only report a failing poll once, not every POLL_MS.
  const pollFailed = useRef(false);
  // Newest measurement timestamp already merged into the table. After the
  // first full fetch every poll asks only for rows newer than this.
  const knownSince = useRef<string | null>(null);

  const load = useCallback(() => {
    const since = knownSince.current
      ? `&know_since=${encodeURIComponent(knownSince.current)}`
      : '';
    void axiosConfig.perform_get(
      auth,
      `/v1/device/provision/test-measurements/?location=${locationId}&device=${deviceId}${since}`,
      (response) => {
        pollFailed.current = false;
        const data = (response?.data || null) as TestState | null;
        if (!data) {
          return;
        }
        const newest = data.measurements?.[0];
        setState((current) => mergeTestState(current, data));
        if (newest?.time) {
          knownSince.current = newest.time;
        }
      },
      (error) => {
        if (!pollFailed.current) {
          showRequestError(
            enqueueSnackbar,
            'Could not load the test measurements',
            error,
          );
        }
        pollFailed.current = true;
      },
    );
  }, [auth, enqueueSnackbar, locationId, deviceId]);

  useEffect(() => {
    knownSince.current = null;
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const requestMeasurement = () => {
    setRequesting(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/device/provision/request-measurement/',
      { location: locationId, device: deviceId },
      (response) => {
        const data = response?.data || {};
        setState((current) =>
          current
            ? {
                ...current,
                pending_commands:
                  data.pending_commands ?? current.pending_commands,
              }
            : current,
        );
        setRequesting(false);
        showSuccessBar(enqueueSnackbar, 'Measurement requested.');
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          'Could not request a measurement',
          error,
        );
        setRequesting(false);
      },
    );
  };

  const emulateMeasurement = (mux: number) => {
    setEmulating(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/device/provision/emulate-measurement/',
      { location: locationId, device: deviceId, mux },
      () => {
        setEmulating(false);
        showSuccessBar(enqueueSnackbar, `Measurement of MUX-${mux} emulated.`);
        load();
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          'Could not emulate a measurement',
          error,
        );
        setEmulating(false);
      },
    );
  };

  /** Deletes the listed measurements; `onDone` once they are gone. */
  const clearMeasurements = (onDone: () => void) => {
    setClearing(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/device/provision/test-measurements/clear/',
      {
        location: locationId,
        device: deviceId,
        ids: (state?.measurements ?? []).map((row) => row.id),
      },
      (response) => {
        setClearing(false);
        onDone();
        showSuccessBar(
          enqueueSnackbar,
          `${response?.data?.deleted ?? 0} test measurement(s) deleted.`,
        );
        // Forget the cursor too - the next fetch is a full (empty) list.
        knownSince.current = null;
        setState((current) =>
          current ? { ...current, measurements: [] } : current,
        );
        load();
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          'Could not delete the test measurements',
          error,
        );
        setClearing(false);
      },
    );
  };

  return { state, requesting, emulating, clearing, requestMeasurement, emulateMeasurement, clearMeasurements };
};

export default useTestMeasurements;
