import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { repeatedTestId } from '../../testIds';
import { type Hub, type HubGroup, withLocation } from './sidebarHubs';

/** A stroked 24x24 path icon of the "Portal v2" mockup. */
export const SidebarPathIcon = ({ d }: { d: string }) => (
  <svg
    width="17"
    height="17"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className="progeo-sidebar-svg"
  >
    <path d={d} />
  </svg>
);

const SidebarBadge = ({
  linkKey,
  badge,
  collapsed,
}: {
  linkKey: string;
  badge: number;
  collapsed: boolean;
}) =>
  collapsed ? (
    <span
      aria-hidden="true"
      className="progeo-sidebar-badge-dot"
      {...repeatedTestId('sidebar-link-badge', linkKey)}
    />
  ) : (
    <span
      className="progeo-sidebar-badge"
      {...repeatedTestId('sidebar-link-badge', linkKey)}
    >
      {badge}
    </span>
  );

/**
 * A nav link: icon and label - folded only the icon, the label as its
 * tooltip and accessible name; a badge becomes a dot on the icon. Its look,
 * hover and active state: .progeo-sidebar-item (Sidebar.css).
 */
export const SidebarLink = ({
  linkKey,
  to,
  active,
  global,
  icon,
  label,
  badge,
  collapsed,
}: {
  linkKey: string;
  to: string;
  active: boolean;
  global: boolean;
  icon: ReactNode;
  label: string;
  badge?: number | null;
  collapsed: boolean;
}) => (
  <Link
    to={to}
    className="progeo-sidebar-item"
    data-global={global ? 'true' : 'false'}
    data-collapsed={collapsed ? 'true' : 'false'}
    aria-current={active ? 'page' : undefined}
    title={collapsed ? label : undefined}
    aria-label={collapsed ? label : undefined}
    {...repeatedTestId('sidebar-link', linkKey)}
  >
    <span className="progeo-sidebar-item-main">
      <span className="progeo-sidebar-item-icon">{icon}</span>
      {!collapsed && <span className="progeo-sidebar-item-label">{label}</span>}
    </span>
    {badge != null && badge > 0 && (
      <SidebarBadge linkKey={linkKey} badge={badge} collapsed={collapsed} />
    )}
  </Link>
);

/** A group caption - folded a plain divider. */
export const SidebarGroupLabel = ({
  label,
  separated,
  collapsed,
}: {
  label: string;
  separated: boolean;
  collapsed: boolean;
}) => {
  if (collapsed) {
    return separated ? (
      <div aria-hidden="true" className="progeo-sidebar-group-divider" />
    ) : null;
  }
  return (
    <div
      className={
        separated
          ? 'progeo-sidebar-group-label progeo-sidebar-group-label--separated'
          : 'progeo-sidebar-group-label'
      }
    >
      {label}
    </div>
  );
};

type HubLinkProps = {
  /** The hub page the current route belongs to (hubPathOf). */
  hubPath: string | null;
  /** The selected location's pk, carried along by pages that select one. */
  carriedLocation: string | null;
  collapsed: boolean;
};

/**
 * A hub's sidebar link: to its first page, active on any of its pages. With
 * a single page the user may open it is that page's own link (caption,
 * icon, test key) - absent with none.
 */
export const SidebarHubLink = ({
  hub,
  hubPath,
  carriedLocation,
  collapsed,
}: HubLinkProps & { hub: Hub }) => {
  const [first] = hub.pages;
  if (!first) {
    return null;
  }
  const solo = hub.pages.length === 1;
  const Icon = solo ? first.icon : hub.icon;
  return (
    <SidebarLink
      linkKey={solo ? first.key : hub.key}
      to={withLocation(first.to, first.carriesLocation, carriedLocation)}
      active={
        hubPath != null &&
        (hub.pages.some((page) => page.to === hubPath) ||
          hub.action?.to === hubPath)
      }
      global
      icon={<Icon size={17} className="progeo-sidebar-svg" />}
      label={solo ? first.label : hub.label}
      collapsed={collapsed}
    />
  );
};

/** A captioned group of hub links - absent while none of them shows. */
export const SidebarHubGroup = ({
  group,
  separated,
  ...linkProps
}: HubLinkProps & { group: HubGroup; separated: boolean }) =>
  group.hubs.some((hub) => hub.pages.length > 0) ? (
    <>
      <SidebarGroupLabel
        label={group.label}
        separated={separated}
        collapsed={linkProps.collapsed}
      />
      {group.hubs.map((hub) => (
        <SidebarHubLink key={hub.key} hub={hub} {...linkProps} />
      ))}
    </>
  ) : null;
