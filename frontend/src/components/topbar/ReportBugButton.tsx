import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Spinner } from 'react-bootstrap';
import { Bug } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import { routeRule, useAccess } from '../../main/access';
import { SCREEN_REVIEW_URL } from '../../main/screenReview';
import { showErrorBar, showRequestError } from '../ui/Snackbar.jsx';
import {
  SKIP_ATTRIBUTE,
  capturePage,
  reportForm,
  reportMeta,
  reviewLink,
} from './reportBug';
import './ReportBugButton.css';

/** Takes the screenshot, uploads it and opens it on the review page. */
const useReportBug = () => {
  const auth = useAuth();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { enqueueSnackbar } = useSnackbar();
  const [busy, setBusy] = useState(false);
  // Against a double click while the page renders (state lags a click).
  const runningRef = useRef(false);

  const report = async () => {
    if (runningRef.current) {
      return;
    }
    runningRef.current = true;
    setBusy(true);
    const done = () => {
      runningRef.current = false;
      setBusy(false);
    };
    const meta = reportMeta(i18n.language, Boolean(auth.viewAsUser));
    let image: Blob;
    try {
      image = await capturePage();
    } catch {
      done();
      showErrorBar(enqueueSnackbar, t('topbar_report_bug_capture_failed'));
      return;
    }
    void axiosConfig.perform_post(
      auth,
      `${SCREEN_REVIEW_URL}report/`,
      reportForm(image, meta),
      (response) => {
        done();
        const { run, image: file } = (response?.data ?? {}) as {
          run?: string;
          image?: string;
        };
        if (run && file) {
          enqueueSnackbar(t('topbar_report_bug_saved'), {
            variant: 'success',
          });
          void navigate(reviewLink(run, file));
        }
      },
      (error: unknown) => {
        done();
        showRequestError(enqueueSnackbar, t('topbar_report_bug_failed'), error);
      },
    );
  };

  return { busy, report };
};

/**
 * Staff with the screen review: "Report a bug" - floating at the bottom
 * right above everything (dialogs included, in document.body), left out of
 * its own screenshot. A screenshot of the window (an open dialog included)
 * goes into the review's bug run (reportBug.ts), then the review page opens
 * it to mark and comment what is wrong.
 */
const ReportBugButton = () => {
  const { can } = useAccess();
  const { t } = useTranslation();
  const { busy, report } = useReportBug();

  if (!can(routeRule('/review/screens/'))) {
    return null;
  }

  return createPortal(
    <button
      type="button"
      onClick={() => void report()}
      disabled={busy}
      aria-busy={busy}
      title={t('topbar_report_bug_title')}
      aria-label={t('topbar_report_bug')}
      className="report-bug-button"
      data-testid="report-bug-button"
      {...{ [SKIP_ATTRIBUTE]: '' }}
    >
      {busy ? (
        <Spinner animation="border" size="sm" className="report-bug-spinner" />
      ) : (
        <Bug size={20} />
      )}
    </button>,
    document.body,
  );
};

export default ReportBugButton;
