import { lazy, Suspense } from 'react';
import { useAuth } from '../../hooks/CoreAuthProvider';

// Staff only: customers never download the scoreboard's socket and toast code.
const QaAwardToastsLive = lazy(() => import('./QaAwardToastsLive'));

/** Mounted once in App: the readiness scoreboard's live toasts (QaAwardToastsLive) for staff. */
export const QaAwardToasts = () => {
  const auth = useAuth();
  if (!auth.token || !auth.canViewAsUser) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <QaAwardToastsLive />
    </Suspense>
  );
};
