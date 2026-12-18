import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import type { PublicKeys } from './protocol';
import type { KeysChanged } from './vaultClient';
import { Fingerprint } from './VaultParts';

/**
 * A key is only handed to keys this browser knows for the person. If the
 * server shows other ones (KeysChanged), the manager compares the new
 * fingerprint with that person first: KeyCheck.
 */

export type KeyCheckState = {
  userId: number;
  name: string;
  shown: PublicKeys;
  known: string | null;
};

export const keyCheckOf = (
  failure: KeysChanged,
  name: string,
): KeyCheckState => ({
  userId: failure.userId,
  name,
  shown: failure.shown,
  known: failure.known,
});

/** Other keys than known for a person: accepted only after comparing the fingerprint with them. */
export const KeyCheck = ({
  check,
  onAccept,
  onCancel,
}: {
  check: KeyCheckState;
  onAccept: () => void;
  onCancel: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      show
      title={t('vault_keycheck_title', { name: check.name })}
      message={
        <div className="vault-keycheck">
          <p>{t('vault_keycheck_text', { name: check.name })}</p>
          <div className="progeo-field-label">{t('vault_keycheck_known')}</div>
          <Fingerprint value={check.known} testId="vault-keycheck-known" />
          <div className="progeo-field-label">{t('vault_keycheck_shown')}</div>
          <Fingerprint
            value={check.shown.fingerprint}
            testId="vault-keycheck-shown"
          />
          <p className="vault-hint">{t('vault_keycheck_how')}</p>
        </div>
      }
      confirmLabel={t('vault_keycheck_accept')}
      cancelLabel={t('vault_cancel')}
      onConfirm={onAccept}
      onCancel={onCancel}
      testId="vault-keycheck"
    />
  );
};
