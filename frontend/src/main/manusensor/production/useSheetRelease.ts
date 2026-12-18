import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import type { OrderSession } from './useOrderSession';

type Outcome = Awaited<ReturnType<OrderSession['release']>>;

/** The toast of a release's outcome - none for an incomplete sheet. */
const toastOf = (t: TFunction, outcome: Outcome, sheet: number) => {
  switch (outcome.kind) {
    case 'done':
      return { message: t('mp_released', { sheet }), variant: 'success' as const };
    case 'unsent':
      return { message: t('mp_release_unsent'), variant: 'warning' as const };
    case 'error':
      return { message: t('mp_release_failed', { meldung: outcome.meldung }), variant: 'error' as const };
    default:
      return null;
  }
};

/** Releasing the sheet - flagged values asked about first - and unlocking it again. */
export const useSheetRelease = (session: OrderSession) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [confirmFlagged, setConfirmFlagged] = useState(false);
  const [confirmUnlock, setConfirmUnlock] = useState(false);
  const [releasing, setReleasing] = useState(false);

  const release = async (confirmed: boolean) => {
    setReleasing(true);
    const outcome = await session.release(confirmed);
    setReleasing(false);
    if (outcome.kind === 'confirm') {
      setConfirmFlagged(true);
      return;
    }
    setConfirmFlagged(false);
    const toast = toastOf(t, outcome, session.sheetNumber);
    if (toast) {
      enqueueSnackbar(toast.message, { variant: toast.variant });
    }
  };

  const unlock = () => {
    session.unlockSheet(session.sheetNumber);
    setConfirmUnlock(false);
  };

  return { confirmFlagged, setConfirmFlagged, confirmUnlock, setConfirmUnlock, releasing, release, unlock };
};

export type SheetRelease = ReturnType<typeof useSheetRelease>;
