// Team-scoped sidebar: brand, the team's apps (with deployments nested under
// the app currently in view), and a foot section (Profile, Status, Members
// for `iam.manage`, Connectors, Docs, Star on GitHub) above Collapse.
// The DOM/class structure is ported from the mockup; its hardcoded `.html`
// hrefs and global `DB` are not. Members is HIDDEN, not disabled,
// when the server does not grant `iam.manage` (useTeamRole — a failed access
// read and the still-loading state both hide it, so forbidden links never
// flash).
// Profile (`/account/profile`) and Status (`/account/server`) are
// account-scoped; Profile is always shown, Status only once
// `GET /v1/server/status` has answered anything but 501 (a deployment
// without a status handler). API tokens and log out live on the Profile page.
// Profile's active match covers `/account/profile` and `/account/tokens`
// only, so Status can light independently. The chrome
// renders immediately: nav needs only the route's teamId; on team-less
// routes (/teams, /account/*) the shell passes the last-team fallback, and
// with no team at all only brand/collapse render. Collapse state is
// owned by AppShell (the wrapper's `data-collapsed` drives the
// group-data-collapsed/app: variants here); the button reports the toggle.

import { Link, NavLink, useLocation, useParams } from "react-router";
import type { ReactElement, ReactNode } from "react";

import { useApps } from "../../api/hooks/apps";
import { useDeployments } from "../../api/hooks/deployments";
import { useTeamMauAccess } from "../../api/hooks/teamMau";
import { useServerStatus, useServerStatusAvailability } from "../../api/hooks/serverStatus";
import {
  PATCH_DOCS_SITE_URL,
  PRODUCT_NAME,
  SOURCE_REPO_URL,
} from "../../branding";
import { useTeamRole } from "../../rbac/useTeamRole";
import { paletteShortcutLabel } from "../palette/commands";
import { PatchBrand } from "../brand/PatchBrand";
import { KBD } from "../ui/kbd";
import { Skeleton } from "../ui/Skeleton";

// nav-item is split base + state under the no-merge contract: the idle/active
// skins swap wholesale (background, color, and the svg opacity/tint), so each
// state carries its own `[&_svg]:opacity-*` and the base carries none. `hover`
// lives ONLY in the idle state — legacy `.nav-item.active` beat `:hover` by
// source order, so active items must not gain a hover: background/color that
// would win under co-application. `nav-active-bar` anchors the ::before
// indicator (keep-list); active links add `is-active` to light it. Labels are
// <span>s — collapsed hides them (legacy `.app.collapsed .nav-item span`); no
// .badge is rendered here so its legacy margin/hide rules drop with the rule.
const NAV_ITEM =
  "nav-active-bar relative flex items-center gap-3 whitespace-nowrap rounded-[10px] py-[9px] pl-3 pr-[9px] text-[15px] font-medium [transition:.15s] [&_svg]:size-[18px] [&_svg]:flex-none group-data-collapsed/app:justify-center group-data-collapsed/app:p-2.5 group-data-collapsed/app:[&_span]:hidden";

const NAV_ITEM_IDLE =
  "text-sb-text hover:bg-surface-2 hover:text-fg [&_svg]:opacity-100";

// The palette opens a dialog rather than navigating, so it reads as a search
// field instead of a nav item; collapsed drops the label and the keycap.
const SEARCH_TRIGGER =
  "flex w-full items-center gap-3 whitespace-nowrap rounded-md border border-sb-border bg-surface-2 px-[9px] py-[9px] text-[15px] font-medium text-sb-text [transition:.15s] hover:border-border-strong hover:bg-surface-3 hover:text-fg [&_svg]:size-[18px] [&_svg]:flex-none group-data-collapsed/app:justify-center group-data-collapsed/app:p-2.5 group-data-collapsed/app:[&_span]:hidden group-data-collapsed/app:[&_kbd]:hidden";

const NAV_ITEM_ACTIVE =
  "is-active bg-nav-active text-white shadow-xs [&_svg]:text-white [&_svg]:opacity-100";

export interface SidebarProps {
  /** Active team id (route param or last-team fallback); null hides team nav. */
  teamId: string | null;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** Opens the ⌘K command palette; AppShell owns the dialog state. */
  onOpenPalette?: () => void;
}

export function Sidebar(props: SidebarProps) {
  // Height fills the shell grid, which is already viewport minus the
  // evaluation banner (--eval-banner-h is 0px outside local evaluation).
  return (
    <aside className="sb-art flex h-full flex-col overflow-hidden border-r border-sb-border bg-sb-bg text-sb-text max-shell:hidden">
      <SidebarBody {...props} />
    </aside>
  );
}

export interface SidebarBodyProps {
  teamId: string | null;
  collapsed: boolean;
  /** Omitted in the mobile drawer (no collapse control there). */
  onToggleCollapsed?: () => void;
  /** Called after any in-app navigation — the mobile drawer closes itself. */
  onNavigate?: () => void;
  /** Opens the ⌘K command palette; the trigger is omitted when absent. */
  onOpenPalette?: () => void;
}

/**
 * Sidebar contents (brand, nav, footer), shared verbatim by the
 * desktop `<aside>` and the sub-760px MobileNavDrawer. The drawer renders this
 * with no collapse control and an `onNavigate` that closes the drawer on a link
 * tap; the `group-data-collapsed/app:` variants stay inert there (no collapsed
 * ancestor), so it always renders expanded.
 */
export function SidebarBody({
  teamId,
  collapsed,
  onToggleCollapsed,
  onNavigate,
  onOpenPalette,
}: SidebarBodyProps) {
  return (
    <>
      <Link
        className="mb-2 flex items-center border-b border-sb-border px-[33px] pb-4 pt-5 group-data-collapsed/app:justify-center group-data-collapsed/app:px-2.5"
        to={teamId === null ? "/" : `/teams/${teamId}`}
        aria-label={PRODUCT_NAME}
        onClick={onNavigate}
      >
        <PatchBrand
          decorative
          className="h-7 w-auto group-data-collapsed/app:hidden"
        />
        <PatchBrand
          variant="mark"
          decorative
          className="hidden size-7 group-data-collapsed/app:block"
        />
      </Link>
      {onOpenPalette !== undefined && (
        <div className="px-3 pb-1 pt-1">
          <div className="px-3">
            <button
              type="button"
              className={SEARCH_TRIGGER}
              onClick={onOpenPalette}
              // The label and keycap are hidden while collapsed and the glyph
              // is decorative, so the name has to live on the button itself.
              aria-label="Search commands"
              aria-haspopup="dialog"
              aria-keyshortcuts="Meta+K Control+K"
            >
              <NavIcon>
                <circle cx="11" cy="11" r="7" />
                <line x1="16.5" y1="16.5" x2="21" y2="21" />
              </NavIcon>
              <span>Search</span>
              <kbd className={`${KBD} ml-auto`}>{paletteShortcutLabel()}</kbd>
            </button>
          </div>
        </div>
      )}
      {teamId !== null ? (
        <TeamNav teamId={teamId} onNavigate={onNavigate} />
      ) : (
        <div className="flex-1" />
      )}
      <SidebarFoot teamId={teamId} onNavigate={onNavigate} />
      {onToggleCollapsed !== undefined && (
        <button
          type="button"
          className="mx-3 mb-3 flex items-center justify-center gap-2 rounded-sm border border-sb-border bg-surface-2 p-[7px] text-[13px] text-sb-text [transition:.15s] hover:bg-surface-3 hover:text-fg [&_svg]:size-4 [&_svg]:[transition:.2s] group-data-collapsed/app:[&_svg]:rotate-180 group-data-collapsed/app:[&_span]:hidden"
          onClick={onToggleCollapsed}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          <NavIcon>
            <polyline points="11 17 6 12 11 7" />
            <polyline points="18 17 13 12 18 7" />
          </NavIcon>
          <span>Collapse</span>
        </button>
      )}
    </>
  );
}

// --- Team-scoped navigation (separate component so hooks stay unconditional)

interface TeamNavItem {
  key: string;
  label: string;
  /** Path segment under `/teams/:teamId`. */
  segment: string;
  icon: ReactElement;
}

const CONNECTORS_NAV_ITEM: TeamNavItem = {
  key: "connectors",
  label: "Connectors",
  segment: "connectors",
  icon: (
    <NavIcon>
      <path d="M12 22v-5" />
      <path d="M9 8V2" />
      <path d="M15 8V2" />
      <path d="M18 8v5a6 6 0 0 1-12 0V8Z" />
    </NavIcon>
  ),
};

const MEMBERS_NAV_ITEM: TeamNavItem = {
  key: "members",
  label: "Members",
  segment: "members",
  icon: (
    <NavIcon>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </NavIcon>
  ),
};

function TeamNav({
  teamId,
  onNavigate,
}: {
  teamId: string;
  onNavigate?: () => void;
}) {
  const { pathname } = useLocation();
  const { appId } = useParams();
  const appsQuery = useApps(teamId);
  const appsPath = `/teams/${teamId}/apps`;
  // Nested deployments only for the app currently in the apps tree, not for
  // leftover :appId params on other sections.
  const inAppsTree =
    appId !== undefined &&
    (pathname === `${appsPath}/${appId}` ||
      pathname.startsWith(`${appsPath}/${appId}/`));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-1 pt-1">
      <nav className="flex flex-col gap-[2px] px-3" aria-label="Apps">
        <NavLink
          to={appsPath}
          end
          className={({ isActive }) =>
            `${NAV_ITEM} ${isActive ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE}`
          }
          onClick={onNavigate}
        >
          <NavIcon>
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
          </NavIcon>
          <span>Apps</span>
        </NavLink>
        {appsQuery.isPending ? (
          <div className="px-[9px] py-1" role="status" aria-label="Loading apps">
            <Skeleton width="80%" variant="text" />
            <Skeleton width="65%" variant="text" />
            <Skeleton width="72%" variant="text" />
          </div>
        ) : appsQuery.isError ? (
          <button
            type="button"
            className={`${NAV_ITEM} ${NAV_ITEM_IDLE} text-[13px]`}
            onClick={() => {
              void appsQuery.refetch();
            }}
          >
            <span>Retry loading apps</span>
          </button>
        ) : appsQuery.data.length === 0 ? (
          <p className="px-[9px] py-2 text-[12.5px] text-sb-text group-data-collapsed/app:hidden">
            No apps yet
          </p>
        ) : (
          appsQuery.data.map((app) => {
            const appPath = `${appsPath}/${app.id}`;
            const onAppPage = pathname === appPath;
            const inThisApp =
              onAppPage || pathname.startsWith(`${appPath}/`);
            return (
              <div key={app.id}>
                <Link
                  to={appPath}
                  title={app.name}
                  className={`${NAV_ITEM} ${onAppPage ? NAV_ITEM_ACTIVE : inThisApp ? `${NAV_ITEM_IDLE} text-fg` : NAV_ITEM_IDLE}`}
                  aria-current={onAppPage ? "page" : undefined}
                  onClick={onNavigate}
                >
                  <div
                    className="hidden w-4 text-center text-[12px] font-semibold group-data-collapsed/app:block"
                    aria-hidden="true"
                  >
                    {app.name.charAt(0)}
                  </div>
                  <span className="min-w-0 truncate">{app.name}</span>
                </Link>
                {inAppsTree && app.id === appId ? (
                  <AppDeployments
                    appId={app.id}
                    appPath={appPath}
                    pathname={pathname}
                    onNavigate={onNavigate}
                  />
                ) : null}
              </div>
            );
          })
        )}
      </nav>
    </div>
  );
}

const DEP_NAV_ITEM =
  "nav-active-bar relative flex items-center gap-2 whitespace-nowrap rounded-[8px] py-[6px] pl-3 pr-2 text-[14px] font-medium [transition:.15s]";

function AppDeployments({
  appId,
  appPath,
  pathname,
  onNavigate,
}: {
  appId: string;
  appPath: string;
  pathname: string;
  onNavigate?: () => void;
}) {
  const deploymentsQuery = useDeployments(appId);

  if (deploymentsQuery.isPending) {
    return (
      <div
        className="ml-3 mt-0.5 flex flex-col gap-[2px] border-l border-sb-border pl-2 group-data-collapsed/app:hidden"
        role="status"
        aria-label="Loading deployments"
      >
        <Skeleton width="70%" variant="text" />
        <Skeleton width="55%" variant="text" />
      </div>
    );
  }

  if (deploymentsQuery.isError) {
    return (
      <button
        type="button"
        className={`${DEP_NAV_ITEM} ${NAV_ITEM_IDLE} ml-3 mt-0.5 border-l border-sb-border pl-2 group-data-collapsed/app:hidden`}
        onClick={() => {
          void deploymentsQuery.refetch();
        }}
      >
        Retry deployments
      </button>
    );
  }

  if (deploymentsQuery.data.length === 0) {
    return null;
  }

  return (
    <div
      className="ml-3 mt-0.5 flex flex-col gap-[2px] border-l border-sb-border pl-2 group-data-collapsed/app:hidden"
      aria-label="Deployments"
    >
      {deploymentsQuery.data.map((deployment) => {
        const depPath = `${appPath}/deployments/${deployment.id}`;
        const isActive =
          pathname === depPath || pathname.startsWith(`${depPath}/`);
        return (
          <Link
            key={deployment.id}
            to={depPath}
            title={deployment.name}
            className={`${DEP_NAV_ITEM} ${isActive ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE}`}
            aria-current={isActive ? "page" : undefined}
            onClick={onNavigate}
          >
            <span className="min-w-0 truncate">{deployment.name}</span>
          </Link>
        );
      })}
    </div>
  );
}

function SidebarFoot({
  teamId,
  onNavigate,
}: {
  teamId: string | null;
  onNavigate?: () => void;
}) {
  return (
    <div className="border-t border-sb-border px-3 pb-1 pt-3">
      <nav className="flex flex-col gap-[2px] px-3" aria-label="More">
        <ProfileNavLink onNavigate={onNavigate} />
        <StatusNavLink onNavigate={onNavigate} />
        <TeamMauNavLink onNavigate={onNavigate} />
        {teamId !== null ? (
          <MembersNavLink teamId={teamId} onNavigate={onNavigate} />
        ) : null}
        {teamId !== null ? (
          <ConnectorsNavLink teamId={teamId} onNavigate={onNavigate} />
        ) : null}
        <a
          href={PATCH_DOCS_SITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          title="Docs"
          className={`${NAV_ITEM} ${NAV_ITEM_IDLE}`}
          onClick={onNavigate}
        >
          <DocsNavIcon />
          <span>Docs</span>
        </a>
        <a
          href={SOURCE_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          title="Star on GitHub"
          className={`${NAV_ITEM} ${NAV_ITEM_IDLE}`}
          onClick={onNavigate}
        >
          <StarNavIcon />
          <span>Star on GitHub</span>
        </a>
      </nav>
    </div>
  );
}

function ProfileNavLink({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const isActive =
    pathname === "/account/profile" || pathname === "/account/tokens";

  return (
    <Link
      to="/account/profile"
      className={`${NAV_ITEM} ${isActive ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE}`}
      aria-current={isActive ? "page" : undefined}
      onClick={onNavigate}
    >
      <NavIcon>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21v-1a6 6 0 0 1 12 0v1" />
      </NavIcon>
      <span>Profile</span>
    </Link>
  );
}

function StatusNavLink({ onNavigate }: { onNavigate?: () => void }) {
  // HIDDEN, not disabled, until the server says the page exists: a
  // deployment without a status handler answers 501 and never shows it; the
  // entry appears once the server answers anything else.
  const availability = useServerStatusAvailability();
  if (availability !== "available") {
    return null;
  }

  return (
    <NavLink
      to="/account/server"
      className={({ isActive }) =>
        `${NAV_ITEM} ${isActive ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE}`
      }
      onClick={onNavigate}
    >
      <NavIcon>
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <path d="M6 21h12M12 17v4" />
      </NavIcon>
      <span>Status</span>
    </NavLink>
  );
}

function TeamMauNavLink({ onNavigate }: { onNavigate?: () => void }) {
  const status = useServerStatus({ staleTime: 5 * 60_000 });
  const access = useTeamMauAccess(status.data?.topology.hosting === "managed");
  if (!access.isSuccess) {
    return null;
  }

  return (
    <NavLink
      to="/account/team-usage"
      className={({ isActive }) =>
        `${NAV_ITEM} ${isActive ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE}`
      }
      onClick={onNavigate}
    >
      <NavIcon><path d="M4 20V12m8 8V4m8 16v-6" /></NavIcon>
      <span>Team usage</span>
    </NavLink>
  );
}

function MembersNavLink({
  teamId,
  onNavigate,
}: {
  teamId: string;
  onNavigate?: () => void;
}) {
  const { can } = useTeamRole(teamId);
  if (!can("iam.manage")) {
    return null;
  }

  return (
    <SidebarNavLink
      teamId={teamId}
      item={MEMBERS_NAV_ITEM}
      onNavigate={onNavigate}
    />
  );
}

/** Hidden from members with neither `webhook.manage` nor `slack.manage`, like Members without `iam.manage`. */
function ConnectorsNavLink({
  teamId,
  onNavigate,
}: {
  teamId: string;
  onNavigate?: () => void;
}) {
  const { can } = useTeamRole(teamId);
  if (!can("webhook.manage") && !can("slack.manage")) {
    return null;
  }

  return (
    <SidebarNavLink
      teamId={teamId}
      item={CONNECTORS_NAV_ITEM}
      onNavigate={onNavigate}
    />
  );
}

function SidebarNavLink({
  teamId,
  item,
  onNavigate,
}: {
  teamId: string;
  item: TeamNavItem;
  onNavigate?: () => void;
}) {
  return (
    <NavLink
      to={`/teams/${teamId}/${item.segment}`}
      className={({ isActive }) =>
        `${NAV_ITEM} ${isActive ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE}`
      }
      onClick={onNavigate}
    >
      {item.icon}
      <span>{item.label}</span>
    </NavLink>
  );
}

// --- Ported icon set (lucide-style strokes) --------------------------------

function NavIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function DocsNavIcon() {
  return (
    <NavIcon>
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </NavIcon>
  );
}

function StarNavIcon() {
  return (
    <NavIcon>
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </NavIcon>
  );
}
