import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Form, InputGroup } from 'react-bootstrap';
import { ClockHistory } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { Link, useLocation as useRouterLocation, useNavigate } from 'react-router';
import { repeatedTestId } from '../testIds';
import { filterRecent, useRecentLocations, type RecentLocation } from './favorites';
import { isOpenLocation, switchLocationPath } from './portalNav';
import './Favorites.css';

const LIST_ID = 'recent-filter-list';

/**
 * Quick filter over the locations the user visited last (up to 50, newest
 * first): focus shows them all, typing narrows them by number, name or city;
 * arrow keys + Enter or a click open one - on the page open now, like the
 * favorites (switchLocationPath). The location open now is left out.
 */
const RecentFilter = () => {
  const { t } = useTranslation();
  const { enabled, recent, loading, load } = useRecentLocations();
  const { pathname, search } = useRouterLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const target = (row: RecentLocation) => ({ id: row.location, project_id: row.project_id });
  const matches = filterRecent(
    recent.filter((row) => !isOpenLocation(target(row), pathname, search)),
    query,
  );

  useEffect(() => {
    // Keep the highlighted row in view while the arrow keys move it.
    const row = listRef.current?.querySelector<HTMLElement>('.recent-filter-item.active');
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  if (!enabled) {
    return null;
  }

  const show = () => {
    if (!open) {
      setOpen(true);
      setActive(0);
      load();
    }
  };
  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const pathOf = (row: RecentLocation) => switchLocationPath(pathname, target(row), search);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      show();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((index) => Math.min(Math.max(index + step, 0), Math.max(matches.length - 1, 0)));
    } else if (event.key === 'Enter' && open && matches[active]) {
      event.preventDefault();
      navigate(pathOf(matches[active]));
      close();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      close();
      event.currentTarget.blur();
    }
  };

  let notice = '';
  if (matches.length === 0) {
    if (loading && recent.length === 0) {
      notice = t('recent_loading');
    } else {
      notice = t(recent.length > 0 && query ? 'recent_no_match' : 'recent_empty');
    }
  }

  return (
    <div
      ref={boxRef}
      className="recent-filter"
      data-testid="recent-filter"
      onBlur={(event) => {
        // Closed by leaving it - not by a click on one of its rows.
        if (!boxRef.current?.contains(event.relatedTarget as Node | null)) {
          close();
        }
      }}
    >
      <InputGroup size="sm">
        <InputGroup.Text className="recent-filter-icon">
          <ClockHistory size={14} aria-hidden />
        </InputGroup.Text>
        <Form.Control
          type="search"
          role="combobox"
          aria-label={t('recent_filter_label')}
          aria-expanded={open}
          aria-controls={LIST_ID}
          aria-autocomplete="list"
          aria-activedescendant={open && matches[active] ? `${LIST_ID}-${matches[active].location}` : undefined}
          placeholder={t('recent_filter_placeholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            show();
          }}
          onFocus={show}
          onClick={show}
          onKeyDown={onKeyDown}
          data-testid="recent-filter-input"
        />
      </InputGroup>
      {open && (
        <div
          ref={listRef}
          id={LIST_ID}
          role="listbox"
          aria-label={t('recent_filter_label')}
          className="dropdown-menu show recent-filter-menu"
          data-testid="recent-filter-menu"
        >
          {notice ? (
            <div className="dropdown-item-text recent-filter-notice" data-testid="recent-filter-notice">
              {notice}
            </div>
          ) : (
            matches.map((row, index) => (
              <Link
                key={row.location}
                id={`${LIST_ID}-${row.location}`}
                role="option"
                aria-selected={index === active}
                to={pathOf(row)}
                title={[row.project_id, row.name, row.city].filter(Boolean).join(' · ')}
                className={`dropdown-item recent-filter-item${index === active ? ' active' : ''}`}
                onMouseEnter={() => setActive(index)}
                onClick={close}
                {...repeatedTestId('recent-filter-item', row.location)}
              >
                <span className="recent-filter-name">
                  {row.project_id != null && <strong className="me-1">{row.project_id}</strong>}
                  {row.name || t('favorites_unnamed')}
                </span>
                {row.city && <span className="recent-filter-city">{row.city}</span>}
              </Link>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export default RecentFilter;
