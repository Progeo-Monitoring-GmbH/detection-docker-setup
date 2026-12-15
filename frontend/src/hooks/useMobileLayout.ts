import { useEffect, useState } from 'react';

/** Below this window width the sidebar is a top bar with a burger menu. */
const MOBILE_BREAKPOINT = 860;

const isMobileWidth = () =>
  typeof window !== 'undefined' && window.innerWidth < MOBILE_BREAKPOINT;

/**
 * Whether the window is narrower than MOBILE_BREAKPOINT - follows resizes and
 * rotations. The sidebar (SidebarShell) and the layouts around it
 * (AppLayout, LocationPortalLayout) must all use this one hook: a layout that
 * read window.innerWidth only while rendering stayed a row after a rotation
 * while the sidebar had already become the full-width top bar - the page
 * showed an empty bar and pushed the content off screen.
 */
const useMobileLayout = () => {
  const [mobile, setMobile] = useState(isMobileWidth);
  useEffect(() => {
    const onResize = () => setMobile(isMobileWidth());
    // A change between the first render and this effect.
    onResize();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);
  return mobile;
};

export default useMobileLayout;
