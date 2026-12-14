import { useEffect, useState } from 'react';
import { useAuth } from '../../../../hooks/CoreAuthProvider';
import { werkCall } from './werkCall';
import { ME_URL, type WerkMe } from './werkApi';

export type WerkMeState =
  | { phase: 'loading'; me: null; meldung: null }
  | { phase: 'ok'; me: WerkMe; meldung: null }
  /** 403: no factory account (staff, superuser or group "Werk"). */
  | { phase: 'kein_werk'; me: null; meldung: null }
  | { phase: 'error'; me: null; meldung: string };

/**
 * GET /v1/werk/ich/ - as in the app it decides whether Produktion is shown,
 * and gives the account's name and Kürzel for the protocol.
 */
export const useWerkMe = (): WerkMeState => {
  const auth = useAuth();
  const [state, setState] = useState<WerkMeState>({ phase: 'loading', me: null, meldung: null });
  useEffect(() => {
    let alive = true;
    void werkCall<WerkMe>(auth, 'get', ME_URL).then((answer) => {
      if (!alive) {
        return;
      }
      if (answer.ok && answer.data?.benutzer) {
        setState({ phase: 'ok', me: answer.data, meldung: null });
      } else if (!answer.ok && answer.status === 403) {
        setState({ phase: 'kein_werk', me: null, meldung: null });
      } else {
        setState({ phase: 'error', me: null, meldung: answer.ok ? '' : answer.meldung });
      }
    });
    return () => {
      alive = false;
    };
  }, [auth]);
  return state;
};
