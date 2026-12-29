// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberChatForward, takeChatForward } from './chatForward';

const AUTHORIZE = '/auth/oidc/authorize/?client_id=progeo-matrix&state=s1';
const MINUTE = 60 * 1000;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('chatForward', () => {
  it('gives the chat login back once', () => {
    rememberChatForward(AUTHORIZE, Date.now());

    expect(takeChatForward()).toBe(`${window.location.origin}${AUTHORIZE}`);
    expect(takeChatForward()).toBeNull();
  });

  it('forgets it before the login service does (10 minutes from the start)', () => {
    rememberChatForward(AUTHORIZE, Date.now() - 5 * MINUTE);
    vi.advanceTimersByTime(4 * MINUTE);

    expect(takeChatForward()).toBeNull();
  });

  it('keeps only chat logins - a login link asked for without one replaces the older', () => {
    rememberChatForward('https://evil.progeo.com/auth/oidc/authorize/', Date.now());
    expect(takeChatForward()).toBeNull();

    rememberChatForward(AUTHORIZE, Date.now());
    rememberChatForward(null, Date.now());
    expect(takeChatForward()).toBeNull();
  });

  it('ignores a broken or foreign entry', () => {
    localStorage.setItem('progeo-chat-forward', '{not json');
    expect(takeChatForward()).toBeNull();

    localStorage.setItem(
      'progeo-chat-forward',
      JSON.stringify({ url: 'https://evil.progeo.com/', until: Date.now() + MINUTE }),
    );
    expect(takeChatForward()).toBeNull();
  });

  it('does without the storage', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => rememberChatForward(AUTHORIZE, Date.now())).not.toThrow();
    expect(takeChatForward()).toBeNull();
  });
});
