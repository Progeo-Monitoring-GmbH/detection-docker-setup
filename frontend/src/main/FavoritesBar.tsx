import { XLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { Link, useLocation as useRouterLocation } from 'react-router';
import { repeatedTestId } from '../testIds';
import { useFavorites, useFavoritesWarmth, useRecentLocations } from './favorites';
import { isOpenLocation, switchLocationPath } from './portalNav';
import RecentFilter from './RecentFilter';
import './Favorites.css';

/**
 * The user's favorite locations at the top of every page (below the TopBar):
 * a grid of equally wide tiles - each opens the location on the page open now
 * (/objekt stays /objekt, the checklist stays the checklist - see
 * switchLocationPath), elsewhere its status page; the x next to it removes the
 * favorite; a green frame marks the ones the login warm-up has loaded
 * already (they open fast). Next to the title the quick filter over the last visited
 * locations (RecentFilter). Without favorites only that row, with a hint at
 * the stars; hidden for whoever has neither (the demo user without projects).
 */
const FavoritesBar = ({ className }: { className?: string }) => {
  const { t } = useTranslation();
  const { enabled, favorites, max, isPending, isWarm, toggle } = useFavorites();
  const { enabled: recentEnabled } = useRecentLocations();
  useFavoritesWarmth();
  const { pathname, search } = useRouterLocation();
  if (!enabled || (favorites.length === 0 && !recentEnabled)) {
    return null;
  }

  return (
    <nav
      aria-label={t('favorites_title')}
      data-testid="favorites-bar"
      className={className ? `favorites-bar ${className}` : 'favorites-bar'}
    >
      <div className="favorites-bar-head">
        <span className="favorites-bar-title" data-testid="favorites-bar-title">
          {/* Text only: the large star of the page is the one favorite toggle. */}
          {t('favorites_title')}
          {favorites.length > 0 && (
            <span className="favorites-bar-count" title={t('favorites_count', { count: favorites.length, max })}>
              {favorites.length}/{max}
            </span>
          )}
        </span>
        {favorites.length === 0 && (
          <span className="favorites-bar-empty" data-testid="favorites-bar-empty">
            {t('favorites_empty')}
          </span>
        )}
        <RecentFilter />
      </div>
      {favorites.length > 0 && (
        <ul className="favorites-bar-grid" data-testid="favorites-bar-grid">
          {favorites.map((favorite) => {
            // The favorite's location: its pk and project number.
            const target = { id: favorite.location, project_id: favorite.project_id };
            const active = isOpenLocation(target, pathname, search);
            const name = favorite.name || t('favorites_unnamed');
            // Loaded in the background after the login: opens fast - framed green.
            const warm = isWarm(favorite.location);
            const details = [favorite.project_id, favorite.name, favorite.city].filter(Boolean).join(' · ');
            return (
              <li
                key={favorite.location}
                {...repeatedTestId('favorites-bar-item', favorite.location)}
                data-warm={warm ? 'true' : undefined}
                className={`favorites-bar-pill${active ? ' favorites-bar-pill--active' : ''}${
                  warm ? ' favorites-bar-pill--warm' : ''
                }`}
              >
                <Link
                  to={switchLocationPath(pathname, target, search)}
                  title={warm ? `${details} · ${t('favorites_warm')}` : details}
                  aria-current={active ? 'page' : undefined}
                  className="favorites-bar-link"
                  {...repeatedTestId('favorites-bar-link', favorite.location)}
                >
                  {favorite.project_id != null && (
                    <strong className="favorites-bar-number">{favorite.project_id}</strong>
                  )}
                  <span className="favorites-bar-name">{name}</span>
                </Link>
                <button
                  type="button"
                  aria-label={t('favorites_remove_named', { name })}
                  title={t('favorites_remove')}
                  disabled={isPending(favorite.location)}
                  onClick={() => toggle(favorite.location)}
                  className="favorites-bar-remove"
                  {...repeatedTestId('favorites-bar-remove', favorite.location)}
                >
                  <XLg size={12} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
};

export default FavoritesBar;
