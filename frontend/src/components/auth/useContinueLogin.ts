import { useNavigate } from 'react-router';
import axiosConfig from '../../axiosConfig';
import { internalPath, isLoginPath } from '../../internalPath';
import { oidcForwardUrl, oidcUrlWithChatLogin } from '../../main/oidcForward';

/**
 * Where a login that only gives tokens (pattern, QR code, mailed link) goes
 * on to: `requested` (the page's ?forward=), else `fallback` (the answer's),
 * else the start page - only paths inside the app, never a login page.
 *
 * Asked for by the chat app (oidcForward.ts), it goes back to the chat's
 * login. These logins create no portal session, so a one-time chat login
 * takes its place; without one (no chat for this user) the portal opens.
 */
export const useContinueLogin = () => {
  const navigate = useNavigate();
  return (requested: string | null | undefined, fallback?: string | null) => {
    const goOn = (path: string | null) => navigate(path ?? '/', { replace: true });
    const authorizeUrl = oidcForwardUrl(requested);
    if (!authorizeUrl) {
      const path = internalPath(requested);
      goOn(path && !isLoginPath(path) ? path : internalPath(fallback));
      return;
    }
    void axiosConfig.perform_post(
      undefined,
      '/v1/user/matrix/qr/',
      {},
      (response: { data?: { link?: string } }) => {
        const url = oidcUrlWithChatLogin(authorizeUrl, response.data?.link);
        if (url) {
          window.location.assign(url);
        } else {
          goOn(null);
        }
      },
      () => goOn(null),
    );
  };
};
