import { useCallback, useEffect, useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { errorReason, showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { useLatestRef } from '../components/ui/useLatestRef';

/** A row of GET /api/docker/status/. */
export type DockerContainer = {
  id: string;
  name: string;
  /** running, exited, paused, restarting, created, dead ... */
  status: string;
  image?: string | null;
  started_at?: string | null;
  /** healthy / unhealthy / starting; null without a healthcheck. */
  health?: string | null;
};

export type Action = 'start' | 'stop' | 'restart' | 'remove';
/** The actions that ask first. */
export type ConfirmedAction = 'stop' | 'restart' | 'remove';

export type ContainerLogs = { container: DockerContainer; text: string | null; tail: number };

const API = '/api/docker/';
/** The list refreshes itself this often (containers change on their own). */
const REFRESH_MS = 15_000;
export const LOG_TAILS = [200, 1000, 5000];

export const isRunning = (container: DockerContainer) => container.status === 'running';

/**
 * `run` for start / stop / restart / remove; `busy` maps a container id to
 * its running action. The list is reloaded after each action.
 */
const useContainerActions = (load: () => void) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const authRef = useLatestRef(auth);
  // Container id -> its running action (its buttons are disabled meanwhile).
  const [busy, setBusy] = useState<Record<string, Action>>({});

  const run = (container: DockerContainer, action: Action) => {
    setBusy((current) => ({ ...current, [container.id]: action }));
    const done = () =>
      setBusy((current) => {
        const { [container.id]: _done, ...rest } = current;
        return rest;
      });
    void axiosConfig.perform_post(
      authRef.current,
      `${API}${action}/`,
      { container_id: container.id },
      () => {
        showSuccessBar(enqueueSnackbar, t(`docker_${action}_done`, { name: container.name }));
        done();
        load();
      },
      (error) => {
        showRequestError(enqueueSnackbar, t(`docker_${action}_failed`, { name: container.name }), error);
        done();
        load();
      },
    );
  };

  return { busy, run };
};

/**
 * The host's containers (GET /api/docker/status/, refreshed every REFRESH_MS
 * and after each action) and `run` for start / stop / restart / remove.
 */
export const useDockerContainers = () => {
  const auth = useAuth();
  const authRef = useLatestRef(auth);
  const [containers, setContainers] = useState<DockerContainer[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(() => {
    setRefreshing(true);
    void axiosConfig.perform_get(
      authRef.current,
      `${API}status/`,
      (response) => {
        setContainers(Array.isArray(response?.data?.container) ? response.data.container : []);
        setLoadError(null);
        setRefreshing(false);
      },
      (error) => {
        setLoadError(errorReason(error) || 'Unknown error');
        setRefreshing(false);
      },
    );
  }, [authRef]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const { busy, run } = useContainerActions(load);
  return { containers, loadError, refreshing, busy, load, run };
};

/** The logs dialog's state: the last `tail` lines of one container (with timestamps). */
export const useDockerLogs = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const authRef = useLatestRef(auth);
  const [logs, setLogs] = useState<ContainerLogs | null>(null);
  const logRef = useRef<HTMLPreElement | null>(null);

  const loadLogs = (container: DockerContainer, tail: number) => {
    setLogs({ container, text: null, tail });
    void axiosConfig.perform_post(
      authRef.current,
      `${API}logs/`,
      { container_id: container.id, tail },
      (response) => {
        setLogs((current) =>
          current && current.container.id === container.id && current.tail === tail
            ? { ...current, text: String(response?.data?.logs ?? '') }
            : current,
        );
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('docker_logs_failed', { name: container.name }), error);
        setLogs(null);
      },
    );
  };

  // The newest lines are at the end - start there.
  useEffect(() => {
    if (logs?.text != null && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logs?.text]);

  const copyLogs = () => {
    if (logs?.text == null) {
      return;
    }
    navigator.clipboard
      .writeText(logs.text)
      .then(() => showSuccessBar(enqueueSnackbar, t('docker_logs_copied')))
      .catch((error) => showRequestError(enqueueSnackbar, t('docker_logs_copy_failed'), error));
  };

  const closeLogs = () => setLogs(null);

  return { logs, logRef, loadLogs, copyLogs, closeLogs };
};
