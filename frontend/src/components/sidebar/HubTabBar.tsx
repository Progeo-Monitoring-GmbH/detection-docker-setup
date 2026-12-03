import { Plus } from 'react-bootstrap-icons';
import { Link, useLocation as useRouterLocation, useNavigate } from 'react-router';
import SegmentedControl from '../ui/kit/SegmentedControl';
import { withLocation } from './sidebarHubs';
import { hubOfPath, hubPathOf, useHubGroups } from './useHubGroups';
import './HubTabBar.css';

/**
 * The tabs of a sidebar hub (sidebarHubs.ts) over its page - mounted by both
 * layouts above their <Outlet/>. Nothing on a page outside the hubs, and
 * nothing where the user may open only one page of the hub (its sidebar link
 * is then that page's own).
 */
const HubTabBar = () => {
  const { pathname, search } = useRouterLocation();
  const navigate = useNavigate();
  // Without the location count: it only hides the customers' location list,
  // and a customer never has a second page in that hub.
  const groups = useHubGroups(null);
  const hubPath = hubPathOf(pathname);
  const hub = hubOfPath(
    groups.flatMap((group) => group.hubs),
    hubPath,
  );
  if (!hub || (hub.pages.length < 2 && !hub.action)) {
    return null;
  }
  const carried = new URLSearchParams(search).get('location');
  const carriedLocation = carried && /^\d+$/.test(carried) ? carried : null;
  const current = hub.pages.find((page) => page.to === hubPath);

  return (
    <div className="hub-tab-bar" data-testid="hub-tab-bar" data-test-key={hub.key}>
      {hub.pages.length > 1 && (
        <div className="hub-tab-bar-tabs">
          <SegmentedControl
            options={hub.pages.map((page) => ({
              value: page.key,
              label: page.tabLabel,
            }))}
            value={current?.key ?? ''}
            onChange={(key) => {
              const page = hub.pages.find((candidate) => candidate.key === key);
              if (page) {
                navigate(withLocation(page.to, page.carriesLocation, carriedLocation));
              }
            }}
            testId="hub-tabs"
          />
        </div>
      )}
      {hub.action && hubPath !== hub.action.to && (
        <Link
          to={hub.action.to}
          className="btn btn-primary btn-sm hub-tab-bar-action"
          data-testid="hub-action"
          data-test-key={hub.action.key}
        >
          <Plus size={18} />
          {hub.action.label}
        </Link>
      )}
    </div>
  );
};

export default HubTabBar;
