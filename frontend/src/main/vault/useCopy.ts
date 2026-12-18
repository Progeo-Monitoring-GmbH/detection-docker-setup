import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { CLIPBOARD_SECONDS, copySecret } from './clipboard';

/** Copy with a word on how long it stays in the clipboard. */
export const useCopy = () => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  return useCallback(
    async (text: string, secret = true) => {
      const copied = await copySecret(text);
      enqueueSnackbar(
        copied
          ? t(secret ? 'vault_copied_secret' : 'vault_copied', {
              seconds: CLIPBOARD_SECONDS,
            })
          : t('vault_copy_failed'),
        { variant: copied ? 'success' : 'error' },
      );
      return copied;
    },
    [enqueueSnackbar, t],
  );
};
