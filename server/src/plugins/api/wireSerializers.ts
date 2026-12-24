import { phasedRolloutPolicyToJson } from "../../app/phasedRolloutPolicy";
import type {
  App,
  ApiTokenMetadata,
  Deployment,
  FailureCodeBreakdown,
  FailureDistributionEntry,
  FailureEventSample,
  Release,
  ReleaseDeliveryBreakdown,
  ReleaseJob,
  Team,
  UserAccount,
} from "../../domain";
import type {
  BinaryVersionDeliveryChange,
  BinaryVersionListEntry,
  BinaryVersionReconcilePlan,
  BinaryVersionRecord,
  DeploymentTimeseriesHandlerInput,
  IamInvitationRouteModel,
  IamListedRoleBindingRouteModel,
  IamRoleBindingRouteModel,
  IamRoleRouteModel,
  MonthlyActiveDevices,
  OAuthWebConfig,
  OAuthSessionCreatedHandlerResult,
  ReleaseCreationWarning,
  ReleaseTargetView,
  TimeseriesBucket,
  TimeseriesSeries,
} from "../../app/types";
import type {
  AppAccess,
  TeamAccessRole,
  TeamScopedAction,
} from "../../app/authorizationService";
import type { ProblemDetails } from "../../app/problemDetails";
import {
  autoDisablePolicyToJson,
} from "../../app/autoDisablePolicy";
import {
  cumulativeSuccess,
  type DeploymentTimeseriesSummary,
} from "../../app/metricsTimeseries";
import {
  successRate,
  type DeploymentMetricsSummary,
} from "../../app/releaseMetricsSummary";
import type {
  ReleasePreviewCheck,
  ReleasePreviewResult,
} from "../../app/releasePreview";
import type {
  ActiveJobWire,
  ApiTokenWire,
  AppWire,
  BinaryVersionDeliveryChangeWire,
  BinaryVersionDeliveryReleaseRefWire,
  BinaryVersionListEntryWire,
  BinaryVersionReconcileWire,
  BinaryVersionWire,
  DeploymentMetricsSummaryWire,
  DeploymentWire,
  FailureCodesWireResponse,
  FailureDistributionEntryWire,
  FailureDistributionWireResponse,
  FailureEventsWireResponse,
  InvitationWire,
  MonthlyActiveDevicesWire,
  OAuthCliAuthorizationWire,
  OAuthRefreshWire,
  OAuthSessionWire,
  OAuthWebConfigWire,
  ReleaseCreationWarningWire,
  DeploymentTimeseriesWire,
  ReleaseBinaryVersionMetricsWire,
  ReleaseDeliveryWire,
  ReleaseJobWire,
  ReleaseMetricsRowWire,
  ReleaseMetricsWire,
  ReleasePreviewCheckWire,
  ReleasePreviewWire,
  ReleaseTargetWire,
  ReleaseWire,
  TimeseriesBucketWire,
  RoleBindingWire,
  RoleRefWire,
  ListedRoleBindingWire,
  RoleWire,
  TeamAccessWire,
  SdkConfigWire,
  TeamWire,
  UserWire,
} from "./wireTypes";

export function toTeamWire(team: Team): TeamWire {
  return {
    created_at: team.createdAt,
    id: team.id,
    name: team.name,
    status: team.status,
    updated_at: team.updatedAt,
  };
}

export function toAppWire(app: App): AppWire {
  return {
    created_at: app.createdAt,
    framework: app.framework,
    id: app.id,
    name: app.name,
    platform: app.platform,
    require_code_signing: app.requireCodeSigning,
    team_id: app.teamId,
    updated_at: app.updatedAt,
  };
}

export function toDeploymentWire(deployment: Deployment): DeploymentWire {
  return {
    app_id: deployment.appId,
    phased_rollout: phasedRolloutPolicyToJson(deployment.phasedRollout),
    auto_disable: autoDisablePolicyToJson(deployment.autoDisable),
    created_at: deployment.createdAt,
    deployment_key: deployment.deploymentKey,
    id: deployment.id,
    name: deployment.name,
    // Defaults cover incomplete test fixtures; DB rows are NOT NULL after migration.
    protected: deployment.protected ?? false,
    require_promotion: deployment.requirePromotion ?? false,
    require_service_account: deployment.requireServiceAccount ?? false,
    team_id: deployment.teamId,
    updated_at: deployment.updatedAt,
  };
}

export function toReleaseWire(release: Release, phased?: ReleaseWire["phased_rollout"]): ReleaseWire {
  return {
    ...(phased !== undefined ? { phased_rollout: phased } : {}),
    app_id: release.appId,
    auto_disabled_at: release.autoDisabledAt,
    auto_disabled_reports: release.autoDisabledReports,
    auto_disabled_rate: release.autoDisabledRate,
    created_at: release.createdAt,
    created_by: release.createdBy,
    deployment_id: release.deploymentId,
    failure_reason: release.failureReason,
    failure_stage: release.failureStage,
    fingerprint: release.fingerprint,
    fingerprint_engine: release.fingerprintEngine,
    id: release.id,
    is_mandatory: release.isMandatory,
    processing_attempt_count: release.processingAttemptCount,
    processing_finished_at: release.processingFinishedAt,
    processing_started_at: release.processingStartedAt,
    release_label: release.releaseLabel,
    release_notes: release.releaseNotes,
    rollback_of: release.rollbackOf,
    rollout_percentage: release.rolloutPercentage,
    signature: release.signature,
    signature_hash_algorithm: release.signatureHashAlgorithm,
    status: release.status,
    target_binary_version: release.targetBinaryVersion,
    target_package_hash: release.targetPackageHash,
    team_id: release.teamId,
    updated_at: release.updatedAt,
  };
}

export function toReleaseCreationWarningWire(
  warning: ReleaseCreationWarning,
): ReleaseCreationWarningWire {
  if (warning.code === "fingerprint-disagreement") {
    return {
      binary_version: warning.binaryVersion,
      code: warning.code,
      detail: warning.detail,
      release_engine: warning.releaseEngine ?? null,
      release_fingerprint: warning.releaseFingerprint,
      stored_engine: warning.storedEngine ?? null,
      stored_fingerprint: warning.storedFingerprint,
      stored_source: warning.storedSource ?? null,
    };
  }

  return {
    code: warning.code,
    detail: warning.detail,
  };
}

export function toReleaseTargetWire(target: ReleaseTargetView): ReleaseTargetWire {
  return {
    binary_version: target.binaryVersion,
    delivered: target.delivered,
    resolution_source: target.resolutionSource,
    stored_fingerprint_matches: target.storedFingerprintMatches,
    stored_source: target.storedSource,
  };
}

export function toBinaryVersionDeliveryReleaseRefWire(
  release: {
    createdAt: Date;
    id: string;
    isMandatory: boolean;
    releaseLabel: string;
    status: Release["status"];
    targetPackageHash: string | null;
  } | null,
): BinaryVersionDeliveryReleaseRefWire | null {
  if (!release) {
    return null;
  }

  return {
    created_at: release.createdAt,
    id: release.id,
    is_mandatory: release.isMandatory,
    release_label: release.releaseLabel,
    status: release.status,
    target_package_hash: release.targetPackageHash,
  };
}

export function toBinaryVersionDeliveryChangeWire(
  change: BinaryVersionDeliveryChange,
): BinaryVersionDeliveryChangeWire {
  return {
    binary_version: change.binaryVersion,
    fallback: {
      after: toBinaryVersionDeliveryReleaseRefWire(change.fallback.after),
      before: toBinaryVersionDeliveryReleaseRefWire(change.fallback.before),
    },
    head: {
      after: toBinaryVersionDeliveryReleaseRefWire(change.head.after),
      before: toBinaryVersionDeliveryReleaseRefWire(change.head.before),
    },
  };
}

export function toBinaryVersionReconcileWire(
  reconcile: BinaryVersionReconcilePlan | null,
): BinaryVersionReconcileWire | null {
  if (!reconcile) {
    return null;
  }

  return {
    chain_changes: reconcile.chainChanges.map((change) => ({
      added: change.added.map(
        (release) => toBinaryVersionDeliveryReleaseRefWire(release)!,
      ),
      binary_version: change.binaryVersion,
      removed: change.removed.map(
        (release) => toBinaryVersionDeliveryReleaseRefWire(release)!,
      ),
    })),
    release: toBinaryVersionDeliveryReleaseRefWire(reconcile.release)!,
  };
}

export function toBinaryVersionWire(
  record: BinaryVersionRecord,
): BinaryVersionWire {
  return {
    artifact_sha256: record.artifactSha256,
    binary_version: record.binaryVersion,
    build_number: record.buildNumber,
    build_time: record.buildTime,
    checkout_commit: record.checkoutCommit,
    checkout_dirty: record.checkoutDirty,
    created_at: record.createdAt,
    deployment_id: record.deploymentId,
    embedded_bundle_size: record.embeddedBundleSize,
    embedded_file_count: record.embeddedFileCount,
    embedded_package_hash: record.embeddedPackageHash,
    engine: record.engine,
    expansion_floor: record.expansionFloor,
    fingerprint: record.fingerprint,
    fingerprint_source: record.fingerprintSource,
    id: record.id,
    inferred_from_release_id: record.inferredFromReleaseId,
    platform: record.platform,
    registered_by: record.registeredBy,
    registered_by_email: record.registeredByEmail,
    source: record.source,
    updated_at: record.updatedAt,
    version_source: record.versionSource,
  };
}

export function toBinaryVersionListEntryWire(
  entry: BinaryVersionListEntry,
): BinaryVersionListEntryWire {
  return {
    ...toBinaryVersionWire(entry),
    current_release: toBinaryVersionDeliveryReleaseRefWire(entry.currentRelease),
  };
}

export function toReleaseJobWire(job: ReleaseJob): ReleaseJobWire {
  return {
    attempt_count: job.attemptCount,
    claim_generation: job.claimGeneration,
    created_at: job.createdAt,
    deployment_id: job.deploymentId,
    failure_reason: job.failureReason,
    failure_stage: job.failureStage,
    id: job.id,
    last_heartbeat_at: job.lastHeartbeatAt,
    lease_expires_at: job.leaseExpiresAt,
    max_total_attempts: job.maxTotalAttempts,
    release_id: job.releaseId,
    requested_by: job.requestedBy,
    status: job.status,
    trigger_type: job.triggerType,
    updated_at: job.updatedAt,
  };
}

export function toActiveJobWire(activeJob: {
  jobId: string;
  releaseId: string;
  sourceReleaseId?: string;
  status: "queued" | "running";
}): ActiveJobWire {
  return {
    job_id: activeJob.jobId,
    release_id: activeJob.releaseId,
    ...(activeJob.sourceReleaseId !== undefined
      ? { source_release_id: activeJob.sourceReleaseId }
      : {}),
    status: activeJob.status,
  };
}

export function toApiTokenWire(apiToken: ApiTokenMetadata): ApiTokenWire {
  return {
    created_at: apiToken.createdAt,
    display_name: apiToken.displayName,
    expires_at: apiToken.expiresAt,
    id: apiToken.id,
    last_used_at: apiToken.lastUsedAt,
    masked_prefix: apiToken.maskedPrefix,
  };
}

export function toUserWire(user: UserAccount): UserWire {
  return {
    created_at: user.createdAt,
    display_name: user.displayName,
    email: user.email,
    id: user.id,
    oauth_provider: user.oauthProvider,
    oauth_subject: user.oauthSubject,
    owner_team_id: user.ownerTeamId ?? null,
    status: user.status,
    updated_at: user.updatedAt,
  };
}

export function toOAuthSessionWire(
  result: OAuthSessionCreatedHandlerResult,
): OAuthSessionWire {
  return {
    ...toOAuthRefreshWire(result),
    user: {
      created_at: result.user.createdAt,
      display_name: result.user.displayName,
      email: result.user.email,
      id: result.user.id,
    },
  };
}

export function toOAuthRefreshWire(result: {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}): OAuthRefreshWire {
  return {
    access_token: result.accessToken,
    access_token_expires_at: result.accessTokenExpiresAt,
    refresh_token: result.refreshToken,
    refresh_token_expires_at: result.refreshTokenExpiresAt,
  };
}

export function toOAuthWebConfigWire(
  config: OAuthWebConfig,
): OAuthWebConfigWire {
  return {
    ...(config.dashboardOrigin === undefined
      ? {}
      : { dashboard_origin: config.dashboardOrigin }),
    ...(config.mode === undefined ? {} : { mode: config.mode }),
    providers: config.providers.map((provider) => ({
      authorize_endpoint: provider.authorizeEndpoint,
      client_id: provider.clientId,
      provider: provider.provider,
      scopes: provider.scopes,
    })),
    // Keyed on the server's mode, not on whether a caller's account came from
    // the local identity provider: that account marker outlives the mode.
    warnings:
      config.mode === LOCAL_EVALUATION_MODE
        ? [{ code: "local-evaluation", detail: LOCAL_EVALUATION_WARNING }]
        : [],
  };
}

const LOCAL_EVALUATION_MODE = "local-dev";
const LOCAL_EVALUATION_WARNING =
  "Local evaluation mode: authentication is disabled. Do not expose this deployment.";

export function toOAuthCliAuthorizationWire(result: {
  code: string;
  expiresInSeconds: number;
}): OAuthCliAuthorizationWire {
  return {
    code: result.code,
    expires_in_seconds: result.expiresInSeconds,
  };
}

export function toRoleWire(role: IamRoleRouteModel): RoleWire {
  return {
    display_name: role.displayName,
    id: role.id,
    is_system: role.isSystem,
    key: role.key,
    permissions: role.permissions,
  };
}

function toRoleRefWire(role: {
  displayName: string;
  id: string;
  key: string;
}): RoleRefWire {
  return {
    display_name: role.displayName,
    id: role.id,
    key: role.key,
  };
}

export function toTeamAccessWire(access: {
  apps: AppAccess[];
  permissions: TeamScopedAction[];
  roles: TeamAccessRole[];
  teamId: string;
}): TeamAccessWire {
  return {
    apps: access.apps.map((app) => ({
      app_id: app.appId,
      app_name: app.appName,
      permissions: app.permissions,
      roles: app.roles.map(toRoleRefWire),
    })),
    permissions: access.permissions,
    roles: access.roles.map(toRoleRefWire),
    team_id: access.teamId,
  };
}

export function toRoleBindingWire(
  roleBinding: IamRoleBindingRouteModel,
): RoleBindingWire {
  const { scope } = roleBinding;

  return {
    app: scope.type === "app" ? { id: scope.id, name: scope.appName } : null,
    created_at: roleBinding.createdAt,
    created_by: roleBinding.createdBy,
    id: roleBinding.id,
    principal_type: roleBinding.principalType,
    role: toRoleRefWire(roleBinding.role),
    scope: {
      id: scope.id,
      type: scope.type,
    },
    team_id: roleBinding.teamId,
    user: {
      display_name: roleBinding.user.displayName,
      email: roleBinding.user.email,
      id: roleBinding.user.id,
      owner_team_id: roleBinding.user.ownerTeamId,
    },
  };
}

/** The member list's binding: `toRoleBindingWire` plus the restriction. */
export function toListedRoleBindingWire(
  roleBinding: IamListedRoleBindingRouteModel,
): ListedRoleBindingWire {
  const { restriction } = roleBinding;

  return {
    ...toRoleBindingWire(roleBinding),
    ...(restriction === undefined
      ? {}
      : {
          restriction:
            restriction === null
              ? null
              : {
                  blocked: [...restriction.blocked],
                  code: restriction.code,
                  detail: restriction.detail,
                },
        }),
  };
}

export function toInvitationWire(
  invitation: IamInvitationRouteModel,
): InvitationWire {
  return {
    app: invitation.app,
    accepted_at: invitation.acceptedAt,
    accepted_by: invitation.acceptedBy,
    created_at: invitation.createdAt,
    created_by: invitation.createdBy,
    email: invitation.email,
    expires_at: invitation.expiresAt,
    github_handle: invitation.githubHandle,
    id: invitation.id,
    revoked_at: invitation.revokedAt,
    revoked_by: invitation.revokedBy,
    role: toRoleRefWire(invitation.role),
    role_binding_id: invitation.roleBindingId,
    status: invitation.status,
    team_id: invitation.teamId,
  };
}

// Field-by-field copy on purpose: pins the wire field set so a counter added
// to the domain metrics shape is not exposed until it is added here deliberately.
export function toReleaseMetricsWire(metrics: {
  active: number;
  downloaded: number;
  failed: number;
  failureReasonDetailCounts: Record<string, number>;
  failureReasons: Record<string, number>;
  failureSubtypes: Record<string, Record<string, number>>;
  installed: number;
  success: number;
}): ReleaseMetricsWire {
  return {
    active: metrics.active,
    downloaded: metrics.downloaded,
    failed: metrics.failed,
    failure_reason_detail_counts: { ...metrics.failureReasonDetailCounts },
    failure_reasons: { ...metrics.failureReasons },
    failure_subtypes: Object.fromEntries(
      Object.entries(metrics.failureSubtypes).map(([reason, subtypes]) => [
        reason,
        { ...subtypes },
      ]),
    ),
    failure_subtype_unspecified_counts: failureSubtypeUnspecifiedCounts(
      metrics.failureReasons,
      metrics.failureSubtypes,
    ),
    installed: metrics.installed,
    success: metrics.success,
    success_rate: successRate(metrics),
  };
}

// Per reason, the failures without a valid subtype (no subtype, an invalid one,
// or a row folded before subtype tracking); reasons with none are absent.
function failureSubtypeUnspecifiedCounts(
  failureReasons: Record<string, number>,
  failureSubtypes: Record<string, Record<string, number>>,
): Record<string, number> {
  const entries: Array<[string, number]> = [];
  for (const [reason, count] of Object.entries(failureReasons)) {
    const subtypes = Object.hasOwn(failureSubtypes, reason)
      ? failureSubtypes[reason]
      : {};
    let subtypeSum = 0;
    for (const subtypeCount of Object.values(subtypes)) {
      subtypeSum += subtypeCount;
    }
    if (count > subtypeSum) {
      entries.push([reason, count - subtypeSum]);
    }
  }
  return Object.fromEntries(entries);
}

export function toDeploymentMetricsSummaryWire(
  summary: DeploymentMetricsSummary,
): DeploymentMetricsSummaryWire {
  return {
    coverage: summary.coverage,
    metrics: toReleaseMetricsWire(summary.metrics),
  };
}

export function toReleaseMetricsRowWire(row: {
  delivery?: ReleaseDeliveryBreakdown;
  metrics: {
    active: number;
    downloaded: number;
    failed: number;
    failureReasonDetailCounts: Record<string, number>;
    failureReasons: Record<string, number>;
    failureSubtypes: Record<string, Record<string, number>>;
    installed: number;
    success: number;
  };
  releaseId: string;
  releaseLabel: string;
  targetBinaryVersion: string;
  targetPackageHash: string | null;
}): ReleaseMetricsRowWire {
  return {
    ...(row.delivery ? { delivery: toReleaseDeliveryWire(row.delivery) } : {}),
    metrics: toReleaseMetricsWire(row.metrics),
    release_id: row.releaseId,
    release_label: row.releaseLabel,
    target_binary_version: row.targetBinaryVersion,
    target_package_hash: row.targetPackageHash,
  };
}

export function toReleaseBinaryVersionMetricsWire(row: {
  binaryVersion: string | null;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
}): ReleaseBinaryVersionMetricsWire {
  return {
    binary_version: row.binaryVersion,
    downloaded: row.downloaded,
    failed: row.failed,
    installed: row.installed,
    success: row.success,
    success_rate: successRate(row),
  };
}

function toReleaseDeliveryWire(
  delivery: ReleaseDeliveryBreakdown,
): ReleaseDeliveryWire {
  return {
    embedded_patch: {
      downloads: delivery.embeddedPatch.downloads,
      size_bytes: delivery.embeddedPatch.sizeBytes,
    },
    full_bundle: {
      downloads: delivery.fullBundle.downloads,
      size_bytes: delivery.fullBundle.sizeBytes,
    },
    patch: {
      downloads: delivery.patch.downloads,
      from_release_label: delivery.patch.fromReleaseLabel,
      size_bytes: delivery.patch.sizeBytes,
    },
  };
}

export function toFailureCodesWire(result: {
  codes: readonly FailureCodeBreakdown[];
}): FailureCodesWireResponse {
  return {
    codes: result.codes.map((code) => ({
      code: code.code,
      count: code.count,
      first_seen_at: code.firstSeenAt.toISOString(),
      last_seen_at: code.lastSeenAt.toISOString(),
    })),
  };
}

export function toFailureDistributionWire(result: {
  exitReasons: readonly FailureDistributionEntry[];
  messages: readonly FailureDistributionEntry[];
  total: number;
}): FailureDistributionWireResponse {
  return {
    exit_reasons: result.exitReasons.map(toFailureDistributionEntryWire),
    messages: result.messages.map(toFailureDistributionEntryWire),
    total: result.total,
  };
}

function toFailureDistributionEntryWire(
  entry: FailureDistributionEntry,
): FailureDistributionEntryWire {
  return { count: entry.count, value: entry.value };
}

export function toFailureEventsWire(result: {
  events: readonly FailureEventSample[];
  nextCursor: string | null;
}): FailureEventsWireResponse {
  return {
    events: result.events.map((event) => ({
      android_previous_process_exit: event.androidPreviousProcessExit,
      device_id: event.deviceId,
      emitted_at: event.emittedAt.toISOString(),
      id: event.id,
      message: event.message,
    })),
    next_cursor: result.nextCursor,
  };
}

export function toDeploymentTimeseriesWire(
  input: DeploymentTimeseriesHandlerInput,
  result: {
    binaryVersions: string[];
    refreshedAt: Date | null;
    series: TimeseriesSeries[];
    seriesTruncated: boolean;
    totals: TimeseriesBucket[];
  },
  summary: DeploymentTimeseriesSummary,
): DeploymentTimeseriesWire {
  return {
    binary_versions: result.binaryVersions,
    bucket: "day",
    from: input.from.toISOString(),
    refreshed_at: result.refreshedAt?.toISOString() ?? null,
    series: result.series.map((series) => ({
      cumulative_success: cumulativeSuccess(input, series),
      points: series.points.map(toTimeseriesBucketWire),
      release_id: series.releaseId,
      release_label: series.releaseLabel,
      target_package_hash: series.targetPackageHash,
    })),
    series_truncated: result.seriesTruncated,
    summary: {
      last_complete_day: summary.lastCompleteDay && {
        active_devices: summary.lastCompleteDay.activeDevices,
        bucket_start: summary.lastCompleteDay.bucketStart.toISOString(),
      },
      totals: { ...summary.totals, success_rate: successRate(summary.totals) },
    },
    to: input.to.toISOString(),
    totals: result.totals.map(toTimeseriesBucketWire),
    unlisted_series: result.seriesTruncated ? "unavailable" : "no_events",
  };
}

export function toMonthlyActiveDevicesWire(
  result: MonthlyActiveDevices,
): MonthlyActiveDevicesWire {
  return {
    data_through: result.dataThrough,
    months: result.months.map((month) => ({
      active_devices: month.activeDevices,
      first_day: month.firstDay,
      month: month.month,
    })),
  };
}

function toTimeseriesBucketWire(bucket: TimeseriesBucket): TimeseriesBucketWire {
  return {
    active_devices: bucket.activeDevices,
    bucket_start: bucket.bucketStart.toISOString(),
    downloaded: bucket.downloaded,
    failed: bucket.failed,
    installed: bucket.installed,
    success: bucket.success,
  };
}

export function toSdkConfigWire(config: {
  apiUrl?: string | null;
  downloadBaseUrl: string;
}): SdkConfigWire {
  return {
    api_url: config.apiUrl ?? null,
    download_base_url: config.downloadBaseUrl,
  };
}

function toReleasePreviewCheckWire(
  check: ReleasePreviewCheck,
): ReleasePreviewCheckWire {
  switch (check.code) {
    case "fingerprint":
      return {
        ...(check.binaryVersion !== undefined
          ? { binary_version: check.binaryVersion }
          : {}),
        code: "fingerprint",
        ...(check.reason !== undefined ? { reason: check.reason } : {}),
        status: check.status,
        ...(check.storedFingerprint !== undefined
          ? { stored_fingerprint: check.storedFingerprint }
          : {}),
        ...(check.storedEngine !== undefined
          ? { stored_engine: check.storedEngine }
          : {}),
        ...(check.storedSource !== undefined
          ? { stored_source: check.storedSource }
          : {}),
        ...(check.storedFingerprintSource !== undefined
          ? { stored_fingerprint_source: check.storedFingerprintSource }
          : {}),
      };
    case "platform":
      return {
        code: "platform",
        ...(check.reason !== undefined ? { reason: check.reason } : {}),
        status: check.status,
        ...(check.appPlatform !== undefined
          ? { app_platform: check.appPlatform }
          : {}),
        ...(check.requestPlatform !== undefined
          ? { request_platform: check.requestPlatform }
          : {}),
      };
    case "release_gate":
      return {
        code: "release_gate",
        ...(check.reason !== undefined ? { reason: check.reason } : {}),
        status: check.status,
      };
    case "active_rollout":
      return {
        code: "active_rollout",
        ...(check.reason !== undefined ? { reason: check.reason } : {}),
        status: check.status,
        ...(check.releaseId !== undefined
          ? { release_id: check.releaseId }
          : {}),
        ...(check.releaseLabel !== undefined
          ? { release_label: check.releaseLabel }
          : {}),
        ...(check.rolloutPercentage !== undefined
          ? { rollout_percentage: check.rolloutPercentage }
          : {}),
      };
    case "signature":
      return {
        code: "signature",
        ...(check.reason !== undefined ? { reason: check.reason } : {}),
        status: check.status,
      };
    case "active_job":
      return {
        code: "active_job",
        ...(check.reason !== undefined ? { reason: check.reason } : {}),
        status: check.status,
        ...(check.activeJob !== undefined
          ? { active_job: toActiveJobWire(check.activeJob) }
          : {}),
      };
    case "duplicate_release":
      return {
        code: "duplicate_release",
        ...(check.reason !== undefined ? { reason: check.reason } : {}),
        status: check.status,
        ...(check.latestReleaseId !== undefined
          ? { latest_release_id: check.latestReleaseId }
          : {}),
        ...(check.latestReleaseLabel !== undefined
          ? { latest_release_label: check.latestReleaseLabel }
          : {}),
      };
  }
}

export function toReleasePreviewWire(
  preview: ReleasePreviewResult,
  problem: ProblemDetails | null = null,
): ReleasePreviewWire {
  return {
    binary_versions: preview.binaryVersions.map((entry) => ({
      binary_version: entry.binaryVersion,
      embedded_bundle: entry.embeddedBundle,
      engine_matches: entry.engineMatches,
      fingerprint_source: entry.fingerprintSource,
      matches: entry.matches,
      source: entry.source,
      version_source: entry.versionSource,
    })),
    can_deploy: preview.canDeploy,
    checks: preview.checks.map(toReleasePreviewCheckWire),
    deploy_blocker_reason: preview.deployBlockerReason,
    deployment: {
      app_id: preview.deployment.appId,
      app_name: preview.deployment.appName,
      phased_rollout: phasedRolloutPolicyToJson(preview.deployment.phasedRollout),
      id: preview.deployment.id,
      name: preview.deployment.name,
      platform: preview.deployment.platform,
    },
    eligible: preview.eligible,
    hint: preview.hint,
    matching_binary_versions: preview.matchingBinaryVersions,
    native_compatibility:
      preview.nativeCompatibility === null
        ? null
        : {
            compared_count: preview.nativeCompatibility.comparedCount,
            latest_contiguous_matches:
              preview.nativeCompatibility.latestContiguousMatches,
            matching_binary_versions:
              preview.nativeCompatibility.matchingBinaryVersions,
            reason: preview.nativeCompatibility.reason,
            scope: preview.nativeCompatibility.scope,
            status: preview.nativeCompatibility.status,
          },
    problem,
    recommended_target_binary_version: preview.recommendedTargetBinaryVersion,
    summary_reason: preview.summaryReason,
    target_status: preview.targetStatus,
    targets: preview.targets.map((target) => ({
      binary_version: target.binaryVersion,
      embedded_bundle: target.embeddedBundle,
      matches: target.matches,
      resolution_source: target.resolutionSource,
    })),
  };
}
