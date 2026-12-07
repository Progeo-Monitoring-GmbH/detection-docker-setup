import React from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showErrorBar, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { useMutation } from '../hooks/useMutation';

export type SetupStep = 1 | 2 | 3;

type ChatApp = 'element_x' | 'fluffychat';

/** The user's account on our Matrix server (/v1/user/profile/ `matrix`, helper/matrix_accounts.account_info). */
export type MatrixAccount = {
  user_id: string;
  homeserver: string;
  /** Last login in a chat app (the portal handed MAS a token), ISO time. */
  connected_at?: string | null;
  /** Per app: the link behind its QR code and the code (PNG data URI). */
  apps: Record<ChatApp, { link: string; qr: string }>;
  /** Setup step 1: Element X (store, or the app with our server preset). */
  download?: { link: string; qr: string; stores: { ios?: string; android?: string } };
  /** Matrix is the user's messenger already. */
  primary?: boolean;
};

export type QrLogin = { link: string; qr: string; expires_at: string; valid_seconds: number };

const POLL_MS = 3000;

export type MatrixSetupOptions = {
  show: boolean;
  account: MatrixAccount;
  initialStep?: SetupStep;
  /** The app just signed in (ISO time of the login). */
  onConnected?: (connectedAt: string) => void;
  /** Matrix became the primary channel. */
  onPrimary?: () => void;
};

const secondsLeft = (expiresAt: string | undefined, now: number) =>
  expiresAt ? Math.max(0, Math.round((new Date(expiresAt).getTime() - now) / 1000)) : 0;

/** Polls /v1/user/matrix/ for an app login newer than `baseline`; returns the interval. */
const watchLogin = (
  auth: ReturnType<typeof useAuth>,
  baseline: React.MutableRefObject<string | null>,
  onLogin: (connectedAt: string) => void,
) =>
  window.setInterval(() => {
    void axiosConfig.perform_get(
      auth,
      '/v1/user/matrix/',
      (response) => {
        const latest = (response?.data?.connected_at as string | null) || null;
        if (latest && latest !== baseline.current) {
          baseline.current = latest;
          onLogin(latest);
        }
      },
      () => {},
    );
  }, POLL_MS);

/**
 * Step 2: a fresh one-time login code, its countdown, and polling for the
 * app login (a `connected_at` other than `baseline`).
 */
const useQrLogin = ({
  show,
  step,
  baseline,
  onLogin,
}: {
  show: boolean;
  step: SetupStep;
  baseline: React.MutableRefObject<string | null>;
  onLogin: (connectedAt: string) => void;
}) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [qr, setQr] = React.useState<QrLogin | null>(null);
  const [now, setNow] = React.useState(() => Date.now());

  React.useEffect(() => {
    if (show) {
      setQr(null);
    }
  }, [show]);

  const fetchQr = React.useCallback(() => {
    void axiosConfig.perform_post(
      auth,
      '/v1/user/matrix/qr/',
      {},
      (response) => {
        setQr(response.data as QrLogin);
        setNow(Date.now());
      },
      (error) => showErrorBar(enqueueSnackbar, `${t('matrix_setup_qr_error')}: ${error?.response?.data?.reason || ''}`),
    );
  }, [auth, enqueueSnackbar, t]);

  React.useEffect(() => {
    if (!show || step !== 2) {
      return undefined;
    }
    fetchQr();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const poll = watchLogin(auth, baseline, onLogin);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, [auth, baseline, fetchQr, onLogin, show, step]);

  const remaining = secondsLeft(qr?.expires_at, now);
  return { qr, fetchQr, remaining, expired: qr !== null && remaining === 0 };
};

/** Step 3: the test message and Matrix as the primary channel. */
const useMatrixActions = (account: MatrixAccount, onPrimary?: () => void) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [testSent, setTestSent] = React.useState(false);
  const [primary, setPrimary] = React.useState(Boolean(account.primary));
  // Marks the dialog busy until the answer arrives; the messages are the callbacks'.
  const { busy, run } = useMutation();

  const reset = () => {
    setTestSent(false);
    setPrimary(Boolean(account.primary));
  };

  const sendTest = () =>
    void run(
      '/v1/user/matrix/test/',
      {},
      {
        onSuccess: () => setTestSent(true),
        onError: (error) => {
          const code = (error?.response?.data as { code?: string } | undefined)?.code;
          showErrorBar(enqueueSnackbar, code ? t(`matrix_setup_error_${code}`) : t('matrix_setup_test_failed'));
        },
      },
    );

  const makePrimary = () =>
    void run<{ subscriptions?: number }>(
      '/v1/user/matrix/primary/',
      {},
      {
        onSuccess: (response) => {
          setPrimary(true);
          onPrimary?.();
          showSuccessBar(enqueueSnackbar, t('matrix_setup_primary_done', { count: response.data.subscriptions ?? 0 }));
        },
        onError: () => showErrorBar(enqueueSnackbar, t('matrix_setup_primary_failed')),
      },
    );

  return { testSent, primary, busy, sendTest, makePrimary, reset };
};

/** State and server calls of the "ProGeo Chat einrichten" dialog (MatrixSetupModal). */
export const useMatrixSetup = ({
  show,
  account,
  initialStep = 1,
  onConnected,
  onPrimary,
}: MatrixSetupOptions) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [step, setStep] = React.useState<SetupStep>(initialStep);
  const [connected, setConnected] = React.useState(false);
  const baseline = React.useRef<string | null>(account.connected_at || null);
  const { reset: resetActions, ...actions } = useMatrixActions(account, onPrimary);

  React.useEffect(() => {
    if (show) {
      setStep(initialStep);
      setConnected(false);
      resetActions();
      baseline.current = account.connected_at || null;
    }
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);

  const onLogin = React.useCallback(
    (connectedAt: string) => {
      setConnected(true);
      onConnected?.(connectedAt);
      showSuccessBar(enqueueSnackbar, t('matrix_setup_connected'));
      setStep(3);
    },
    [enqueueSnackbar, onConnected, t],
  );
  const login = useQrLogin({ show, step, baseline, onLogin });

  return { step, setStep, connected, ...actions, ...login };
};
