import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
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
import BugReportDialog from './BugReportDialog';
import BugReportThanks from './BugReportThanks';
import ReportBugIntro from './ReportBugIntro';
import {
  type BugReportMeta,
  SKIP_ATTRIBUTE,
  capturePage,
  reportForm,
  reportMeta,
  reviewLink,
} from './reportBug';
import './ReportBugButton.css';

/** Who may report a bug without the screen review. */
export const BUGREPORT_PERMISSION = 'module_bugreport_enabled';

/** A screenshot waiting for its comment (the dialog). */
type Pending = { image: Blob; meta: BugReportMeta; preview: string };

/**
 * Takes the screenshot and uploads it. `reviews` (staff with the screen
 * review): straight away, then the review page opens it for comments.
 * Otherwise the dialog asks what is wrong first - "Cancel" sends nothing;
 * once sent, BugReportThanks thanks for it.
 */
const useReportBug = (reviews: boolean) => {
  const auth = useAuth();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { enqueueSnackbar } = useSnackbar();
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  // Sent: the thanks are shown until closed.
  const [thanked, setThanked] = useState(false);
  // Against a double click while the page renders (state lags a click);
  // set from the click until the report is sent or dropped.
  const runningRef = useRef(false);

  // The preview's object URL goes with its screenshot.
  useEffect(
    () => () => {
      if (pending) {
        URL.revokeObjectURL(pending.preview);
      }
    },
    [pending],
  );

  const done = () => {
    runningRef.current = false;
    setBusy(false);
    setSending(false);
    setPending(null);
  };

  const upload = (
    image: Blob,
    meta: BugReportMeta,
    comment: string,
    onSaved: (run: string, file: string) => void,
  ) =>
    axiosConfig.perform_post(
      auth,
      `${SCREEN_REVIEW_URL}report/`,
      reportForm(image, meta, comment),
      (response) => {
        done();
        const { run, image: file } = (response?.data ?? {}) as {
          run?: string;
          image?: string;
        };
        if (run && file) {
          onSaved(run, file);
        }
      },
      (error: unknown) => {
        // With a comment the dialog stays open - the text is not lost.
        if (comment) {
          setSending(false);
        } else {
          done();
        }
        showRequestError(enqueueSnackbar, t('topbar_report_bug_failed'), error);
      },
    );

  const report = async () => {
    if (runningRef.current) {
      return;
    }
    runningRef.current = true;
    setBusy(true);
    const meta = reportMeta(i18n.language, Boolean(auth.viewAsUser));
    let image: Blob;
    try {
      image = await capturePage();
    } catch {
      done();
      showErrorBar(enqueueSnackbar, t('topbar_report_bug_capture_failed'));
      return;
    }
    if (!reviews) {
      setPending({ image, meta, preview: URL.createObjectURL(image) });
      return;
    }
    void upload(image, meta, '', (run, file) => {
      enqueueSnackbar(t('topbar_report_bug_saved'), { variant: 'success' });
      void navigate(reviewLink(run, file));
    });
  };

  const send = (comment: string) => {
    if (!pending || sending) {
      return;
    }
    setSending(true);
    void upload(pending.image, pending.meta, comment, () => setThanked(true));
  };

  return { busy, sending, pending, thanked, closeThanks: () => setThanked(false), report, send, cancel: done };
};

/**
 * "Report a bug" - floating at the bottom right above everything (dialogs
 * included, in document.body), left out of its own screenshot. Locked: the
 * first click only opens ReportBugIntro (what the next click does); the
 * next one - also on this button while the intro is open - reports. A
 * screenshot of the window (an open dialog included) goes into the review's
 * bug run (reportBug.ts). Staff with the screen review mark and comment on
 * it on the review page next; those with module_bugreport_enabled only say
 * what is wrong in a dialog before it is sent.
 */
const ReportBugButton = () => {
  const { can, hasPermission } = useAccess();
  const { t } = useTranslation();
  const reviews = can(routeRule('/review/screens/'));
  const { busy, sending, pending, thanked, closeThanks, report, send, cancel } = useReportBug(reviews);
  const [intro, setIntro] = useState(false);

  const click = () => {
    if (!intro) {
      setIntro(true);
      return;
    }
    // The intro is gone before the page is captured.
    flushSync(() => setIntro(false));
    void report();
  };

  if (!reviews && !hasPermission(BUGREPORT_PERMISSION)) {
    return null;
  }

  return (
    <>
      {createPortal(
        <button
          type="button"
          onClick={click}
          disabled={busy}
          aria-busy={busy && !pending}
          title={t(reviews ? 'topbar_report_bug_title' : 'topbar_report_bug_title_user')}
          aria-label={t('topbar_report_bug')}
          className="report-bug-button"
          data-testid="report-bug-button"
          {...{ [SKIP_ATTRIBUTE]: '' }}
        >
          {busy && !pending ? (
            <Spinner animation="border" size="sm" className="report-bug-spinner" />
          ) : (
            <Bug size={20} />
          )}
        </button>,
        document.body,
      )}
      {intro && (
        <ReportBugIntro reviews={reviews} onReport={click} onCancel={() => setIntro(false)} />
      )}
      {thanked && <BugReportThanks onClose={closeThanks} />}
      {pending && (
        <BugReportDialog
          preview={pending.preview}
          page={pending.meta.url}
          sending={sending}
          onSend={send}
          onCancel={cancel}
        />
      )}
    </>
  );
};

export default ReportBugButton;
