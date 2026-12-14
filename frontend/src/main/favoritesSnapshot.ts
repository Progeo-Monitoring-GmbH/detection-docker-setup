/**
 * The last favorites the server sent, kept in localStorage per user
 * (tokenUserKey): the favorites bar shows them at once on the next visit
 * instead of waiting for /v1/favorite/ (favorites.ts). Dropped at logout
 * (CoreAuthProvider) - not for the next user at this browser.
 */

export type FavoriteLocation = {
  location: number;
  name: string | null;
  project_id: number | null;
  city: string | null;
};

export type FavoritesSnapshot = { favorites: FavoriteLocation[]; max: number };

const PREFIX = 'progeo:favorites:';

export const readFavoritesSnapshot = (session: string): FavoritesSnapshot | null => {
  try {
    const stored = JSON.parse(window.localStorage.getItem(PREFIX + session) ?? 'null') as FavoritesSnapshot | null;
    return Array.isArray(stored?.favorites) && typeof stored?.max === 'number' ? stored : null;
  } catch {
    return null;
  }
};

export const writeFavoritesSnapshot = (session: string, snapshot: FavoritesSnapshot) => {
  try {
    window.localStorage.setItem(PREFIX + session, JSON.stringify(snapshot));
  } catch {
    // Storage full or blocked: the bar just waits for the server next time.
  }
};

/** Forget the kept favorites of every user. */
export const clearFavoritesSnapshots = () => {
  try {
    Object.keys(window.localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .forEach((key) => window.localStorage.removeItem(key));
  } catch {
    // Storage blocked: nothing kept either.
  }
};
