import { Button, Spinner } from 'react-bootstrap';
import { ArrowRepeat, ChatLeftText, Search, XLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../components/ui/kit/PanelCard';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import {
  matchesSearchWords,
  searchWords,
} from '../components/ui/kit/tableSearch';
import { formatDate } from './dateFormat';
import EscalationStatusBadge from './EscalationStatusBadge';
import { statusKey, type Escalation } from './escalations';
import { escalationSearchText, type StateFilter } from './escalationsViewData';
import { repeatedTestId } from '../testIds';

/**
 * The list card: state filter, refresh, search field and the escalations.
 * Filter and query live in the view, so they survive a switch of the tab.
 */
export const EscalationListPanel = ({
  list,
  filter,
  onFilter,
  query,
  onQuery,
  onRefresh,
  selectedId,
  onSelect,
}: {
  list: Escalation[] | null;
  filter: StateFilter;
  onFilter: (filter: StateFilter) => void;
  query: string;
  onQuery: (query: string) => void;
  onRefresh: () => void;
  selectedId: number | null;
  onSelect: (escalation: Escalation) => void;
}) => {
  const { t } = useTranslation();
  const words = searchWords(query);
  return (
    <PanelCard
      testId="escalations-list"
      title={t('escalations_title')}
      actions={
        <EscalationListActions
          filter={filter}
          onFilter={onFilter}
          onRefresh={onRefresh}
        />
      }
    >
      <EscalationSearch query={query} onQuery={onQuery} />
      <EscalationList
        list={
          list && words.length
            ? list.filter((escalation) =>
                matchesSearchWords(
                  escalationSearchText(
                    escalation,
                    t(statusKey(escalation.status)),
                  ),
                  words,
                ),
              )
            : list
        }
        filtered={words.length > 0}
        selectedId={selectedId}
        onSelect={onSelect}
      />
    </PanelCard>
  );
};

/** The card's header actions: the state filter and refresh. */
const EscalationListActions = ({
  filter,
  onFilter,
  onRefresh,
}: {
  filter: StateFilter;
  onFilter: (filter: StateFilter) => void;
  onRefresh: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex align-items-center gap-2">
      <SegmentedControl
        options={[
          { value: 'open', label: t('escalation_filter_open') },
          { value: 'closed', label: t('escalation_filter_closed') },
          { value: 'all', label: t('escalation_filter_all') },
        ]}
        value={filter}
        onChange={(value) => onFilter(value as StateFilter)}
        testId="escalations-filter"
      />
      <Button
        size="sm"
        variant="link"
        onClick={onRefresh}
        title={t('escalation_refresh')}
        aria-label={t('escalation_refresh')}
        data-testid="escalations-refresh"
      >
        <ArrowRepeat />
      </Button>
    </div>
  );
};

const EscalationSearch = ({
  query,
  onQuery,
}: {
  query: string;
  onQuery: (query: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="progeo-table-search escalations-search">
      <Search aria-hidden size={13} className="progeo-table-search-icon" />
      <input
        type="search"
        value={query}
        placeholder={t('escalation_search')}
        aria-label={t('escalation_search')}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            onQuery('');
          }
        }}
        className="progeo-table-search-input"
        data-testid="escalations-search"
      />
      {query && (
        <button
          type="button"
          onClick={() => onQuery('')}
          aria-label={t('escalation_search_clear')}
          title={t('escalation_search_clear')}
          className="progeo-table-search-clear"
        >
          <XLg size={10} />
        </button>
      )}
    </div>
  );
};

const EscalationList = ({
  list,
  filtered,
  selectedId,
  onSelect,
}: {
  list: Escalation[] | null;
  /** A search narrows the list: "no match" instead of "no escalations". */
  filtered: boolean;
  selectedId: number | null;
  onSelect: (escalation: Escalation) => void;
}) => {
  const { t } = useTranslation();
  if (list == null) {
    return (
      <div
        className="d-flex justify-content-center py-4 text-muted"
        data-testid="escalations-list-loading"
      >
        <Spinner size="sm" animation="border" />
      </div>
    );
  }
  if (list.length === 0) {
    return (
      <div
        className="text-muted small py-3"
        data-testid="escalations-list-empty"
      >
        {filtered ? t('escalation_search_none') : t('escalation_none')}
      </div>
    );
  }
  return (
    <div className="d-flex flex-column gap-2" data-testid="escalations-items">
      {list.map((escalation) => (
        <EscalationListItem
          key={escalation.id}
          escalation={escalation}
          selected={escalation.id === selectedId}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
};

const EscalationListItem = ({
  escalation,
  selected,
  onSelect,
}: {
  escalation: Escalation;
  selected: boolean;
  onSelect: (escalation: Escalation) => void;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => onSelect(escalation)}
      className={`text-start border-0 w-100 escalations-item${selected ? ' escalations-item--selected' : ''}`}
      {...repeatedTestId('escalations-item', escalation.id)}
    >
      <div className="d-flex align-items-center gap-2">
        <span className="escalations-item-title">{escalation.title}</span>
        <span className="ms-auto">
          <EscalationStatusBadge
            status={escalation.status}
            testId="escalations-item-status"
            testKey={escalation.id}
          />
        </span>
      </div>
      <div className="small text-muted d-flex flex-wrap gap-2 mt-1">
        <span>
          {escalation.project_id ?? '–'} · {escalation.location_name ?? '–'}
        </span>
        <span>· {formatDate(escalation.created, 'dateTime')}</span>
        <span>
          · {escalation.assigned_to_name ?? t('escalation_unassigned')}
        </span>
        <span className="d-inline-flex align-items-center gap-1">
          · <ChatLeftText size={11} /> {escalation.entry_count}
        </span>
      </div>
    </button>
  );
};
