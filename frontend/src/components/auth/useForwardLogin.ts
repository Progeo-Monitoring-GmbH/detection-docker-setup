import { useAuth } from '../../../hooks/CoreAuthProvider';
import { useContinueLogin } from './useContinueLogin';

type ForwardAnswer = { access: string; refresh: string; forward?: string | null };

/** Logs in with a login answer's tokens and goes on to `requested`, else to
 * the answer's `forward` (useContinueLogin). */
export const useForwardLogin = () => {
  const auth = useAuth();
  const continueLogin = useContinueLogin();
  return (answer: ForwardAnswer, requested?: string | null) => {
    auth.loginWithTokens(answer.access, answer.refresh);
    continueLogin(requested, answer.forward);
  };
};
