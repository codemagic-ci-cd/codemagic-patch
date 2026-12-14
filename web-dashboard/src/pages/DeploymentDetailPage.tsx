// Deployment detail screen. The
// deployment record is selected from `useDeployments(appId)` — note:
// there is NO single-deployment GET — so an unknown `:depId` renders a
// synthetic `not-found` problem through ErrorState plus a breadcrumb-up link
// back to the app. Three independent regions (loading skeletons are
// per-region): header (deployments list), the overview card
// (`useDeploymentTimeseries` with a shared range — in-range totals plus the
// adoption chart; a failure degrades to this card's retry without touching
// the table), and the release history table
// (`useReleases` infinite query with poll while a newest-head row is still
// uploaded/processing, newest-first offset pages; "Load more" =
// fetchNextPage, exhaustion computed from `pagination.total` by the hook's
// getNextPageParam → hasNextPage). One page-level Binary version filter
// narrows both the overview card and the history table; the monthly active
// devices card between them runs its own query and ignores it. Actions are gated by
// role (`useTeamRole.can("release.deploy")`; denied → disabled + "Requires
// developer" tip per the RBAC matrix) × release status via model/release.ts
// (canDisable/canEnable/canPatchRollout; promote = any published; the header
// Rollback uses the server preview). The app
// record also carries the framework that words every release-publishing hint
// on this screen. Release
// `status` (StatusChip) renders in the history table; worker job status is
// omitted from this table (see release detail for job state). Lifecycle modals: every
// action funnels into the shared useReleaseActions coordinator's
// `openAction(type, release)`, which mounts RolloutModal / StatusModal /
// PromoteModal / RollbackModal. Empty history → New release CTA (CLI or bundle
// upload via NewReleaseModal).

import { useQueryClient } from "@tanstack/react-query";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useParams } from "react-router";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
} from "react";

import { useApp } from "../api/hooks/apps";
import { useDeployments } from "../api/hooks/deployments";
import { binaryVersionKeys, useReleases } from "../api/hooks/releases";
import { useApiServerUrl, useSdkConfig } from "../api/hooks/sdkConfig";
import { apiServerUrl } from "../lib/cliSnippet";
import { useUserLabel } from "../api/hooks/userLabels";
import { HttpProblemError } from "../api/problem";
import {
  BinaryVersionSelect,
  useBinaryVersionFilter,
} from "../components/ui/BinaryVersionSelect";
import { Copyable } from "../components/ui/Copyable";
import { EmptyState } from "../components/ui/EmptyState";
import { useTimeseriesRange } from "../components/ui/TimeseriesRangeSelector";
import { binaryVersionFilterLabel } from "../model/binaryVersionFilter";
import { ErrorState } from "../components/ui/ErrorState";
import { RolloutBar } from "../components/ui/RolloutBar";
import { Skeleton } from "../components/ui/Skeleton";
import { StatusChip } from "../components/ui/StatusChip";
import {
  canDisable,
  canEnable,
  canPatchRollout,
} from "../model/release";
import {
  DEFAULT_FRAMEWORK,
  offersBinaryVersionRegistry,
  offersBundleUpload,
  sdkConfigKeyNames,
} from "../model/framework";
import { TeamAccessErrorNotice } from "../rbac/TeamAccessErrorNotice";
import { useTeamRole } from "../rbac/useTeamRole";
import { AutoDisableSettings } from "./deployment/AutoDisableSettings";
import { ProtectedSetting } from "./deployment/ProtectedSetting";
import { BinaryVersionsCard } from "./deployment/BinaryVersionsCard";
import { MonthlyActiveDevicesCard } from "./deployment/MonthlyActiveDevicesCard";
import { OverviewCard } from "./deployment/OverviewCard";
import { NewReleaseModal } from "./release/modals/NewReleaseModal";
import {
  ReleaseHistoryTableHead,
  ReleaseNoteText,
  releaseHistoryCol,
} from "./release/releaseHistoryTable";
import { useReleaseActions } from "./release/modals/useReleaseActions";
import type { ReleaseListItem } from "../api/types";
import type { Deployment } from "../model/deployment";
import type { Release } from "../model/release";
import {
  formatDate,
  formatRelativeTime,
} from "../model/format";
import { buttonVariants } from "../components/ui/Button";
import { CELL_MAIN, CELL_SUB } from "../components/ui/cell";
import { CHIP, CHIP_TONE } from "../components/ui/chip";
import { GroupedCount } from "../components/ui/GroupedCount";
import { PIN, PIN_TONE } from "../components/ui/pin";
import {
  TBL,
  TBL_NARROW_HIDE,
  TBL_TR,
  TBL_WRAP,
} from "../components/ui/table";
import { clickableRowProps } from "../components/ui/clickableRow";
import {
  KEBAB,
  KEBAB_BTN,
  MENU_ITEM,
  MENU_ITEM_TONE,
  MENU_SEP,
} from "../components/ui/menu";
import { DropdownPanel } from "../components/ui/DropdownPanel";
import { CARD, CARD_HEAD, CARD_HEAD_RIGHT } from "../components/ui/card";
import { PAGE_TITLE } from "../components/ui/typography";

/**
 * Lifecycle actions this screen can trigger. `release` is the target row for
 * the four row actions and null for the deployment-level rollback.
 */
export type DeploymentReleaseAction =
  | "patch-rollout"
  | "promote"
  | "disable"
  | "enable"
  | "rollback";

// ---------------------------------------------------------------------------

export function DeploymentDetailPage() {
  const { teamId = "", appId = "", depId = "" } = useParams();
  const deploymentsQuery = useDeployments(appId);

  if (deploymentsQuery.isPending) {
    return <DeploymentDetailSkeleton />;
  }

  if (deploymentsQuery.isError) {
    return (
      <div className="rounded-lg border border-border bg-surface shadow-sm">
        <ErrorState
          error={deploymentsQuery.error}
          onRetry={() => {
            void deploymentsQuery.refetch();
          }}
        />
      </div>
    );
  }

  const deployment = deploymentsQuery.data.find(
    (candidate) => candidate.id === depId,
  );

  if (deployment === undefined) {
    // No single-deployment GET exists, so an unknown id never yields
    // a server 404 — synthesize the `not-found` catalog row and offer the
    // breadcrumb-up path (that copy is non-retryable, hence the manual link).
    return (
      <div className="rounded-lg border border-border bg-surface shadow-sm">
        <ErrorState error={deploymentNotFoundError()} />
        <div className="flex justify-center pb-[26px]">
          <Link className={buttonVariants({ intent: "ghost" })} to={`/teams/${teamId}/apps/${appId}`}>
            <BackIcon /> Back to app
          </Link>
        </div>
      </div>
    );
  }

  // Keyed so per-deployment region state resets when :depId changes in place.
  return (
    <DeploymentDetail
      key={deployment.id}
      teamId={teamId}
      appId={appId}
      deployment={deployment}
    />
  );
}

function emptyHistoryDescription(framework: string): string {
  return offersBundleUpload(framework)
    ? "Publish your first update via the CLI or by uploading a pre-built .cmpatch bundle."
    : "Publish your first update with the CLI.";
}

function deploymentNotFoundError(): HttpProblemError {
  return new HttpProblemError(
    {
      type: "https://codemagic.io/patch/errors/not-found",
      title: "Deployment not found",
      detail:
        "This deployment isn't in this app — it may have been deleted, or you may not have access.",
      status: 404,
    },
    404,
  );
}

// ---------------------------------------------------------------------------
// Detail body (mounted only with a resolved deployment record)
// ---------------------------------------------------------------------------

function DeploymentDetail({
  teamId,
  appId,
  deployment,
}: {
  teamId: string;
  appId: string;
  deployment: Deployment;
}) {
  const queryClient = useQueryClient();
  const { can, resolved: roleResolved } = useTeamRole(teamId, appId);
  // Resolves release authors (createdBy, an opaque user id) to member names
  // where the role bindings are readable; falls back to a shortened id.
  const resolveUser = useUserLabel(teamId);
  const serverUrl = useApiServerUrl();
  // App record feeds the New release wizard (name for the CLI command,
  // code-signing requirement for upload hints) — usually a cache hit from the
  // app detail screen; a failure degrades to the id without erroring the page.
  const appQuery = useApp(appId);
  const binaryVersionFilter = useBinaryVersionFilter(deployment.id);
  const { filter, setFilter } = binaryVersionFilter;
  const timeseriesRange = useTimeseriesRange(deployment.id, binaryVersionFilter);
  // Poll the visible history while a newest-row status is still
  // uploaded/processing so Processing → Published does not need a manual
  // refresh. The unfiltered twin below stays poll-off (same cache when the
  // filter is clear; TanStack keeps the shortest observer interval).
  const releasesQuery = useReleases(deployment.id, {
    binaryVersion: filter,
    includeMetrics: true,
    poll: true,
  });
  // Rollback gating and the New release suggestion are deployment-wide, so
  // they read the unfiltered history (the same query while no filter is set).
  const allReleasesQuery = useReleases(deployment.id, { includeMetrics: true });
  const versions = timeseriesRange.timeseriesQuery.data?.binaryVersions ?? [];

  const canDeploy = can("release.deploy");
  const canManage = can("app.manage");
  // Tooltip only once the server answered (no misleading hint mid-load or
  // after a failed access read);
  // every action here is `release.deploy` → developer+ (RBAC matrix).
  const deployTip = !canDeploy && roleResolved ? "Requires developer" : undefined;
  const manageTip = !canManage && roleResolved ? "Requires admin" : undefined;

  // Wired: the lifecycle modals (RolloutModal / StatusModal /
  // PromoteModal / RollbackModal) mount via the shared useReleaseActions
  // coordinator — `openAction` is the single swap-in for the old no-op;
  // `release` is null for the deployment-level rollback.
  const { openAction, modals } = useReleaseActions({
    teamId,
    appId,
    deploymentId: deployment.id,
    deploymentName: deployment.name,
  });
  const [newReleaseOpen, setNewReleaseOpen] = useState(false);

  const pages = releasesQuery.data?.pages;
  const rows = useMemo(
    () => pages?.flatMap((page) => page.releases) ?? [],
    [pages],
  );
  const prevInFlightReleaseIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const nextInFlight = new Set<string>();
    const settled = new Set<string>();
    for (const item of rows) {
      if (
        item.release.status === "uploaded" ||
        item.release.status === "processing"
      ) {
        nextInFlight.add(item.release.id);
      } else if (prevInFlightReleaseIdsRef.current.has(item.release.id)) {
        settled.add(item.release.id);
      }
    }
    prevInFlightReleaseIdsRef.current = nextInFlight;
    if (settled.size > 0) {
      void queryClient.invalidateQueries({
        queryKey: binaryVersionKeys.list(deployment.id),
      });
    }
  }, [deployment.id, queryClient, rows]);
  // Freshest known total (every page reports it; the last is newest).
  const total = pages?.[pages.length - 1]?.pagination.total;

  const allRows =
    allReleasesQuery.data?.pages.flatMap((page) => page.releases) ?? [];
  const appName = appQuery.data?.name ?? appId;
  // Until the app record lands, guidance reads as React Native — the framework
  // every app had before the field existed.
  const framework = appQuery.data?.framework ?? DEFAULT_FRAMEWORK;
  const suggestedTargetBinaryVersion =
    allRows[0]?.release.targetBinaryVersion ?? "";
  const newReleaseButton = (
    <span className="tip max-shell:hidden" data-tip={deployTip}>
      <button
        type="button"
        className={buttonVariants({ intent: "primary" })}
        disabled={!canDeploy}
        onClick={() => setNewReleaseOpen(true)}
      >
        <PlusIcon /> New release
      </button>
    </span>
  );

  const releasePath = (releaseId: string) =>
    `/teams/${teamId}/apps/${appId}/deployments/${deployment.id}/releases/${releaseId}`;

  let body: ReactNode;
  const isEmpty = releasesQuery.isSuccess && rows.length === 0;
  if (releasesQuery.isPending) {
    body = <ReleaseTableSkeleton />;
  } else if (releasesQuery.isError) {
    body = (
      <ErrorState
        error={releasesQuery.error}
        onRetry={() => {
          void releasesQuery.refetch();
        }}
      />
    );
  } else if (isEmpty && filter !== null) {
    body = (
      <EmptyState
        icon={<ActivityIcon />}
        title={`No releases for ${binaryVersionFilterLabel(filter)}`}
        action={
          <button
            type="button"
            className={buttonVariants({ intent: "ghost" })}
            onClick={() => setFilter(null)}
          >
            Show all versions
          </button>
        }
      />
    );
  } else if (isEmpty) {
    body = (
      <EmptyState
        icon={<ActivityIcon />}
        title="No releases yet"
        description={emptyHistoryDescription(framework)}
        action={newReleaseButton}
      />
    );
  } else {
    body = (
      <>
        <div className={TBL_WRAP}>
          <table className={TBL}>
            <thead>
              <ReleaseHistoryTableHead />
            </thead>
            <tbody>
              {rows.map((item) => (
                <ReleaseRow
                  key={item.release.id}
                  item={item}
                  releasePath={releasePath(item.release.id)}
                  canDeploy={canDeploy}
                  deployTip={deployTip}
                  onAction={openAction}
                  resolveUser={resolveUser}
                />
              ))}
            </tbody>
          </table>
        </div>
        {releasesQuery.hasNextPage ? (
          <div className="flex justify-center p-[18px]">
            <button
              type="button"
              className={buttonVariants({ intent: "ghost", size: "sm" })}
              disabled={releasesQuery.isFetchingNextPage}
              aria-busy={releasesQuery.isFetchingNextPage || undefined}
              onClick={() => {
                void releasesQuery.fetchNextPage();
              }}
            >
              {releasesQuery.isFetchingNextPage ? (
                <span className="spinner sm" aria-hidden="true" />
              ) : (
                <RefreshIcon />
              )}{" "}
              Load more
              {total !== undefined ? ` (showing ${rows.length} of ${total})` : ""}
            </button>
          </div>
        ) : null}
      </>
    );
  }

  const historyCard = (
    <div className={CARD}>
      <div className={CARD_HEAD}>
        <h3>Release history</h3>
        {total !== undefined ? (
          <div className={CARD_HEAD_RIGHT}>
            <span className="text-fg-3 text-[12.5px]">
              {total} {total === 1 ? "release" : "releases"}
              {filter === null ? null : ` · ${binaryVersionFilterLabel(filter)}`}
            </span>
          </div>
        ) : null}
      </div>
      {body}
    </div>
  );

  return (
    <>
      <TeamAccessErrorNotice teamId={teamId} />
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className={`${PAGE_TITLE} m-0`}>
            {deployment.name}
          </h1>
          <div className="max-shell:hidden flex flex-wrap items-center gap-2">
            <DeploymentSdkDetails
              deploymentKey={deployment.deploymentKey}
              deploymentName={deployment.name}
              framework={framework}
            />
            <AutoDisableSettings
              canManage={canManage}
              deployment={deployment}
              manageTip={manageTip}
            />
            <ProtectedSetting
              canManage={canManage}
              deployment={deployment}
              manageTip={manageTip}
            />
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2.5 max-shell:hidden">
          {newReleaseButton}
          <span className="tip" data-tip={deployTip}>
            <button
              type="button"
              className={buttonVariants({ intent: "ghost" })}
              disabled={!canDeploy}
              onClick={() => openAction("rollback", null)}
            >
              <RollbackIcon /> Rollback
            </button>
          </span>
        </div>
      </div>

      {versions.length > 0 ? (
        <div className="mb-[14px] flex items-center">
          <BinaryVersionSelect
            onChange={setFilter}
            value={filter}
            versions={versions}
          />
        </div>
      ) : null}

      <OverviewCard range={timeseriesRange} />

      {/* Counts the whole deployment: the Binary version menu above does not
          filter it. Renders nothing on a server that does not offer the
          figure, and the history then follows the overview card directly. */}
      <MonthlyActiveDevicesCard deploymentId={deployment.id} />

      {historyCard}

      {appQuery.data !== undefined &&
      offersBinaryVersionRegistry(appQuery.data.framework) ? (
        <BinaryVersionsCard
          canDeploy={canDeploy}
          deploymentId={deployment.id}
          deployTip={deployTip}
          framework={appQuery.data.framework}
          releasePath={releasePath}
          resolveUser={resolveUser}
          serverUrl={serverUrl}
        />
      ) : null}

      {modals}
      <NewReleaseModal
        open={newReleaseOpen}
        deploymentId={deployment.id}
        deploymentName={deployment.name}
        framework={framework}
        serverUrl={serverUrl}
        appName={appName}
        suggestedTargetBinaryVersion={suggestedTargetBinaryVersion}
        codeSigningRequired={appQuery.data?.requireCodeSigning === true}
        appPlatform={appQuery.data?.platform ?? null}
        onClose={() => setNewReleaseOpen(false)}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// SDK details disclosure (deployment key + public client origins)
// ---------------------------------------------------------------------------

const DETAILS_PANEL_GAP = 8;
const DETAILS_VIEWPORT_INSET = 8;

function DeploymentSdkDetails({
  deploymentKey,
  deploymentName,
  framework,
}: {
  deploymentKey: string;
  deploymentName: string;
  framework: string;
}) {
  const sdkConfigQuery = useSdkConfig();
  // Each SDK spells these two values its own way; show the names the
  // developer will actually type into their config.
  const keyNames = sdkConfigKeyNames(framework);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    const update = () => {
      const anchor = buttonRef.current;
      if (anchor === null) {
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const panelWidth = panelRef.current?.offsetWidth ?? 420;
      const panelHeight = panelRef.current?.offsetHeight ?? 0;
      let left = rect.left;
      // Keep the panel inside the viewport on the right edge.
      left = Math.min(
        left,
        window.innerWidth - DETAILS_VIEWPORT_INSET - panelWidth,
      );
      left = Math.max(DETAILS_VIEWPORT_INSET, left);
      let top = rect.bottom + DETAILS_PANEL_GAP;
      const roomBelow = window.innerHeight - rect.bottom - DETAILS_PANEL_GAP;
      const roomAbove = rect.top - DETAILS_PANEL_GAP;
      if (panelHeight > roomBelow && roomAbove > roomBelow) {
        top = Math.max(
          DETAILS_VIEWPORT_INSET,
          rect.top - DETAILS_PANEL_GAP - panelHeight,
        );
      }
      setPos({ top, left });
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) {
        return;
      }
      // Panel is portaled to <body>, so treat both the trigger and the panel
      // as "inside" — otherwise a copy click closes before it fires.
      if (
        buttonRef.current?.contains(event.target) !== true &&
        panelRef.current?.contains(event.target) !== true
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const apiUrl = apiServerUrl(sdkConfigQuery.data?.apiUrl);
  const downloadBaseUrl = sdkConfigQuery.data?.downloadBaseUrl;

  const panel =
    open &&
    createPortal(
      <div
        className="z-[80] w-[min(420px,calc(100vw-2rem))] animate-pop rounded-[14px] border border-border bg-surface p-3 shadow-lg"
        id={panelId}
        role="dialog"
        aria-label={`SDK configuration for ${deploymentName}`}
        ref={panelRef}
        style={{
          position: "fixed",
          top: pos?.top ?? 0,
          left: pos?.left ?? DETAILS_VIEWPORT_INSET,
          visibility: pos === null ? "hidden" : "visible",
        }}
      >
        <SdkConfigRow
          label="Deployment key"
          note="SDK config value · not a secret"
        >
          <Copyable
            value={deploymentKey}
            display="masked"
            maskHead={4}
            maskTail={4}
            ariaLabel={`Copy deployment key for ${deploymentName}`}
          />
        </SdkConfigRow>
        <div className={MENU_SEP} />
        <SdkConfigRow label={keyNames.apiUrl}>
          <Copyable
            value={apiUrl}
            display="masked"
            maskHead={14}
            maskTail={8}
            ariaLabel={`Copy ${keyNames.apiUrl}`}
          />
        </SdkConfigRow>
        <div className={MENU_SEP} />
        <SdkConfigRow label={keyNames.downloadBaseUrl}>
          {sdkConfigQuery.isPending ? (
            <Skeleton width={160} variant="text" />
          ) : sdkConfigQuery.isError || downloadBaseUrl === undefined ? (
            <span className="text-[12.5px] font-medium text-fg-3">
              Unavailable
            </span>
          ) : (
            <Copyable
              value={downloadBaseUrl}
              display="masked"
              maskHead={14}
              maskTail={8}
              ariaLabel={`Copy ${keyNames.downloadBaseUrl}`}
            />
          )}
        </SdkConfigRow>
      </div>,
      document.body,
    );

  return (
    <>
      <button
        type="button"
        className={buttonVariants({ intent: "ghost", size: "sm" })}
        ref={buttonRef}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        Details
        <DetailsChevron open={open} />
      </button>
      {panel}
    </>
  );
}

function SdkConfigRow({
  label,
  note,
  children,
}: {
  label: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <div className="px-1 py-1.5">
      <div className="mb-1.5 font-mono text-[12.5px] font-semibold text-fg-2">
        {label}
      </div>
      <div className="min-w-0 overflow-x-auto">{children}</div>
      {note !== undefined ? (
        <div className="mt-1.5 text-[11.5px] leading-snug text-fg-3">{note}</div>
      ) : null}
    </div>
  );
}

function DetailsChevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Release history rows
// ---------------------------------------------------------------------------

function ReleaseRow({
  item,
  releasePath,
  canDeploy,
  deployTip,
  onAction,
  resolveUser,
}: {
  item: ReleaseListItem;
  releasePath: string;
  canDeploy: boolean;
  deployTip: string | undefined;
  onAction: (action: DeploymentReleaseAction, release: Release) => void;
  resolveUser: (userId: string | null) => string | null;
}) {
  const navigate = useNavigate();
  const { release, metrics } = item;

  // Status gating (model/release.ts) decides WHICH actions exist; role
  // gating decides enabled vs disabled-with-tooltip.
  const items: KebabItem[] = [];
  if (canPatchRollout(release)) {
    items.push({
      key: "patch-rollout",
      label: "Increase rollout",
      allowed: canDeploy,
      requiresTip: deployTip,
      onSelect: () => onAction("patch-rollout", release),
    });
  }
  // Promote is offered for ANY published release (destination rollout
  // defaults to 100 and is not inherited — gating is status-only here).
  if (release.status === "published") {
    items.push({
      key: "promote",
      label: "Promote…",
      allowed: canDeploy,
      requiresTip: deployTip,
      onSelect: () => onAction("promote", release),
    });
  }
  if (canDisable(release)) {
    items.push({
      key: "disable",
      label: "Disable",
      allowed: canDeploy,
      requiresTip: deployTip,
      onSelect: () => onAction("disable", release),
    });
  }
  if (canEnable(release)) {
    items.push({
      key: "enable",
      label: "Enable",
      allowed: canDeploy,
      requiresTip: deployTip,
      onSelect: () => onAction("enable", release),
    });
  }

  return (
    <tr
      {...clickableRowProps(TBL_TR, () => {
        void navigate(releasePath);
      })}
    >
      <td className={releaseHistoryCol.td.release}>
        <div className={`${CELL_MAIN} max-shell:min-w-0 max-shell:flex-wrap`}>
          <Link
            className="font-semibold max-shell:min-w-0 max-shell:truncate"
            to={releasePath}
          >
            {release.releaseLabel}
          </Link>{" "}
          {release.isMandatory ? (
            <span className={`${PIN} ${PIN_TONE.mandatory} max-shell:whitespace-nowrap max-shell:px-1 max-shell:[&_svg]:hidden`}>
              <AlertIcon />
              Mandatory
            </span>
          ) : null}{" "}
          {/* fontSize:10 OVERRIDES CHIP's text-[11.5px]; conflicting utilities
              cannot co-apply, so the override stays inline. */}
          {release.rollbackOf !== null ? (
            <span className={`${CHIP} ${CHIP_TONE.neutral}`} style={{ fontSize: 10 }}>
              rollback
            </span>
          ) : null}
        </div>
        <div className={CELL_SUB} title={release.createdBy ?? undefined}>
          {release.createdBy !== null ? (
            <>
              by{" "}
              {resolveUser(release.createdBy) ?? shortId(release.createdBy)} ·{" "}
            </>
          ) : null}
          {/* Relative time for at-a-glance recency; absolute date on
              hover via the <time> title. */}
          <time
            dateTime={release.createdAt}
            title={formatDate(release.createdAt)}
          >
            {formatRelativeTime(release.createdAt)}
          </time>
        </div>
      </td>
      <td className={releaseHistoryCol.td.note}>
        {release.releaseNotes === null || release.releaseNotes.trim() === "" ? (
          <span className="text-fg-3">—</span>
        ) : (
          <ReleaseNoteText text={release.releaseNotes} />
        )}
      </td>
      <td className={`${releaseHistoryCol.td.data} max-shell:font-sans`}>
        <StatusChip status={release.status} />
      </td>
      <td className={`${releaseHistoryCol.td.data} ${TBL_NARROW_HIDE}`}>
        <RolloutBar
          percentage={release.rolloutPercentage}
          ariaLabel={`Rollout for ${release.releaseLabel}`}
          compact
        />
      </td>
      <td className={`${releaseHistoryCol.td.data} ${TBL_NARROW_HIDE}`}>
        {release.targetBinaryVersion}
      </td>
      <td className={`${releaseHistoryCol.td.data} ${TBL_NARROW_HIDE}`}>
        {metrics === undefined ? (
          <span className="text-fg-3">—</span>
        ) : (
          <GroupedCount value={metrics.downloaded} />
        )}
      </td>
      <td className={releaseHistoryCol.td.data}>
        {metrics === undefined ? (
          <span className="text-fg-3">—</span>
        ) : (
          <GroupedCount value={metrics.success} />
        )}
      </td>
      <td className={releaseHistoryCol.td.data}>
        {metrics === undefined ? (
          <span className="text-fg-3">—</span>
        ) : (
          <GroupedCount value={metrics.failed} />
        )}
      </td>
      <td className={releaseHistoryCol.td.actions}>
        {items.length === 0 ? null : (
          <RowKebab releaseLabel={release.releaseLabel} items={items} />
        )}
      </td>
    </tr>
  );
}

function shortId(id: string): string {
  return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}

// --- Row kebab menu (DeploymentTable's pattern, local per house convention) --

interface KebabItem {
  key: string;
  label: string;
  danger?: boolean;
  separatorBefore?: boolean;
  allowed: boolean;
  /** "Requires {role}" tooltip shown on the disabled item (undefined hides it). */
  requiresTip: string | undefined;
  onSelect: () => void;
}

/**
 * The `.kebab` dropdown with the AccountMenu keyboard contract: outside
 * pointerdown closes, Esc closes + refocuses the trigger, first item focused
 * on open, ArrowUp/Down cycle. Denied items stay focusable (`aria-disabled` +
 * tooltip) per the disable-with-tooltip discoverability convention.
 */
function RowKebab({
  releaseLabel,
  items,
}: {
  releaseLabel: string;
  items: KebabItem[];
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      // The panel is portaled out of `rootRef`, so it must be treated as
      // "inside" too — otherwise a pointerdown on a menu item closes the menu
      // before its click fires.
      if (
        event.target instanceof Node &&
        rootRef.current?.contains(event.target) !== true &&
        menuRef.current?.contains(event.target) !== true
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      menuRef.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus();
    }
  }, [open]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      return;
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveMenuItemFocus(menuRef.current, event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusMenuItemEdge(menuRef.current, event.key === "Home" ? "first" : "last");
    }
  };

  return (
    <div className={KEBAB} ref={rootRef} onKeyDown={handleKeyDown}>
      <button
        type="button"
        className={KEBAB_BTN}
        ref={buttonRef}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Actions for ${releaseLabel}`}
        onClick={() => setOpen((value) => !value)}
      >
        <IconSvg>
          <circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none" />
        </IconSvg>
      </button>
      <DropdownPanel
        open={open}
        anchorRef={buttonRef}
        menuRef={menuRef}
        menuId={menuId}
        label={`${releaseLabel} actions`}
      >
        {items.map((item) => (
          <Fragment key={item.key}>
            {item.separatorBefore === true ? (
              <div className={MENU_SEP} />
            ) : null}
            <button
              type="button"
              role="menuitem"
              className={`${MENU_ITEM} ${
                item.danger === true
                  ? MENU_ITEM_TONE.danger
                  : MENU_ITEM_TONE.default
              }${item.allowed ? "" : " tip"}`}
              aria-disabled={item.allowed ? undefined : true}
              data-tip={item.allowed ? undefined : item.requiresTip}
              style={
                item.allowed
                  ? undefined
                  : { opacity: 0.55, cursor: "not-allowed" }
              }
              onClick={() => {
                if (!item.allowed) {
                  return;
                }
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          </Fragment>
        ))}
      </DropdownPanel>
    </div>
  );
}

/** ArrowUp/Down focus cycling among the menu's items (wraps). */
function moveMenuItemFocus(menu: HTMLElement | null, delta: number): void {
  if (menu === null) {
    return;
  }
  const items = Array.from(
    menu.querySelectorAll<HTMLElement>("[role='menuitem']"),
  );
  if (items.length === 0) {
    return;
  }
  const index = items.findIndex((item) => item === document.activeElement);
  const nextIndex =
    index === -1
      ? delta > 0
        ? 0
        : items.length - 1
      : (index + delta + items.length) % items.length;
  items[nextIndex]?.focus();
}

/** Home/End jump to the first/last menu item (denied items stay focusable here
 *  by design — they carry the "Requires {role}" discoverability tooltip). */
function focusMenuItemEdge(menu: HTMLElement | null, edge: "first" | "last"): void {
  if (menu === null) {
    return;
  }
  const items = Array.from(
    menu.querySelectorAll<HTMLElement>("[role='menuitem']"),
  );
  if (items.length === 0) {
    return;
  }
  (edge === "first" ? items[0] : items[items.length - 1])?.focus();
}

// ---------------------------------------------------------------------------
// Skeletons (per-region)
// ---------------------------------------------------------------------------

/** Whole-page skeleton while the deployments list (header source) loads. */
function DeploymentDetailSkeleton() {
  return (
    <div role="status" aria-label="Loading deployment">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Skeleton width={120} height={18} />
          <Skeleton className="max-shell:hidden" width={72} height={28} />
        </div>
      </div>
      <div className="mb-[18px] rounded-lg border border-border bg-surface p-[22px] shadow-sm">
        <Skeleton height={280} />
      </div>
      <div className="rounded-lg border border-border bg-surface p-[22px] shadow-sm">
        <Skeleton variant="line" />
        <Skeleton variant="line" />
        <Skeleton variant="line" />
      </div>
    </div>
  );
}

function ReleaseTableSkeleton() {
  return (
    <div className={TBL_WRAP} role="status" aria-label="Loading releases">
      <table className={TBL}>
        <thead>
          <ReleaseHistoryTableHead actionsLabel={null} />
        </thead>
        <tbody>
          {[0, 1, 2].map((row) => (
            <tr key={row} className={TBL_TR}>
              <td className={releaseHistoryCol.td.release}>
                <Skeleton width={90} className="max-shell:max-w-16" variant="text" />
              </td>
              <td className={releaseHistoryCol.td.note}>
                <Skeleton width="38ch" variant="text" />
              </td>
              <td className={releaseHistoryCol.td.data}>
                <Skeleton width={84} variant="text" />
              </td>
              <td className={`${releaseHistoryCol.td.data} ${TBL_NARROW_HIDE}`}>
                <Skeleton width={65} variant="text" />
              </td>
              <td className={`${releaseHistoryCol.td.data} ${TBL_NARROW_HIDE}`}>
                <Skeleton width={36} variant="text" />
              </td>
              <td className={`${releaseHistoryCol.td.data} ${TBL_NARROW_HIDE}`}>
                <Skeleton width={28} variant="text" />
              </td>
              <td className={releaseHistoryCol.td.data}>
                <Skeleton width={28} variant="text" />
              </td>
              <td className={releaseHistoryCol.td.data}>
                <Skeleton width={28} variant="text" />
              </td>
              <td className={releaseHistoryCol.td.actions} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Icon paths mirror the shared icon set (`users2`, `download`,
// `checkCircle`, `alert`, `activity`, `refresh`, `rollback`, `more`).

function IconSvg({ children }: { children: ReactNode }) {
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

function AlertIcon() {
  return (
    <IconSvg>
      <path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12" y2="17" />
    </IconSvg>
  );
}

function ActivityIcon() {
  return (
    <IconSvg>
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
    </IconSvg>
  );
}

function RefreshIcon() {
  return (
    <IconSvg>
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </IconSvg>
  );
}

function RollbackIcon() {
  return (
    <IconSvg>
      <polyline points="9 14 4 9 9 4" />
      <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
    </IconSvg>
  );
}

function PlusIcon() {
  return (
    <IconSvg>
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </IconSvg>
  );
}

function BackIcon() {
  return (
    <IconSvg>
      <line x1="19" y1="12" x2="5" y2="12" />
      <polyline points="12 19 5 12 12 5" />
    </IconSvg>
  );
}
