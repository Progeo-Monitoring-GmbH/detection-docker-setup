import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { useLatestRef } from '../components/ui/useLatestRef';
import { QA_UPDATED_EVENT, type Scoreboard } from './qaScoreboardData';

// Minimized or not - this viewer's choice, kept in the browser (per device).
const COLLAPSED_KEY = 'progeo_qa_scoreboard_collapsed';

const readCollapsed = () => {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
};

/** The scoreboard's minimized state, remembered per browser. */
export const useScoreboardCollapsed = () => {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggleCollapsed = () =>
    setCollapsed((current) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, current ? '0' : '1');
      } catch {
        // No storage (private window): minimized for this visit only.
      }
      return !current;
    });
  return { collapsed, toggleCollapsed };
};

/** The scoreboard, loaded on demand and then following the points live. */
export const useScoreboard = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [board, setBoard] = useState<Scoreboard | null>(null);
  const [loading, setLoading] = useState(false);

  // `quiet`: a reload after a point change - the shown board stays until the new one is there.
  const load = (quiet = false) => {
    if (!quiet) {
      setLoading(true);
    }
    void axiosConfig.perform_get(
      auth,
      '/v1/qa/scoreboard/',
      (response) => {
        setBoard(response?.data as Scoreboard);
        setLoading(false);
      },
      (error) => {
        setLoading(false);
        if (!quiet) {
          showRequestError(enqueueSnackbar, t('qa_scoreboard_failed'), error);
        }
      },
    );
  };

  // Once loaded, it follows the points live (QaAwardToasts passes the
  // socket's changes on) - a burst of changes reloads it once.
  const loaded = board !== null;
  const loadRef = useLatestRef(load);
  useEffect(() => {
    if (!loaded) {
      return undefined;
    }
    let timer: number | undefined;
    const onUpdate = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => loadRef.current(true), 800);
    };
    window.addEventListener(QA_UPDATED_EVENT, onUpdate);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(QA_UPDATED_EVENT, onUpdate);
    };
  }, [loaded, loadRef]);

  return { board, loading, load };
};
