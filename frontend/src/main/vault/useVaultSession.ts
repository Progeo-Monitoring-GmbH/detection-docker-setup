import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import { deviceId } from './device';
import { storedPins } from './pins';
import { vaultEnvironment } from './vaultHttp';
import { vaultSessionOf, VaultSession } from './vaultSession';

/**
 * The vault session of the user logged in (vaultSession.ts) and its state.
 * The session outlives the page: coming back to it within the idle time,
 * the vault is still open.
 */
export const useVaultSession = () => {
  const auth = useAuth();
  // The user id of the login token: what the keys and every grant are bound to.
  const claims = auth?.user as { user_id?: number | string } | null;
  const userId = Number(claims?.user_id ?? 0);
  const session = useMemo(
    () =>
      vaultSessionOf(
        userId,
        () =>
          new VaultSession(
            userId,
            vaultEnvironment.transport,
            storedPins(userId),
            vaultEnvironment.kdfLeast,
            // Known again at the next unlock - one from any other browser is mailed.
            { device: deviceId(), client: 'portal' },
          ),
      ),
    [userId],
  );
  const state = useSyncExternalStore(session.subscribe, session.getState);

  useEffect(() => {
    void session.refresh();
  }, [session]);

  return { session, state };
};
