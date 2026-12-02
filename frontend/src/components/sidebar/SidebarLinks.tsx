import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { repeatedTestId } from '../../testIds';
import type { ModuleItem } from './sidebarModuleItems';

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

/** Whether `pathname` is `to` or below it. */
const isActivePrefix = (pathname: string, to: string) => {
  const prefix = to.endsWith('/') ? to : `${to}/`;
  return pathname === to || pathname.startsWith(prefix);
};

type ModuleLinkProps = {
  pathname: string;
  /** The selected location's pk, carried along by items that select one. */
  carriedLocation: string | null;
  collapsed: boolean;
};

export const SidebarModuleItem = ({
  item,
  pathname,
  carriedLocation,
  collapsed,
}: ModuleLinkProps & { item: ModuleItem }) => {
  if (!item.visible) {
    return null;
  }
  const Icon = item.icon;
  return (
    <SidebarLink
      linkKey={item.key}
      to={
        item.carriesLocation && carriedLocation
          ? `${item.to}?location=${encodeURIComponent(carriedLocation)}`
          : item.to
      }
      active={isActivePrefix(pathname, item.to)}
      global
      icon={<Icon size={17} className="progeo-sidebar-svg" />}
      label={item.label}
      collapsed={collapsed}
    />
  );
};

/** A captioned group of module links - absent while none of them shows. */
export const SidebarModuleGroup = ({
  label,
  items,
  ...linkProps
}: ModuleLinkProps & { label: string; items: ModuleItem[] }) =>
  items.some((item) => item.visible) ? (
    <>
      <SidebarGroupLabel
        label={label}
        separated
        collapsed={linkProps.collapsed}
      />
      {items.map((item) => (
        <SidebarModuleItem key={item.key} item={item} {...linkProps} />
      ))}
    </>
  ) : null;
