import { oidcForwardUrl } from './oidcForward';

/**
 * The chat login a mailed login link continues (MagicLinkRequest ->
 * MagicLinkLogin). Kept in this browser, not in the mail: the login service
 * (MAS) only lets the browser finish that started, within 10 minutes - a link
 * opened elsewhere or later just opens the portal instead of an error page.
 */
const KEY = 'progeo-chat-forward';
// MAS: 10 minutes from the start, a little earlier than this page.
const VALID_MS = 9 * 60 * 1000;

/** Remembers `forward` if it is a chat login started at `startedAt`, else forgets an older one. */
export const rememberChatForward = (forward: string | null, startedAt: number) => {
  const url = oidcForwardUrl(forward);
  try {
    if (url) {
      localStorage.setItem(KEY, JSON.stringify({ url, until: startedAt + VALID_MS }));
    } else {
      localStorage.removeItem(KEY);
    }
  } catch {
    // Storage blocked: the link opens the portal.
  }
};

/** The remembered chat login while it can still be finished - once, then it is forgotten. */
export const takeChatForward = (): string | null => {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { url?: string; until?: number } | null;
    localStorage.removeItem(KEY);
    return stored && Number(stored.until) > Date.now() ? oidcForwardUrl(stored.url) : null;
  } catch {
    return null;
  }
};
