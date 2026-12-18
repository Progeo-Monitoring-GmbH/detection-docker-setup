import { useNavigate } from 'react-router';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import { internalPath } from '../../internalPath';

type ForwardAnswer = { access: string; refresh: string; forward?: string | null };

/** Logs in with a login answer's tokens and goes on to its `forward` (only paths inside the app, else /). */
export const useForwardLogin = () => {
  const auth = useAuth();
  const navigate = useNavigate();
  return (answer: ForwardAnswer) => {
    auth.loginWithTokens(answer.access, answer.refresh);
    navigate(internalPath(answer.forward) ?? '/', { replace: true });
  };
};
