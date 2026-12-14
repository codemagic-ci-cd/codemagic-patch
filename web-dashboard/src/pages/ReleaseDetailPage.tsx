// Release detail / inspect screen.
// `GET /v1/releases/:releaseId` via useRelease with `{ poll: true }` — the
// hook's refetchInterval already stops at a terminal job (`succeeded |
// failed | dead_letter`, model/release.ts isTerminalJobStatus) or a
// job-less release (dashboard equivalent of CLI `release inspect --wait`).
// Manual Refresh lives on the Release activity card when the latest job
// needs attention (in flight, failed, or dead_letter).
// Release `status` (StatusChip) and worker `job.status` (JobBadge) are
// independent fields rendered side by side and NEVER conflated (domain
// model hard rule). Layout: Release metadata (product shape) beside Release
// activity (Created; Updated as who / what / when from the latest job; plus
// conditional job detail), then full-width Metrics. Regions degrade independently
// (loading skeletons are per-region): the release envelope owns the page;
// the MetricsPanel (useReleaseMetrics + shared timeseries range Applied
// chart) fails to "—" + retry without touching the rest. The Downloads
// card reads that same query and renders only when delivery data is
// present. Actions are gated by role (`useTeamRole.can("release.deploy")`;
// denied → disabled + "Requires developer" tip per the RBAC matrix) ×
// release status via model/release.ts (canDisable/canEnable/
// canPatchRollout; promote = any published; Edit metadata = any status,
// carries no status gate) and funnel into the shared useReleaseActions
// coordinator, which mounts RolloutModal / StatusModal /
// PromoteModal / EditMetadataModal (same handoff as DeploymentDetailPage).
// Wire note: the Release DTO (server domain types @ 25b9477) carries
// `rollbackOf` but no `source_bundle_release_id`, so of the two
// source links only the rollback one can render today — the Source row
// gains the promoted-from link when that field lands on the wire. An
// unknown :releaseId is a real server 404 → ErrorState + breadcrumb-up link
// (error catalog "not-found").

import { useState } from "react";
import { Link, useParams } from "react-router";
import type { ReactNode } from "react";

import { useApp } from "../api/hooks/apps";
import { useReleaseMetrics } from "../api/hooks/metrics";
import { RELEASE_POLL_INTERVAL_MS, useRelease } from "../api/hooks/releases";
import { useUserLabel } from "../api/hooks/userLabels";
import { Copyable } from "../components/ui/Copyable";
import { AppliedChart } from "../components/ui/AppliedChart";
import {
  TimeseriesRangeSelector,
  useTimeseriesRange,
} from "../components/ui/TimeseriesRangeSelector";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState } from "../components/ui/ErrorState";
import { FailureDetailDialog } from "../components/ui/FailureDetailDialog";
import { FailureReasonList } from "../components/ui/FailureReasonList";
import { JobBadge } from "../components/ui/JobBadge";
import { RolloutBar } from "../components/ui/RolloutBar";
import { Skeleton } from "../components/ui/Skeleton";
import { StatusChip } from "../components/ui/StatusChip";
import { DEFAULT_FRAMEWORK } from "../model/framework";
import { hasDeliveryData } from "../model/metrics";
import type { ReleaseMetrics } from "../model/metrics";
import {
  formatAutoDisabledBanner,
  isAutoDisabled,
} from "../model/autoDisable";
import {
  canDisable,
  canEnable,
  canPatchRollout,
  isTerminalJobStatus,
} from "../model/release";
import { TeamAccessErrorNotice } from "../rbac/TeamAccessErrorNotice";
import { useTeamRole } from "../rbac/useTeamRole";
import { useReleaseActions } from "./release/modals/useReleaseActions";
import type { ReleaseBinaryVersionMetrics } from "../api/types";
import type { Release, ReleaseJob } from "../model/release";
import { buttonVariants } from "../components/ui/Button";
import { CALLOUT, CALLOUT_TONE } from "../components/ui/callout";
import { CARD, CARD_PAD } from "../components/ui/card";
import { CELL_SUB } from "../components/ui/cell";
import { CHIP, CHIP_TONE } from "../components/ui/chip";
import { DL, DL_DD, DL_DT } from "../components/ui/dl";
import { ICON_BTN } from "../components/ui/iconButton";
import { GroupedCount } from "../components/ui/GroupedCount";
import { PIN, PIN_TONE } from "../components/ui/pin";
import { PAGE_TITLE, SECTION_TITLE } from "../components/ui/typography";
import {
  formatBytes,
  formatCount,
  formatDateTime,
  formatSuccessRate,
} from "../model/format";
import {
  TBL,
  TBL_NARROW_HIDE,
  TBL_NUM,
  TBL_RIGHT,
  TBL_TD,
  TBL_TH,
  TBL_TR,
  TBL_WRAP,
} from "../components/ui/table";

/**
 * Lifecycle actions this screen can trigger; `release` is always THE viewed
 * release. Same handoff shape as DeploymentDetailPage's onAction — both
 * screens wire into the shared useReleaseActions modals identically.
 */
export type ReleaseDetailAction =
  | "patch-rollout"
  | "promote"
  | "disable"
  | "enable"
  | "edit-metadata";

// ---------------------------------------------------------------------------

export function ReleaseDetailPage() {
  const { teamId = "", appId = "", depId = "", releaseId = "" } = useParams();

  // Keyed so local panel state resets when :releaseId changes in place —
  // the rollback-of link navigates within this very route.
  return (
    <ReleaseDetail
      key={releaseId}
      teamId={teamId}
      appId={appId}
      depId={depId}
      releaseId={releaseId}
    />
  );
}

// ---------------------------------------------------------------------------
// Detail body
// ---------------------------------------------------------------------------

function ReleaseDetail({
  teamId,
  appId,
  depId,
  releaseId,
}: {
  teamId: string;
  appId: string;
  depId: string;
  releaseId: string;
}) {
  // Always poll while the latest job is non-terminal; the hook stops on
  // its own once the job is terminal or absent.
  const releaseQuery = useRelease(releaseId, { poll: true });
  const appQuery = useApp(appId);
  const { can, resolved: roleResolved } = useTeamRole(teamId, appId);
  // Resolves release.createdBy (an opaque user id) to a member name where the
  // bindings are readable; falls back to a shortened id otherwise.
  const resolveUser = useUserLabel(teamId);

  // Wired: lifecycle actions open the shared modals via the
  // coordinator — `openAction` replaced the old no-op (single swap point).
  // Scoped by the URL params this page mounted under (rollback is not
  // offered here, so the deployment name is irrelevant).
  const { openAction, modals } = useReleaseActions({
    teamId,
    appId,
    deploymentId: depId,
  });

  // Breadcrumb-up target ("not-found" row): the deployment we came from.
  const deploymentPath = `/teams/${teamId}/apps/${appId}/deployments/${depId}`;

  if (releaseQuery.isPending) {
    return <ReleaseDetailSkeleton />;
  }

  if (releaseQuery.isError) {
    return (
      <div className={CARD}>
        <ErrorState
          error={releaseQuery.error}
          onRetry={() => {
            void releaseQuery.refetch();
          }}
        />
        <div className="flex justify-center pb-[26px]">
          <Link className={buttonVariants({ intent: "ghost" })} to={deploymentPath}>
            <BackIcon /> Back to deployment
          </Link>
        </div>
      </div>
    );
  }

  const { release, job, targets } = releaseQuery.data;
  // Wait for the app record before showing fingerprint copy so a Capacitor
  // release never flashes fingerprint wording on a deep link.
  const showsFingerprint =
    !appQuery.isPending &&
    (appQuery.data?.framework ?? DEFAULT_FRAMEWORK) !== "capacitor";

  const canDeploy = can("release.deploy");
  // Tooltip only once the server answered (no misleading hint mid-load or
  // after a failed access read);
  // every action here is `release.deploy` → developer+ (RBAC matrix).
  const deployTip = !canDeploy && roleResolved ? "Requires developer" : undefined;

  // Links to other releases are built from the DTO's own scope fields (not
  // the URL params) so a deep-linked page still points at the right place.
  const releasePath = (targetReleaseId: string) =>
    `/teams/${release.teamId}/apps/${release.appId}/deployments/${release.deploymentId}/releases/${targetReleaseId}`;

  // Status gating (model/release.ts) decides WHICH actions exist; role
  // gating decides enabled vs disabled-with-tooltip (RBAC matrix).
  const actions: { key: ReleaseDetailAction; label: string; icon: ReactNode }[] =
    [];
  if (canPatchRollout(release)) {
    actions.push({
      key: "patch-rollout",
      label: "Increase rollout",
      icon: <TrendUpIcon />,
    });
  }
  // Promote is offered for ANY published release (destination rollout
  // defaults to 100 and is not inherited — gating is status-only here).
  if (release.status === "published") {
    actions.push({ key: "promote", label: "Promote", icon: <RocketIcon /> });
  }
  if (canDisable(release)) {
    actions.push({ key: "disable", label: "Disable", icon: <PauseIcon /> });
  }
  if (canEnable(release)) {
    actions.push({ key: "enable", label: "Enable", icon: <PlayIcon /> });
  }
  // Non-rollout metadata carries no status restriction —
  // offered for every status; the server stays the final authority.
  actions.push({
    key: "edit-metadata",
    label: "Edit metadata",
    icon: <PencilIcon />,
  });

  return (
    <>
      <TeamAccessErrorNotice teamId={teamId} />
      <div className="mb-6 flex flex-wrap items-start gap-[18px] max-shell:flex-col">
        {/* Floor is the status line, or the full row when that line does not fit,
            so the actions wrap below instead of crushing the labels. */}
        <div className="min-w-[min(100%,28rem)] flex-1">
          <h1 className={PAGE_TITLE}>
            {release.releaseLabel}{" "}
            {release.isMandatory ? (
              <span className={`${PIN} ${PIN_TONE.mandatory}`}>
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
          </h1>
          {/* The two independent state fields, side by side and labeled —
              release `status` is NOT the worker `job.status` (domain model hard rule). */}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-2">
            <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
              <span className="text-fg-3">Release status</span>
              <StatusChip status={release.status} />
            </span>
            <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
              <span className="text-fg-3">Worker job</span>
              {job === null ? (
                <span className="text-fg-3">—</span>
              ) : (
                <JobBadge status={job.status} />
              )}
            </span>
          </div>
          {isAutoDisabled(release) ? (
            <div className={`${CALLOUT} ${CALLOUT_TONE.warn} mt-3`}>
              <div>{formatAutoDisabledBanner(release)}</div>
            </div>
          ) : null}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2.5 max-shell:w-full max-shell:grid-cols-2 max-shell:gap-2 max-shell:[display:grid]">
          {actions.map((action) => (
            <span key={action.key} className="tip max-shell:flex" data-tip={deployTip}>
              <button
                type="button"
                className={`${buttonVariants({ intent: "ghost" })} max-shell:w-full`}
                disabled={!canDeploy}
                onClick={() => openAction(action.key, release)}
              >
                {action.icon} {action.label}
              </button>
            </span>
          ))}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-[22px]">
        <div className="grid-cols-2 items-start gap-[22px] [display:grid] max-cols:grid-cols-[1fr]">
          <div className={`${CARD} ${CARD_PAD}`}>
            <div className={`${SECTION_TITLE} mb-[18px]`}>Release metadata</div>
            <dl className={DL}>
              <dt className={DL_DT}>Release notes</dt>
              <dd className={DL_DD}>
                {release.releaseNotes === null ? (
                  <span className="text-fg-3">No release notes.</span>
                ) : (
                  <span className="whitespace-pre-wrap leading-[1.65]">
                    {release.releaseNotes}
                  </span>
                )}
              </dd>
              <dt className={DL_DT}>Target binary version</dt>
              <dd className={DL_DD}>
                <code className="mono">{release.targetBinaryVersion}</code>
              </dd>
              <dt className={DL_DT}>Rollout</dt>
              <dd className={DL_DD}>
                <div className="min-w-[180px]">
                  <RolloutBar
                    percentage={release.rolloutPercentage}
                    ariaLabel={`Rollout for ${release.releaseLabel}`}
                  />
                </div>
              </dd>
              <dt className={DL_DT}>Mandatory</dt>
              <dd className={DL_DD}>
                {release.isMandatory ? (
                  <span className={`${PIN} ${PIN_TONE.mandatory}`}>
                    <CheckIcon />
                    Yes
                  </span>
                ) : (
                  <span className="text-fg-3">No</span>
                )}
              </dd>
              <dt className={DL_DT}>Fingerprint</dt>
              <dd className={DL_DD}>
                {release.fingerprint === null ? (
                  // Null while fingerprint support is deferred (model note).
                  <span className="text-fg-3">— not recorded</span>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Copyable
                      value={release.fingerprint}
                      display="masked"
                      maskHead={7}
                      maskTail={4}
                      ariaLabel="Copy fingerprint"
                    />
                    {release.fingerprintEngine != null ? (
                      <span className="mono text-[12px] text-fg-3">
                        {release.fingerprintEngine}
                      </span>
                    ) : null}
                  </div>
                )}
              </dd>
              <dt className={DL_DT}>Package hash</dt>
              <dd className={DL_DD}>
                {release.targetPackageHash === null ? (
                  <span className="text-fg-3">pending — computed by the worker</span>
                ) : (
                  <Copyable
                    value={release.targetPackageHash}
                    display="masked"
                    maskHead={11}
                    maskTail={4}
                    ariaLabel="Copy package hash"
                  />
                )}
              </dd>
              <dt className={DL_DT}>Signature</dt>
              <dd className={DL_DD}>
                {release.signature === null ? (
                  <span className="text-fg-3">Not signed</span>
                ) : (
                  <span className={`${PIN} ${PIN_TONE.sign}`}>
                    <ShieldIcon />
                    Signed
                    {release.signatureHashAlgorithm === null
                      ? ""
                      : ` · ${release.signatureHashAlgorithm}`}
                  </span>
                )}
              </dd>
              {release.rollbackOf !== null ? (
                <>
                  <dt className={DL_DT}>Source</dt>
                  <dd className={DL_DD}>
                    <Link
                      to={releasePath(release.rollbackOf)}
                      className="font-semibold text-blue"
                    >
                      Rollback of release{" "}
                      <span title={release.rollbackOf}>
                        {shortId(release.rollbackOf)}
                      </span>
                    </Link>
                  </dd>
                </>
              ) : null}
            </dl>
          </div>

          <ReleaseActivityCard
            release={release}
            job={job}
            resolveUser={resolveUser}
            isRefreshing={releaseQuery.isFetching}
            onRefresh={() => {
              void releaseQuery.refetch();
            }}
          />
        </div>

        {targets.length > 0 ? (
          <div className={`${CARD} ${CARD_PAD}`}>
            <div className={`${SECTION_TITLE} mb-3`}>Binary version targets</div>
            <ul className="m-0 flex flex-col gap-2 list-none p-0">
              {targets.map((target) => {
                const matchLabel =
                  target.storedFingerprintMatches === true
                    ? target.storedSource !== null
                      ? `Matches ${target.storedSource} fingerprint`
                      : "Matches stored fingerprint"
                    : target.storedFingerprintMatches === false
                      ? target.storedSource !== null
                        ? `Differs from ${target.storedSource} fingerprint`
                        : "Differs from stored fingerprint"
                      : "No stored fingerprint";
                return (
                  <li
                    key={`${target.binaryVersion}:${target.resolutionSource}`}
                    className="flex flex-wrap items-center gap-2 text-[13px]"
                  >
                    <code className="mono font-semibold">
                      {target.binaryVersion}
                    </code>
                    <span
                      className={`${CHIP} ${
                        target.delivered ? CHIP_TONE.green : CHIP_TONE.neutral
                      }`}
                    >
                      {target.delivered ? "Delivered" : "Not delivered"}
                    </span>
                    {showsFingerprint ? (
                      <>
                        <span className={`${CHIP} ${CHIP_TONE.neutral}`}>
                          {target.resolutionSource === "fingerprint"
                            ? "fingerprint match"
                            : "explicit"}
                        </span>
                        <span className="text-fg-3">{matchLabel}</span>
                      </>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        <ReleaseMetricsRegion
          deploymentId={depId}
          releaseId={release.id}
          targetPackageHash={release.targetPackageHash}
        />
      </div>

      {modals}
    </>
  );
}

// ---------------------------------------------------------------------------
// Release activity (audit summary + conditional worker-job inspect)
// ---------------------------------------------------------------------------

/** Latest job needs a detail strip when it is still running or ended badly. */
function shouldShowJobDetail(job: ReleaseJob | null): job is ReleaseJob {
  return job !== null && job.status !== "succeeded";
}

const JOB_TRIGGER_LABEL: Record<ReleaseJob["triggerType"], string> = {
  release_created: "Created",
  release_promoted: "Promoted",
  release_rolled_back: "Rolled back",
  release_patched: "Patched",
  release_disabled: "Disabled",
  release_enabled: "Enabled",
  binary_version_registered: "Binary versions changed",
};

/** Triggers that mint the release row (later jobs are updates). */
function isBirthTrigger(
  triggerType: ReleaseJob["triggerType"],
): boolean {
  return (
    triggerType === "release_created" ||
    triggerType === "release_promoted" ||
    triggerType === "release_rolled_back"
  );
}

/** Who / what / when line for activity rows. */
function ActivitySummary({
  what,
  who,
  when,
}: {
  what: string;
  who: string | null;
  when: string;
}) {
  const whenLabel = formatDateTime(when);
  if (who === null) {
    return (
      <>
        {what} · {whenLabel}
      </>
    );
  }
  return (
    <>
      {what} by <b>{who}</b> · {whenLabel}
    </>
  );
}

function ReleaseActivityCard({
  release,
  job,
  resolveUser,
  isRefreshing,
  onRefresh,
}: {
  release: Release;
  job: ReleaseJob | null;
  resolveUser: (userId: string) => string | null;
  isRefreshing: boolean;
  onRefresh: () => void;
}) {
  const showJobDetail = shouldShowJobDetail(job);
  const jobActive = showJobDetail && !isTerminalJobStatus(job.status);

  return (
    <div className={`${CARD} ${CARD_PAD}`}>
      <div className="mb-[18px] flex items-start gap-3">
        <div className={`${SECTION_TITLE} min-w-0 flex-1`}>Release activity</div>
        {showJobDetail ? (
          <button
            type="button"
            className={`${ICON_BTN} tip size-8 rounded-control [&_svg]:size-[18px]`}
            data-tip="Refresh"
            aria-label="Refresh job status"
            disabled={isRefreshing}
            aria-busy={isRefreshing || undefined}
            onClick={onRefresh}
          >
            <RefreshIcon />
          </button>
        ) : null}
      </div>
      <dl className={DL}>
        <dt className={DL_DT}>Created</dt>
        <dd className={DL_DD} title={release.createdBy ?? undefined}>
          <ActivitySummary
            what={
              job !== null && isBirthTrigger(job.triggerType)
                ? JOB_TRIGGER_LABEL[job.triggerType]
                : "Created"
            }
            who={
              release.createdBy === null
                ? null
                : (resolveUser(release.createdBy) ??
                  shortId(release.createdBy))
            }
            when={release.createdAt}
          />
        </dd>
        <dt className={DL_DT}>Updated</dt>
        <dd className={DL_DD} title={job?.requestedBy ?? undefined}>
          {job === null ? (
            formatDateTime(release.updatedAt)
          ) : (
            <ActivitySummary
              what={JOB_TRIGGER_LABEL[job.triggerType]}
              who={
                job.requestedBy === null
                  ? null
                  : (resolveUser(job.requestedBy) ??
                    shortId(job.requestedBy))
              }
              when={release.updatedAt}
            />
          )}
        </dd>
      </dl>
      {showJobDetail ? (
        <div className="mt-[18px] border-t border-border pt-[18px]">
          <div className="flex items-center gap-3">
            {jobActive ? (
              <span className="spinner sm blue m-0" aria-hidden="true" />
            ) : null}
            <JobBadge status={job.status} />
            <span className="ml-auto text-[12px] text-fg-3">
              attempt {job.attemptCount} / {job.maxTotalAttempts}
            </span>
          </div>
          <JobFailureCallout job={job} />
          {job.failureStage !== null || job.failureReason !== null ? (
            <dl className={`${DL} mt-[18px]`}>
              {job.failureStage !== null ? (
                <>
                  <dt className={DL_DT}>Failure stage</dt>
                  <dd className={DL_DD}>
                    <code className="mono text-[12px]">{job.failureStage}</code>
                  </dd>
                </>
              ) : null}
              {job.failureReason !== null ? (
                <>
                  <dt className={DL_DT}>Failure reason</dt>
                  <dd className={`${DL_DD} text-[13px]`}>{job.failureReason}</dd>
                </>
              ) : null}
            </dl>
          ) : null}
          {jobActive ? (
            <div
              className="mt-2.5 flex items-center gap-[7px] text-[12px] text-blue"
              role="status"
            >
              <span
                className="spinner sm blue size-[13px] m-0"
                aria-hidden="true"
              />
              polling every {RELEASE_POLL_INTERVAL_MS / 1000}s…
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Callouts only for terminal failure paths (failed / dead_letter). */
function JobFailureCallout({ job }: { job: ReleaseJob }) {
  if (job.status === "failed") {
    return (
      <div className={`${CALLOUT} ${CALLOUT_TONE.danger} mt-[18px]`}>
        <AlertIcon />
        <div>
          The job failed. Previous healthy manifests remain authoritative,
          so clients keep receiving the last published release.
        </div>
      </div>
    );
  }
  if (job.status === "dead_letter") {
    return (
      <div className={`${CALLOUT} ${CALLOUT_TONE.danger} mt-[18px]`}>
        <AlertIcon />
        <div>
          Gave up after {job.attemptCount} attempts. Contact an operator.
        </div>
      </div>
    );
  }
  return null;
}

type ReleaseMetricsQuery = ReturnType<typeof useReleaseMetrics>;

// ---------------------------------------------------------------------------
// Metrics + downloads share one release-metrics read. The metrics card owns
// loading and failure; the downloads card appears only when that read has
// delivery data to show.
// ---------------------------------------------------------------------------

function ReleaseMetricsRegion({
  deploymentId,
  releaseId,
  targetPackageHash,
}: {
  deploymentId: string;
  releaseId: string;
  targetPackageHash: string | null;
}) {
  const metricsQuery = useReleaseMetrics(releaseId);

  return (
    <>
      <MetricsPanel
        deploymentId={deploymentId}
        metricsQuery={metricsQuery}
        releaseId={releaseId}
        targetPackageHash={targetPackageHash}
      />
      <DownloadsPanel metricsQuery={metricsQuery} />
    </>
  );
}

function MetricsPanel({
  deploymentId,
  metricsQuery,
  releaseId,
  targetPackageHash,
}: {
  deploymentId: string;
  metricsQuery: ReleaseMetricsQuery;
  releaseId: string;
  targetPackageHash: string | null;
}) {
  const { rangeDays, setRangeDays, timeseriesQuery } =
    useTimeseriesRange(deploymentId);
  // The drill-down lives in a dialog: it is two levels deep and pages on
  // scroll, which would push the rest of the card off screen if inlined.
  const [openReason, setOpenReason] = useState<string | null>(null);

  let body: ReactNode;
  if (metricsQuery.isPending) {
    body = (
      <div role="status" aria-label="Loading release metrics">
        <Skeleton variant="line" />
        <Skeleton variant="line" />
      </div>
    );
  } else if (metricsQuery.isError) {
    // Independent failure: "—" counters + retry; the rest of the page stays.
    body = (
      <>
        <CounterGrid metrics={null} />
        <div className={`${CALLOUT} ${CALLOUT_TONE.warn} mt-[18px]`} role="alert">
          <AlertIcon />
          <div>
            Couldn't load metrics for this release — the rest of the page is
            unaffected.{" "}
            <button
              type="button"
              className={buttonVariants({ intent: "ghost", size: "sm" })}
              onClick={() => {
                void metricsQuery.refetch();
              }}
            >
              <RefreshIcon /> Retry
            </button>
          </div>
        </div>
      </>
    );
  } else {
    const metrics = metricsQuery.data.metrics;
    const reported =
      metrics.downloaded +
      metrics.installed +
      metrics.success +
      metrics.failed;
    if (reported === 0) {
      body = (
        <EmptyState
          icon={<ChartIcon />}
          title="No metric data yet"
          description="No client reports yet."
        />
      );
    } else {
      let appliedChart: ReactNode;
      if (timeseriesQuery.isPending) {
        appliedChart = (
          <div role="status" aria-label="Loading applied chart">
            <Skeleton height={220} />
          </div>
        );
      } else if (timeseriesQuery.isError) {
        appliedChart = (
          <div className={`${CALLOUT} ${CALLOUT_TONE.warn}`} role="alert">
            <AlertIcon />
            <div>
              Couldn't load Applied over time.{" "}
              <button
                type="button"
                className={buttonVariants({ intent: "ghost", size: "sm" })}
                onClick={() => {
                  void timeseriesQuery.refetch();
                }}
              >
                <RefreshIcon /> Retry
              </button>
            </div>
          </div>
        );
      } else {
        appliedChart = (
          <div
            className={
              timeseriesQuery.isPlaceholderData ? "opacity-60" : undefined
            }
            aria-busy={timeseriesQuery.isPlaceholderData || undefined}
          >
            <AppliedChart
              targetPackageHash={targetPackageHash}
              timeseries={timeseriesQuery.data}
            />
          </div>
        );
      }

      body = (
        <>
          <CounterGrid metrics={metrics} />
          {metricsQuery.data.binaryVersions.length >= 2 ? (
            <>
              <div className="my-5 h-px bg-border" />
              <div className="mb-[14px] text-[13px] font-semibold">
                By binary version
              </div>
              <BinaryVersionBreakdown rows={metricsQuery.data.binaryVersions} />
            </>
          ) : null}
          <div className="my-5 h-px bg-border" />
          <div className="mb-[14px] flex items-center justify-between gap-3.5">
            <div className="flex min-w-0 items-center gap-2">
              <div className="text-[13px] font-semibold">Applied over time</div>
              <span className={`${CHIP} ${CHIP_TONE.neutral}`}>cumulative</span>
            </div>
            <TimeseriesRangeSelector
              onChange={setRangeDays}
              rangeDays={rangeDays}
            />
          </div>
          {appliedChart}
          {metrics.failed > 0 ? (
            <>
              <div className="my-5 h-px bg-border" />
              <div className="mb-[14px] text-[13px] font-semibold">
                Failure reasons
              </div>
              <FailureReasonList
                metrics={metrics}
                onOpenReason={setOpenReason}
                showShareBar={false}
              />
              <FailureDetailDialog
                open={openReason !== null}
                onClose={() => {
                  setOpenReason(null);
                }}
                reason={openReason}
                reasonTotal={
                  openReason === null ||
                  !Object.hasOwn(metrics.failureReasons, openReason)
                    ? 0
                    : metrics.failureReasons[openReason]
                }
                scope={{ id: releaseId, kind: "release" }}
                scopeNote="Each failure event counted once, for this release's package hash."
              />
            </>
          ) : null}
        </>
      );
    }
  }

  return (
    <div className={`${CARD} ${CARD_PAD}`}>
      <div className="mb-[18px] flex items-center justify-between gap-3.5">
        <div className={SECTION_TITLE}>Metrics</div>
        <span className={`${CHIP} ${CHIP_TONE.neutral}`}>grouped by package hash</span>
      </div>
      {body}
    </div>
  );
}

/** Counter grid; null metrics render the "—" degraded variant. */
/** Same counters as the grid, one row per binary version that reported the package. */
function BinaryVersionBreakdown({
  rows,
}: {
  rows: readonly ReleaseBinaryVersionMetrics[];
}) {
  return (
    <div className={`${TBL_WRAP} rounded-lg border border-border max-shell:-mx-2`}>
      <table className={`${TBL} max-shell:[&_td]:px-1 max-shell:[&_th]:px-1 max-shell:[&_td:first-child]:[overflow-wrap:anywhere]`}>
        <thead>
          <tr>
            <th className={`${TBL_TH} max-shell:w-px max-shell:whitespace-normal`}>
              Binary version
            </th>
            <th className={`${TBL_TH} ${TBL_RIGHT} ${TBL_NARROW_HIDE}`}>
              Downloaded
            </th>
            <th className={`${TBL_TH} ${TBL_RIGHT} ${TBL_NARROW_HIDE}`}>
              Ready
            </th>
            <th className={`${TBL_TH} ${TBL_RIGHT}`}>Applied</th>
            <th className={`${TBL_TH} ${TBL_RIGHT}`}>Failed</th>
            <th className={`${TBL_TH} ${TBL_RIGHT} max-shell:whitespace-normal`}>
              Success rate
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const rate = row.successRate;
            return (
              <tr key={row.binaryVersion ?? ""} className={TBL_TR}>
                <td className={TBL_TD}>
                  {row.binaryVersion === null ? (
                    <span className="text-fg-3">Unknown</span>
                  ) : (
                    <code className="mono">{row.binaryVersion}</code>
                  )}
                </td>
                <td className={`${TBL_TD} ${TBL_NUM} ${TBL_NARROW_HIDE}`}>
                  {formatCount(row.downloaded)}
                </td>
                <td className={`${TBL_TD} ${TBL_NUM} ${TBL_NARROW_HIDE}`}>
                  {formatCount(row.installed)}
                </td>
                <td className={`${TBL_TD} ${TBL_NUM}`}><GroupedCount value={row.success} /></td>
                <td className={`${TBL_TD} ${TBL_NUM}`}><GroupedCount value={row.failed} /></td>
                <td className={`${TBL_TD} ${TBL_NUM}`}>
                  {rate === null ? "—" : `${formatSuccessRate(rate)}%`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CounterGrid({ metrics }: { metrics: ReleaseMetrics | null }) {
  return (
    <div className="grid-cols-[repeat(4,1fr)] gap-3 [display:grid] max-cols:grid-cols-[repeat(2,1fr)]">
      <Counter
        label="Downloaded"
        value={metrics === null ? null : metrics.downloaded}
      />
      <Counter
        label="Ready"
        value={metrics === null ? null : metrics.installed}
      />
      <Counter
        label="Applied"
        value={metrics === null ? null : metrics.success}
        accent="var(--color-green-deep)"
      />
      <Counter
        label="Failed"
        value={metrics === null ? null : metrics.failed}
        accent="var(--color-red)"
      />
    </div>
  );
}

function Counter({
  accent,
  caption,
  label,
  value,
}: {
  accent?: string;
  caption?: string;
  label: string;
  value: number | string | null;
}) {
  return (
    <div>
      <div className="text-[12px] font-semibold text-fg-3">{label}</div>
      <div
        className="text-[22px] font-semibold tabular-nums"
        style={{ color: value === null ? undefined : accent }}
      >
        {value === null
          ? "—"
          : typeof value === "number"
            ? formatCount(value)
            : value}
      </div>
      {caption === undefined ? null : (
        <div className={CELL_SUB}>{caption}</div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Downloads: diff from a release, diff from the embedded bundle, full bundle
// ---------------------------------------------------------------------------

const DOWNLOADS_DIVIDER =
  "w-px self-stretch bg-border max-cols:col-span-2 max-cols:h-px max-cols:w-auto";

function DownloadsPanel({
  metricsQuery,
}: {
  metricsQuery: ReleaseMetricsQuery;
}) {
  if (!metricsQuery.isSuccess) {
    return null;
  }

  const delivery = metricsQuery.data.delivery;
  if (!hasDeliveryData(delivery)) {
    return null;
  }

  const fromLabel = delivery.patch.fromReleaseLabel;
  // Hidden until the embedded bundle has a diff size or a download.
  const embedded =
    delivery.embeddedPatch !== null &&
    (delivery.embeddedPatch.downloads > 0 ||
      delivery.embeddedPatch.sizeBytes !== null)
      ? delivery.embeddedPatch
      : null;
  const fullSize = delivery.fullBundle.sizeBytes;
  const embeddedShare =
    embedded?.sizeBytes == null || fullSize === null || fullSize === 0
      ? null
      : Math.round((embedded.sizeBytes / fullSize) * 100);

  return (
    <div className={`${CARD} ${CARD_PAD}`}>
      <div className={`${SECTION_TITLE} mb-[18px]`}>Downloads</div>
      <div
        className={`${
          embedded === null
            ? "grid-cols-[1fr_1fr_auto_1fr_1fr]"
            : "grid-cols-[1fr_1fr_auto_1fr_1fr_auto_1fr_1fr]"
        } items-stretch gap-x-5 [display:grid] max-cols:grid-cols-2 max-cols:gap-y-5`}
      >
        <Counter
          label="Diff downloads"
          value={delivery.patch.downloads}
        />
        <Counter
          caption={fromLabel === null ? undefined : `from ${fromLabel}`}
          label="Diff size"
          value={
            delivery.patch.sizeBytes === null
              ? null
              : formatBytes(delivery.patch.sizeBytes)
          }
        />
        <div className={DOWNLOADS_DIVIDER} aria-hidden="true" />
        {embedded === null ? null : (
          <>
            <Counter
              caption="from embedded bundle"
              label="Diff downloads"
              value={embedded.downloads}
            />
            <Counter
              caption={
                embeddedShare === null
                  ? undefined
                  : `${embeddedShare}% of full`
              }
              label="Diff size"
              value={
                embedded.sizeBytes === null
                  ? null
                  : formatBytes(embedded.sizeBytes)
              }
            />
            <div className={DOWNLOADS_DIVIDER} aria-hidden="true" />
          </>
        )}
        <Counter
          label="Full downloads"
          value={delivery.fullBundle.downloads}
        />
        <Counter
          label="Full size"
          value={
            delivery.fullBundle.sizeBytes === null
              ? null
              : formatBytes(delivery.fullBundle.sizeBytes)
          }
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Skeleton (page-level: the release envelope owns the whole layout)
// ---------------------------------------------------------------------------

function ReleaseDetailSkeleton() {
  return (
    <div role="status" aria-label="Loading release">
      <div className="mb-6 flex flex-wrap items-start gap-[18px]">
        <div className="min-w-0 flex-1">
          <Skeleton width={160} height={34} />
          <div className="mt-3">
            <Skeleton width={280} variant="text" />
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-[22px]">
        <div className="grid-cols-2 items-start gap-[22px] [display:grid] max-cols:grid-cols-[1fr]">
          <div className={`${CARD} ${CARD_PAD}`}>
            <Skeleton variant="line" />
            <Skeleton variant="line" />
            <Skeleton variant="line" />
            <Skeleton variant="line" />
          </div>
          <div className={`${CARD} ${CARD_PAD}`}>
            <Skeleton variant="line" />
            <Skeleton variant="line" />
            <Skeleton variant="line" />
          </div>
        </div>
        <div className={`${CARD} ${CARD_PAD}`}>
          <Skeleton variant="line" />
          <Skeleton variant="line" />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Opaque ids (user / release) shortened for display; full value in `title`/copy. */
function shortId(id: string): string {
  return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}

// Icon paths use lucide-style glyphs (`server`, `refresh`, `shield`,
// `info`, `alert`, `chart`, `trendUp`, `rocket`, `pause`, `check`) plus a
// local lucide-style `pencil`.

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

function RefreshIcon() {
  return (
    <IconSvg>
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </IconSvg>
  );
}

function ShieldIcon() {
  return (
    <IconSvg>
      <path d="M12 2 4 5v6c0 5 3.4 8.5 8 10 4.6-1.5 8-5 8-10V5l-8-3z" />
    </IconSvg>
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

function ChartIcon() {
  return (
    <IconSvg>
      <path d="M3 3v18h18" />
      <rect x="7" y="11" width="3" height="6" rx="1" fill="currentColor" stroke="none" />
      <rect x="12.5" y="7" width="3" height="10" rx="1" fill="currentColor" stroke="none" />
      <rect x="18" y="13" width="3" height="4" rx="1" fill="currentColor" stroke="none" />
    </IconSvg>
  );
}

function TrendUpIcon() {
  return (
    <IconSvg>
      <polyline points="3 17 9 11 13 15 21 7" />
      <polyline points="15 7 21 7 21 13" />
    </IconSvg>
  );
}

function RocketIcon() {
  return (
    <IconSvg>
      <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
      <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
      <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
    </IconSvg>
  );
}

function PauseIcon() {
  return (
    <IconSvg>
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </IconSvg>
  );
}

function PlayIcon() {
  return (
    <IconSvg>
      <polygon points="7 5 19 12 7 19 7 5" />
    </IconSvg>
  );
}

function PencilIcon() {
  return (
    <IconSvg>
      <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
    </IconSvg>
  );
}

function CheckIcon() {
  return (
    <IconSvg>
      <polyline points="20 6 9 17 4 12" />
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
