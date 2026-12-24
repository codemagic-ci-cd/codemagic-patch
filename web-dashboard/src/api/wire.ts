import type { ApiTokenMetadata } from "../model/apiToken";
import type { App } from "../model/app";
import {
  DEFAULT_AUTO_DISABLE_POLICY,
  type AutoDisablePolicy,
} from "../model/autoDisable";
import type { Deployment } from "../model/deployment";
import { DEFAULT_FRAMEWORK } from "../model/framework";
import { isAppPlatform } from "../model/platform";
import type {
  RoleBinding,
  RoleDefinition,
  RoleBindingRestriction,
  RoleRef,
  TeamAccess,
  TeamInvitation,
} from "../model/iam";
import type {
  FailureCodeBreakdown,
  FailureDistribution,
  FailureDistributionEntry,
  FailureEventPage,
  ReleaseDelivery,
  ReleaseMetrics,
} from "../model/metrics";
import type { MonthlyActiveDevices } from "../model/monthlyActiveDevices";
import type {
  BinaryVersionCurrentRelease,
  BinaryVersionDeliveryChange,
  BinaryVersionDeliveryReleaseRef,
  BinaryVersionListEntry,
  BinaryVersionPlatform,
  BinaryVersionReconcile,
  BinaryVersionRecord,
  BinaryVersionSource,
  BinaryVersionValueSource,
} from "../model/binaryVersion";
import type { Release, ReleaseJob, ReleaseTarget } from "../model/release";
import type { Team } from "../model/team";
import type {
  DeploymentTimeseries,
  TimeseriesPoint,
} from "../model/timeseries";
import type { User } from "../model/user";
import type {
  AppWithDeploymentsResponse,
  BinaryVersionRemoveResponse,
  BinaryVersionsListResponse,
  CliAuthorizationBody,
  CliAuthorizationResponse,
  DeploymentClearResponse,
  IamInvitationCreateBody,
  IamRoleBindingCreateBody,
  IamRoleBindingUpdateBody,
  IamUserProvisionBody,
  IamUserProvisionResponse,
  IamUserTokenRotateBody,
  IamUserTokenRotateResponse,
  InvitationCreateResponse,
  RoleBindingCreateResponse,
  OAuthCallbackBody,
  OAuthRefreshBody,
  OAuthWebConfig,
  RefreshResponse,
  ReleaseCreationWarning,
  ReleaseLifecycleResponse,
  ReleaseListItem,
  ReleaseMetricsDetail,
  ReleaseMetricsEntry,
  ReleaseReadResponse,
  ReleasesListResponse,
  ReleasePatchResponse,
  SessionResponse,
  SessionUser,
  ServerStatus,
  ServerStatusProbe,
} from "./types";

export interface TeamWire {
  created_at: string;
  id: string;
  name: string;
  status: Team["status"];
  updated_at: string;
}

export interface AppWire {
  created_at: string;
  /** Absent on servers that predate the field — see fromAppWire. */
  framework?: string;
  id: string;
  name: string;
  /** Absent on servers that predate the field: read as not set. */
  platform?: string | null;
  require_code_signing: boolean;
  team_id: string;
  updated_at: string;
}

export interface AutoDisablePolicyWire {
  disable_threshold: number | null;
  enabled: boolean;
  min_age_minutes: number;
  min_reports: number;
  warning_threshold: number | null;
}

export interface DeploymentWire {
  app_id: string;
  phased_rollout?: Deployment["phasedRollout"];
  auto_disable?: AutoDisablePolicyWire;
  created_at: string;
  deployment_key: string;
  id: string;
  name: string;
  /** Absent from a server that predates protected deployments. */
  protected?: boolean;
  team_id: string;
  updated_at: string;
}

export interface ReleaseWire {
  app_id: string;
  phased_rollout?: Release["phasedRollout"];
  auto_disabled_at?: string | null;
  auto_disabled_reports?: number | null;
  auto_disabled_rate?: number | null;
  created_at: string;
  created_by: string | null;
  deployment_id: string;
  failure_reason: string | null;
  failure_stage: string | null;
  fingerprint: string | null;
  fingerprint_engine?: string | null;
  id: string;
  is_mandatory: boolean;
  processing_attempt_count: number;
  processing_finished_at: string | null;
  processing_started_at: string | null;
  release_label: string;
  release_notes: string | null;
  rollback_of: string | null;
  rollout_percentage: number;
  signature: string | null;
  signature_hash_algorithm: string | null;
  status: Release["status"];
  target_binary_version: string;
  target_package_hash: string | null;
  team_id: string;
  updated_at: string;
}

export interface ReleaseJobWire {
  attempt_count: number;
  claim_generation: number;
  created_at: string;
  deployment_id: string;
  failure_reason: string | null;
  failure_stage: string | null;
  id: string;
  last_heartbeat_at: string | null;
  lease_expires_at: string | null;
  max_total_attempts: number;
  release_id: string;
  requested_by: string | null;
  status: ReleaseJob["status"];
  trigger_type: ReleaseJob["triggerType"];
  updated_at: string;
}

export interface ApiTokenWire {
  created_at: string;
  display_name: string;
  expires_at: string | null;
  id: string;
  last_used_at: string | null;
  masked_prefix: string;
}

export interface UserWire {
  created_at: string;
  display_name: string | null;
  email: string;
  id: string;
  oauth_provider: string | null;
  oauth_subject: string | null;
  status: User["status"];
  updated_at: string;
}

export interface SessionUserWire {
  created_at: string;
  display_name: string | null;
  email: string;
  id: string;
}

export interface SessionWireResponse {
  access_token: string;
  access_token_expires_at: string;
  refresh_token: string;
  refresh_token_expires_at: string;
  user: SessionUserWire;
}

export interface CliAuthorizationWireResponse {
  code: string;
  expires_in_seconds: number;
}

export interface RefreshWireResponse {
  access_token: string;
  access_token_expires_at: string;
  refresh_token: string;
  refresh_token_expires_at: string;
}

export interface OAuthWebConfigProviderWire {
  /** Absolute URL, or a same-origin absolute path (local-dev consent route). */
  authorize_endpoint: string;
  client_id: string;
  provider: string;
  /** "" = omit the scope param on the authorize URL. */
  scopes: string;
}

export interface OAuthWebConfigWire {
  /** Optional; absent = normal mode. */
  mode?: string;
  providers: OAuthWebConfigProviderWire[];
}

export interface RoleWire {
  display_name: string;
  id: string;
  is_system: boolean;
  key: string;
  permissions: RoleDefinition["permissions"];
}

export interface RoleRefWire {
  display_name: string;
  id: string;
  key: string;
}

export interface RoleBindingWire {
  created_at: string;
  created_by: string | null;
  id: string;
  principal_type: "user";
  /** Only on `GET /v1/iam/role-bindings`; absent from the mutation responses. */
  restriction?: {
    blocked: RoleBindingRestriction["blocked"];
    code: RoleBindingRestriction["code"];
    detail: string;
  } | null;
  role: RoleRefWire;
  scope: {
    id: string;
    type: "team" | "app";
  };
  /** Absent on a server that predates app-scoped roles. */
  app?: { id: string; name: string } | null;
  user: {
    display_name: string | null;
    email: string;
    id: string;
    owner_team_id: string | null;
  };
}

export interface InvitationWire {
  accepted_at: string | null;
  accepted_by: string | null;
  created_at: string;
  created_by: string | null;
  email: string | null;
  expires_at: string;
  github_handle: string | null;
  id: string;
  revoked_at: string | null;
  revoked_by: string | null;
  role: RoleRefWire;
  /** Absent on a server that predates app-scoped roles. */
  app?: { id: string; name: string } | null;
  role_binding_id: string | null;
  status: TeamInvitation["status"];
  team_id: string;
}

export interface ReleaseMetricsWire {
  active: number;
  downloaded: number;
  failed: number;
  failure_reasons: Record<string, number>;
  /** Sent by the server; the dashboard does not read it. */
  failure_reason_detail_counts?: Record<string, number>;
  /** Absent on servers older than failure-subtype aggregation. */
  failure_subtypes?: Record<string, Record<string, number>>;
  /** Per reason, failures without a valid subtype; absent on older servers. */
  failure_subtype_unspecified_counts?: Record<string, number>;
  installed: number;
  success: number;
}

export interface ReleaseDeliveryLaneWire {
  downloads: number;
  size_bytes: number | null;
}

export interface ReleaseDeliveryWire {
  /** Absent from a server older than the embedded-bundle split. */
  embedded_patch?: ReleaseDeliveryLaneWire;
  full_bundle: ReleaseDeliveryLaneWire;
  patch: ReleaseDeliveryLaneWire & {
    from_release_label: string | null;
  };
}

export interface FailureDistributionEntryWire {
  count: number;
  value: string;
}

export interface FailureCodeWire {
  code: string | null;
  count: number;
  first_seen_at: string;
  last_seen_at: string;
}

export interface FailureCodesWireResponse {
  codes: FailureCodeWire[];
}

export interface FailureDistributionWireResponse {
  exit_reasons: FailureDistributionEntryWire[];
  messages: FailureDistributionEntryWire[];
  total: number;
}

export interface FailureEventWire {
  android_previous_process_exit: string | null;
  device_id: string;
  emitted_at: string;
  id: string;
  message: string | null;
}

export interface FailureEventsWireResponse {
  events: FailureEventWire[];
  next_cursor: string | null;
}

export interface ReleaseMetricsRowWire {
  delivery?: ReleaseDeliveryWire;
  metrics: ReleaseMetricsWire;
  release_id: string;
  release_label: string;
  target_binary_version: string;
  target_package_hash: string | null;
}

export interface TeamsListWireResponse {
  teams: TeamWire[];
}

export interface TeamWireResponse {
  team: TeamWire;
}

export interface TeamAccessWire {
  /** Absent on a server that predates app-scoped roles. */
  apps?: Array<{
    app_id: string;
    app_name: string;
    permissions: TeamAccess["permissions"];
    roles: RoleRefWire[];
  }>;
  permissions: TeamAccess["permissions"];
  roles: RoleRefWire[];
  team_id: string;
}

export interface TeamAccessWireResponse {
  access: TeamAccessWire;
}

export interface AppsListWireResponse {
  apps: AppWire[];
}

export interface AppWireResponse {
  app: AppWire;
}

export interface AppWithDeploymentsWireResponse {
  app: AppWire;
  deployments: DeploymentWire[];
}

export interface DeploymentsListWireResponse {
  deployments: DeploymentWire[];
}

export interface DeploymentWireResponse {
  deployment: DeploymentWire;
}

export interface DeploymentClearWireResponse {
  deleted_release_count: number;
  deployment: DeploymentWire;
}

export interface ReleaseListItemWire {
  job: ReleaseJobWire | null;
  metrics?: ReleaseMetricsWire;
  release: ReleaseWire;
}

export interface ReleasesListWireResponse {
  pagination: ReleasesListResponse["pagination"];
  releases: ReleaseListItemWire[];
}

export interface ReleaseTargetWire {
  binary_version: string;
  delivered: boolean;
  resolution_source: "explicit" | "fingerprint";
  stored_fingerprint_matches: boolean | null;
  stored_source: BinaryVersionSource | null;
}

export interface ReleaseReadWireResponse {
  job: ReleaseJobWire | null;
  release: ReleaseWire;
  targets?: ReleaseTargetWire[];
}

export interface BinaryVersionWire {
  artifact_sha256: string | null;
  binary_version: string;
  build_number: string | null;
  build_time: string | null;
  checkout_commit: string | null;
  checkout_dirty: boolean | null;
  created_at: string;
  deployment_id: string;
  // Absent from a server that predates embedded bundle registration.
  embedded_bundle_size?: number | null;
  embedded_file_count?: number | null;
  embedded_package_hash?: string | null;
  engine: string | null;
  expansion_floor: string | null;
  fingerprint: string | null;
  fingerprint_source: BinaryVersionValueSource | null;
  id: string;
  // Absent from a server that does not record the store build's platform.
  platform?: BinaryVersionPlatform | null;
  registered_by: string | null;
  source: BinaryVersionSource;
  updated_at: string;
  version_source: BinaryVersionValueSource | null;
}

export interface BinaryVersionListEntryWire extends BinaryVersionWire {
  current_release: {
    created_at: string;
    id: string;
    release_label: string;
    status: string;
    target_package_hash: string | null;
  } | null;
  registered_by_email: string | null;
}

export interface BinaryVersionsListWireResponse {
  binary_versions: BinaryVersionListEntryWire[];
}

export interface BinaryVersionDeliveryReleaseRefWire {
  id: string;
  is_mandatory: boolean;
  release_label: string;
}

export interface BinaryVersionDeliveryChangeWire {
  binary_version: string;
  fallback: {
    after: BinaryVersionDeliveryReleaseRefWire | null;
    before: BinaryVersionDeliveryReleaseRefWire | null;
  };
  head: {
    after: BinaryVersionDeliveryReleaseRefWire | null;
    before: BinaryVersionDeliveryReleaseRefWire | null;
  };
}

export interface BinaryVersionReconcileWire {
  chain_changes: {
    added: BinaryVersionDeliveryReleaseRefWire[];
    binary_version: string;
    removed: BinaryVersionDeliveryReleaseRefWire[];
  }[];
  release: BinaryVersionDeliveryReleaseRefWire;
}

export interface BinaryVersionRemoveWireResponse {
  delivery_changes: BinaryVersionDeliveryChangeWire[];
  job: ReleaseJobWire | null;
  preview_token: string;
  previous: BinaryVersionWire;
  reconcile: BinaryVersionReconcileWire | null;
}

export interface ReleasePatchWireResponse {
  job: ReleaseJobWire;
  release: ReleaseWire;
  warnings?: ReleaseCreationWarningWire[];
}

export type ReleaseCreationWarningWire =
  | {
      code: "duplicate-release";
      detail: string;
    }
  | {
      code: "fingerprint-disagreement";
      detail: string;
      binary_version: string;
      stored_fingerprint: string;
      stored_source?: BinaryVersionSource | null;
      stored_engine?: string | null;
      release_fingerprint: string;
      release_engine?: string | null;
    };

export interface ReleaseLifecycleWireResponse {
  job: ReleaseJobWire;
  release: ReleaseWire;
  warnings?: ReleaseCreationWarningWire[];
}

export interface DeploymentMetricsWireResponse {
  pagination: ReleasesListResponse["pagination"];
  releases: ReleaseMetricsRowWire[];
}

export interface ReleaseBinaryVersionMetricsWire {
  binary_version: string | null;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
  /** Absent from servers older than server-computed success rates. */
  success_rate?: number | null;
}

export interface ReleaseMetricsWireResponse {
  /** Absent from servers older than the per-binary breakdown. */
  binary_versions?: ReleaseBinaryVersionMetricsWire[];
  release: ReleaseMetricsRowWire;
}

export interface TimeseriesPointWire {
  active_devices: number;
  bucket_start: string;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
}

export interface TimeseriesSeriesWire {
  /** Absent from servers older than the range summary. */
  cumulative_success?: number[] | null;
  points: TimeseriesPointWire[];
  release_id: string | null;
  release_label: string | null;
  target_package_hash: string | null;
}

export interface DeploymentTimeseriesWireResponse {
  /** Absent from servers older than the binary version filter. */
  binary_versions?: string[];
  bucket: "day";
  from: string;
  /** Null when nothing was precomputed; absent from older servers. */
  refreshed_at?: string | null;
  series: TimeseriesSeriesWire[];
  series_truncated: boolean;
  /** Absent from servers older than the range summary. */
  summary?: {
    totals: {
      downloaded: number;
      failed: number;
      installed: number;
      success: number;
      success_rate: number | null;
    };
  };
  to: string;
  totals: TimeseriesPointWire[];
  /** Absent from servers older than the range summary. */
  unlisted_series?: "no_events" | "unavailable";
}

export interface MonthlyActiveDevicesWire {
  data_through: string | null;
  months: {
    active_devices: number;
    first_day: string;
    month: string;
  }[];
}

export interface RolesListWireResponse {
  roles: RoleWire[];
}

export interface RoleBindingsListWireResponse {
  role_bindings: RoleBindingWire[];
}

export interface InvitationsListWireResponse {
  invitations: InvitationWire[];
}

export interface RoleBindingCreateWireResponse {
  /** Whether this call inserted the binding. Only on POST; absent from PATCH. */
  created?: boolean;
  role_binding: RoleBindingWire;
}

export type InvitationCreateWireResponse =
  | {
      /** Whether this call created something: an invitation or a binding. */
      created?: boolean;
      invitation: InvitationWire;
      outcome: "pending";
    }
  | {
      created?: boolean;
      invitation: InvitationWire;
      outcome: "accepted_existing_user";
      role_binding: RoleBindingWire;
    }
  | {
      created?: boolean;
      invitation: null;
      outcome: "already_granted";
      role_binding: RoleBindingWire;
    };

export interface IamUserProvisionWireResponse {
  api_token: ApiTokenWire;
  role_binding: RoleBindingWire;
  token: string;
  user: IamUserProvisionResponse["user"];
}

export interface IamUserTokenRotateWireResponse {
  api_token: ApiTokenWire;
  revoked_api_token_count: number;
  token: string;
  user: {
    email: string;
    id: string;
    owner_team_id: string | null;
  };
}

export interface MeWireResponse {
  user: UserWire;
}

export interface ApiTokensListWireResponse {
  api_tokens: ApiTokenWire[];
}

export interface ApiTokenCreateWireResponse {
  api_token: ApiTokenWire;
  token: string;
}

export interface RevokeAllCredentialsWireResponse {
  revoked_api_token_count: number;
  revoked_session_count: number;
}

export function fromTeamWire(team: TeamWire): Team {
  return {
    createdAt: team.created_at,
    id: team.id,
    name: team.name,
    status: team.status,
    updatedAt: team.updated_at,
  };
}

export function fromTeamAccessWire(access: TeamAccessWire): TeamAccess {
  return {
    apps: (access.apps ?? []).map((app) => ({
      appId: app.app_id,
      appName: app.app_name,
      permissions: app.permissions,
      roles: app.roles.map(fromRoleRefWire),
    })),
    permissions: access.permissions,
    roles: access.roles.map(fromRoleRefWire),
    teamId: access.team_id,
  };
}

export function fromAppWire(app: AppWire): App {
  return {
    createdAt: app.created_at,
    // A server older than the field only ever hosted React Native clients.
    framework: app.framework ?? DEFAULT_FRAMEWORK,
    id: app.id,
    name: app.name,
    platform: isAppPlatform(app.platform) ? app.platform : null,
    requireCodeSigning: app.require_code_signing,
    teamId: app.team_id,
    updatedAt: app.updated_at,
  };
}

function fromAutoDisableWire(
  policy: Partial<AutoDisablePolicyWire> | undefined,
): AutoDisablePolicy {
  const defaults = DEFAULT_AUTO_DISABLE_POLICY;
  return {
    disableThreshold:
      policy?.disable_threshold === undefined
        ? defaults.disableThreshold
        : policy.disable_threshold,
    enabled: policy?.enabled === true,
    minAgeMinutes: policy?.min_age_minutes ?? defaults.minAgeMinutes,
    minReports: policy?.min_reports ?? defaults.minReports,
    warningThreshold:
      policy?.warning_threshold === undefined
        ? defaults.warningThreshold
        : policy.warning_threshold,
  };
}

export function toAutoDisableWire(policy: AutoDisablePolicy): AutoDisablePolicyWire {
  return {
    disable_threshold: policy.disableThreshold,
    enabled: policy.enabled,
    min_age_minutes: policy.minAgeMinutes,
    min_reports: policy.minReports,
    warning_threshold: policy.warningThreshold,
  };
}

export function fromDeploymentWire(deployment: DeploymentWire): Deployment {
  return {
    appId: deployment.app_id,
    phasedRollout: deployment.phased_rollout,
    autoDisable: fromAutoDisableWire(deployment.auto_disable),
    createdAt: deployment.created_at,
    deploymentKey: deployment.deployment_key,
    id: deployment.id,
    name: deployment.name,
    protected: deployment.protected ?? false,
    teamId: deployment.team_id,
    updatedAt: deployment.updated_at,
  };
}

export function fromReleaseWire(release: ReleaseWire): Release {
  return {
    appId: release.app_id,
    phasedRollout: release.phased_rollout,
    autoDisabledAt: release.auto_disabled_at ?? null,
    autoDisabledReports: release.auto_disabled_reports ?? null,
    autoDisabledRate: release.auto_disabled_rate ?? null,
    createdAt: release.created_at,
    createdBy: release.created_by,
    deploymentId: release.deployment_id,
    failureReason: release.failure_reason,
    failureStage: release.failure_stage,
    fingerprint: release.fingerprint,
    fingerprintEngine: release.fingerprint_engine ?? null,
    id: release.id,
    isMandatory: release.is_mandatory,
    processingAttemptCount: release.processing_attempt_count,
    processingFinishedAt: release.processing_finished_at,
    processingStartedAt: release.processing_started_at,
    releaseLabel: release.release_label,
    releaseNotes: release.release_notes,
    rollbackOf: release.rollback_of,
    rolloutPercentage: release.rollout_percentage,
    signature: release.signature,
    signatureHashAlgorithm: release.signature_hash_algorithm,
    status: release.status,
    targetBinaryVersion: release.target_binary_version,
    targetPackageHash: release.target_package_hash,
    teamId: release.team_id,
    updatedAt: release.updated_at,
  };
}

export function fromReleaseJobWire(job: ReleaseJobWire): ReleaseJob {
  return {
    attemptCount: job.attempt_count,
    claimGeneration: job.claim_generation,
    createdAt: job.created_at,
    deploymentId: job.deployment_id,
    failureReason: job.failure_reason,
    failureStage: job.failure_stage,
    id: job.id,
    lastHeartbeatAt: job.last_heartbeat_at,
    leaseExpiresAt: job.lease_expires_at,
    maxTotalAttempts: job.max_total_attempts,
    releaseId: job.release_id,
    requestedBy: job.requested_by,
    status: job.status,
    triggerType: job.trigger_type,
    updatedAt: job.updated_at,
  };
}

export function fromApiTokenWire(apiToken: ApiTokenWire): ApiTokenMetadata {
  return {
    createdAt: apiToken.created_at,
    displayName: apiToken.display_name,
    expiresAt: apiToken.expires_at,
    id: apiToken.id,
    lastUsedAt: apiToken.last_used_at,
    maskedPrefix: apiToken.masked_prefix,
  };
}

export function fromUserWire(user: UserWire): User {
  return {
    createdAt: user.created_at,
    displayName: user.display_name,
    email: user.email,
    id: user.id,
    oauthProvider: user.oauth_provider,
    oauthSubject: user.oauth_subject,
    status: user.status,
    updatedAt: user.updated_at,
  };
}

export function fromSessionUserWire(user: SessionUserWire): SessionUser {
  return {
    createdAt: user.created_at,
    displayName: user.display_name,
    email: user.email,
    id: user.id,
  };
}

export function fromSessionWire(response: SessionWireResponse): SessionResponse {
  return {
    accessToken: response.access_token,
    accessTokenExpiresAt: response.access_token_expires_at,
    refreshToken: response.refresh_token,
    refreshTokenExpiresAt: response.refresh_token_expires_at,
    user: fromSessionUserWire(response.user),
  };
}

export function fromRefreshWire(response: RefreshWireResponse): RefreshResponse {
  return {
    accessToken: response.access_token,
    accessTokenExpiresAt: response.access_token_expires_at,
    refreshToken: response.refresh_token,
    refreshTokenExpiresAt: response.refresh_token_expires_at,
  };
}

export function fromOAuthWebConfigWire(
  config: OAuthWebConfigWire,
): OAuthWebConfig {
  return {
    ...(config.mode === undefined ? {} : { mode: config.mode }),
    providers: config.providers.map((provider) => ({
      authorizeEndpoint: provider.authorize_endpoint,
      clientId: provider.client_id,
      provider: provider.provider,
      scopes: provider.scopes,
    })),
  };
}

export function fromRoleWire(role: RoleWire): RoleDefinition {
  return {
    displayName: role.display_name,
    id: role.id,
    isSystem: role.is_system,
    key: role.key,
    permissions: role.permissions,
  };
}

export function fromRoleRefWire(role: RoleRefWire): RoleRef {
  return {
    displayName: role.display_name,
    id: role.id,
    key: role.key,
  };
}

export function fromRoleBindingWire(
  roleBinding: RoleBindingWire,
): RoleBinding {
  return {
    app: roleBinding.app ?? null,
    createdAt: roleBinding.created_at,
    createdBy: roleBinding.created_by,
    id: roleBinding.id,
    principalType: roleBinding.principal_type,
    role: fromRoleRefWire(roleBinding.role),
    scope: { id: roleBinding.scope.id, type: roleBinding.scope.type },
    user: {
      displayName: roleBinding.user.display_name,
      email: roleBinding.user.email,
      id: roleBinding.user.id,
      ownerTeamId: roleBinding.user.owner_team_id,
    },
    ...(roleBinding.restriction === undefined
      ? {}
      : {
          restriction:
            roleBinding.restriction === null
              ? null
              : {
                  blocked: [...roleBinding.restriction.blocked],
                  code: roleBinding.restriction.code,
                  detail: roleBinding.restriction.detail,
                },
        }),
  };
}

export function fromInvitationWire(invitation: InvitationWire): TeamInvitation {
  return {
    acceptedAt: invitation.accepted_at,
    acceptedBy: invitation.accepted_by,
    app: invitation.app ?? null,
    createdAt: invitation.created_at,
    createdBy: invitation.created_by,
    email: invitation.email,
    expiresAt: invitation.expires_at,
    githubHandle: invitation.github_handle,
    id: invitation.id,
    revokedAt: invitation.revoked_at,
    revokedBy: invitation.revoked_by,
    role: fromRoleRefWire(invitation.role),
    roleBindingId: invitation.role_binding_id,
    status: invitation.status,
    teamId: invitation.team_id,
  };
}

export function fromReleaseMetricsWire(
  metrics: ReleaseMetricsWire,
): ReleaseMetrics {
  return {
    active: metrics.active,
    downloaded: metrics.downloaded,
    failed: metrics.failed,
    failureReasons: metrics.failure_reasons,
    failureSubtypes: metrics.failure_subtypes ?? {},
    failureSubtypeUnspecifiedCounts:
      metrics.failure_subtype_unspecified_counts ?? null,
    installed: metrics.installed,
    success: metrics.success,
  };
}

export function fromFailureCodesWire(
  response: FailureCodesWireResponse,
): FailureCodeBreakdown[] {
  return response.codes.map((code) => ({
    code: code.code,
    count: code.count,
    firstSeenAt: code.first_seen_at,
    lastSeenAt: code.last_seen_at,
  }));
}

export function fromFailureDistributionWire(
  response: FailureDistributionWireResponse,
): FailureDistribution {
  return {
    exitReasons: response.exit_reasons.map(fromFailureDistributionEntryWire),
    messages: response.messages.map(fromFailureDistributionEntryWire),
    total: response.total,
  };
}

function fromFailureDistributionEntryWire(
  entry: FailureDistributionEntryWire,
): FailureDistributionEntry {
  return { count: entry.count, value: entry.value };
}

export function fromFailureEventsWire(
  response: FailureEventsWireResponse,
): FailureEventPage {
  return {
    events: response.events.map((event) => ({
      androidPreviousProcessExit: event.android_previous_process_exit,
      deviceId: event.device_id,
      emittedAt: event.emitted_at,
      id: event.id,
      message: event.message,
    })),
    nextCursor: response.next_cursor,
  };
}

export function fromReleaseMetricsRowWire(
  row: ReleaseMetricsRowWire,
): ReleaseMetricsEntry {
  return {
    delivery: row.delivery ? fromReleaseDeliveryWire(row.delivery) : null,
    metrics: fromReleaseMetricsWire(row.metrics),
    releaseId: row.release_id,
    releaseLabel: row.release_label,
    targetBinaryVersion: row.target_binary_version,
    targetPackageHash: row.target_package_hash,
  };
}

export function fromReleaseMetricsWireResponse(
  response: ReleaseMetricsWireResponse,
): ReleaseMetricsDetail {
  return {
    ...fromReleaseMetricsRowWire(response.release),
    binaryVersions: (response.binary_versions ?? []).map((row) => ({
      binaryVersion: row.binary_version,
      downloaded: row.downloaded,
      failed: row.failed,
      installed: row.installed,
      success: row.success,
      successRate: row.success_rate ?? null,
    })),
  };
}

function fromReleaseDeliveryWire(
  delivery: ReleaseDeliveryWire,
): ReleaseDelivery {
  return {
    embeddedPatch: delivery.embedded_patch
      ? {
          downloads: delivery.embedded_patch.downloads,
          sizeBytes: delivery.embedded_patch.size_bytes,
        }
      : null,
    fullBundle: {
      downloads: delivery.full_bundle.downloads,
      sizeBytes: delivery.full_bundle.size_bytes,
    },
    patch: {
      downloads: delivery.patch.downloads,
      fromReleaseLabel: delivery.patch.from_release_label,
      sizeBytes: delivery.patch.size_bytes,
    },
  };
}

export function fromDeploymentTimeseriesWire(
  response: DeploymentTimeseriesWireResponse,
): DeploymentTimeseries {
  return {
    binaryVersions: response.binary_versions ?? [],
    bucket: response.bucket,
    from: response.from,
    refreshedAt: response.refreshed_at ?? null,
    series: response.series.map((series) => ({
      cumulativeSuccess: series.cumulative_success ?? null,
      points: series.points.map(fromTimeseriesPointWire),
      releaseId: series.release_id,
      releaseLabel: series.release_label,
      targetPackageHash: series.target_package_hash,
    })),
    seriesTruncated: response.series_truncated,
    summary: response.summary
      ? {
          totals: {
            downloaded: response.summary.totals.downloaded,
            failed: response.summary.totals.failed,
            installed: response.summary.totals.installed,
            success: response.summary.totals.success,
            successRate: response.summary.totals.success_rate,
          },
        }
      : null,
    to: response.to,
    totals: response.totals.map(fromTimeseriesPointWire),
    unlistedSeries: response.unlisted_series ?? null,
  };
}

function fromTimeseriesPointWire(point: TimeseriesPointWire): TimeseriesPoint {
  return {
    activeDevices: point.active_devices,
    bucketStart: point.bucket_start,
    downloaded: point.downloaded,
    failed: point.failed,
    installed: point.installed,
    success: point.success,
  };
}

export function fromMonthlyActiveDevicesWire(
  response: MonthlyActiveDevicesWire,
): MonthlyActiveDevices {
  return {
    dataThrough: response.data_through,
    months: response.months.map((row) => ({
      activeDevices: row.active_devices,
      firstDay: row.first_day,
      month: row.month,
    })),
  };
}

export function fromAppWithDeploymentsWireResponse(
  response: AppWithDeploymentsWireResponse,
): AppWithDeploymentsResponse {
  return {
    app: fromAppWire(response.app),
    deployments: response.deployments.map(fromDeploymentWire),
  };
}

export function fromDeploymentClearWireResponse(
  response: DeploymentClearWireResponse,
): DeploymentClearResponse {
  return {
    deletedReleaseCount: response.deleted_release_count,
    deployment: fromDeploymentWire(response.deployment),
  };
}

export function fromReleaseListItemWire(
  item: ReleaseListItemWire,
): ReleaseListItem {
  return {
    job: item.job ? fromReleaseJobWire(item.job) : null,
    ...(item.metrics ? { metrics: fromReleaseMetricsWire(item.metrics) } : {}),
    release: fromReleaseWire(item.release),
  };
}

export function fromReleasesListWireResponse(
  response: ReleasesListWireResponse,
): ReleasesListResponse {
  return {
    pagination: response.pagination,
    releases: response.releases.map(fromReleaseListItemWire),
  };
}

export function fromReleaseTargetWire(target: ReleaseTargetWire): ReleaseTarget {
  return {
    binaryVersion: target.binary_version,
    delivered: target.delivered,
    resolutionSource: target.resolution_source,
    storedFingerprintMatches: target.stored_fingerprint_matches,
    storedSource: target.stored_source,
  };
}

export function fromReleaseReadWireResponse(
  response: ReleaseReadWireResponse,
): ReleaseReadResponse {
  return {
    job: response.job ? fromReleaseJobWire(response.job) : null,
    release: fromReleaseWire(response.release),
    targets: (response.targets ?? []).map(fromReleaseTargetWire),
  };
}

function fromBinaryVersionWire(record: BinaryVersionWire): BinaryVersionRecord {
  return {
    artifactSha256: record.artifact_sha256,
    binaryVersion: record.binary_version,
    buildNumber: record.build_number,
    buildTime: record.build_time,
    checkoutCommit: record.checkout_commit,
    checkoutDirty: record.checkout_dirty,
    createdAt: record.created_at,
    deploymentId: record.deployment_id,
    embeddedBundleSize: record.embedded_bundle_size ?? null,
    embeddedFileCount: record.embedded_file_count ?? null,
    embeddedPackageHash: record.embedded_package_hash ?? null,
    engine: record.engine,
    expansionFloor: record.expansion_floor,
    fingerprint: record.fingerprint,
    fingerprintSource: record.fingerprint_source,
    id: record.id,
    platform: record.platform ?? null,
    registeredBy: record.registered_by,
    source: record.source,
    updatedAt: record.updated_at,
    versionSource: record.version_source,
  };
}

function fromBinaryVersionListEntryWire(
  entry: BinaryVersionListEntryWire,
): BinaryVersionListEntry {
  const currentRelease: BinaryVersionCurrentRelease | null =
    entry.current_release === null
      ? null
      : {
          createdAt: entry.current_release.created_at,
          id: entry.current_release.id,
          releaseLabel: entry.current_release.release_label,
          status: entry.current_release.status,
          targetPackageHash: entry.current_release.target_package_hash,
        };
  return {
    ...fromBinaryVersionWire(entry),
    currentRelease,
    registeredByEmail: entry.registered_by_email,
  };
}

export function fromBinaryVersionsListWireResponse(
  response: BinaryVersionsListWireResponse,
): BinaryVersionsListResponse {
  return {
    binaryVersions: response.binary_versions.map(fromBinaryVersionListEntryWire),
  };
}

function fromReleaseRefWire(
  ref: BinaryVersionDeliveryReleaseRefWire,
): BinaryVersionDeliveryReleaseRef {
  return {
    id: ref.id,
    isMandatory: ref.is_mandatory,
    releaseLabel: ref.release_label,
  };
}

function fromDeliveryReleaseRefWire(
  ref: BinaryVersionDeliveryReleaseRefWire | null,
): BinaryVersionDeliveryReleaseRef | null {
  return ref === null ? null : fromReleaseRefWire(ref);
}

function fromReconcileWire(
  reconcile: BinaryVersionReconcileWire | null,
): BinaryVersionReconcile | null {
  if (reconcile === null) {
    return null;
  }

  return {
    chainChanges: reconcile.chain_changes.map((change) => ({
      added: change.added.map(fromReleaseRefWire),
      binaryVersion: change.binary_version,
      removed: change.removed.map(fromReleaseRefWire),
    })),
    release: fromReleaseRefWire(reconcile.release),
  };
}

function fromDeliveryChangeWire(
  change: BinaryVersionDeliveryChangeWire,
): BinaryVersionDeliveryChange {
  return {
    binaryVersion: change.binary_version,
    fallback: {
      after: fromDeliveryReleaseRefWire(change.fallback.after),
      before: fromDeliveryReleaseRefWire(change.fallback.before),
    },
    head: {
      after: fromDeliveryReleaseRefWire(change.head.after),
      before: fromDeliveryReleaseRefWire(change.head.before),
    },
  };
}

export function fromBinaryVersionRemoveWireResponse(
  response: BinaryVersionRemoveWireResponse,
): BinaryVersionRemoveResponse {
  return {
    deliveryChanges: response.delivery_changes.map(fromDeliveryChangeWire),
    job: response.job ? fromReleaseJobWire(response.job) : null,
    previewToken: response.preview_token,
    previous: fromBinaryVersionWire(response.previous),
    reconcile: fromReconcileWire(response.reconcile),
  };
}

export function fromReleasePatchWireResponse(
  response: ReleasePatchWireResponse,
): ReleasePatchResponse {
  return {
    job: fromReleaseJobWire(response.job),
    release: fromReleaseWire(response.release),
    ...(response.warnings
      ? { warnings: response.warnings.map(fromReleaseCreationWarningWire) }
      : {}),
  };
}

function fromReleaseCreationWarningWire(
  warning: ReleaseCreationWarningWire,
): ReleaseCreationWarning {
  if (warning.code === "fingerprint-disagreement") {
    return {
      binaryVersion: warning.binary_version,
      code: warning.code,
      detail: warning.detail,
      releaseEngine: warning.release_engine ?? null,
      releaseFingerprint: warning.release_fingerprint,
      storedEngine: warning.stored_engine ?? null,
      storedFingerprint: warning.stored_fingerprint,
      storedSource: warning.stored_source ?? null,
    };
  }

  return {
    code: warning.code,
    detail: warning.detail,
  };
}

export function fromReleaseLifecycleWireResponse(
  response: ReleaseLifecycleWireResponse,
): ReleaseLifecycleResponse {
  return {
    job: fromReleaseJobWire(response.job),
    release: fromReleaseWire(response.release),
    ...(response.warnings
      ? { warnings: response.warnings.map(fromReleaseCreationWarningWire) }
      : {}),
  };
}

export function fromInvitationCreateWireResponse(
  response: InvitationCreateWireResponse,
): InvitationCreateResponse {
  // `created` is copied only when the server sent it: an absent value is
  // "not said", never "not created".
  const created =
    response.created === undefined ? {} : { created: response.created };

  if (response.outcome === "pending") {
    return {
      ...created,
      invitation: fromInvitationWire(response.invitation),
      outcome: response.outcome,
    };
  }

  return {
    ...created,
    invitation: response.invitation
      ? fromInvitationWire(response.invitation)
      : null,
    outcome: response.outcome,
    roleBinding: fromRoleBindingWire(response.role_binding),
  } as InvitationCreateResponse;
}

export function fromRoleBindingCreateWireResponse(
  response: RoleBindingCreateWireResponse,
): RoleBindingCreateResponse {
  return {
    ...(response.created === undefined ? {} : { created: response.created }),
    roleBinding: fromRoleBindingWire(response.role_binding),
  };
}

export function fromIamUserProvisionWireResponse(
  response: IamUserProvisionWireResponse,
): IamUserProvisionResponse {
  return {
    apiToken: fromApiTokenWire(response.api_token),
    roleBinding: fromRoleBindingWire(response.role_binding),
    token: response.token,
    user: response.user,
  };
}

export function fromIamUserTokenRotateWireResponse(
  response: IamUserTokenRotateWireResponse,
): IamUserTokenRotateResponse {
  return {
    apiToken: fromApiTokenWire(response.api_token),
    revokedApiTokenCount: response.revoked_api_token_count,
    token: response.token,
    user: {
      email: response.user.email,
      id: response.user.id,
      ownerTeamId: response.user.owner_team_id,
    },
  };
}

export function fromApiTokenCreateWireResponse(
  response: ApiTokenCreateWireResponse,
) {
  return {
    apiToken: fromApiTokenWire(response.api_token),
    token: response.token,
  };
}

export function toCliAuthorizationWireBody(body: CliAuthorizationBody) {
  return {
    code_challenge: body.codeChallenge,
    port: body.port,
  };
}

export function fromCliAuthorizationWire(
  response: CliAuthorizationWireResponse,
): CliAuthorizationResponse {
  return {
    code: response.code,
    expiresInSeconds: response.expires_in_seconds,
  };
}

export function toOAuthCallbackWireBody(body: OAuthCallbackBody) {
  return {
    code: body.code,
    code_verifier: body.codeVerifier,
    provider: body.provider,
    redirect_uri: body.redirectUri,
  };
}

export function toOAuthRefreshWireBody(body: OAuthRefreshBody) {
  return {
    refresh_token: body.refreshToken,
  };
}

export function toIamRoleBindingWireBody(body: IamRoleBindingCreateBody) {
  return {
    ...(body.appId !== undefined ? { app_id: body.appId } : {}),
    ...(body.email !== undefined ? { email: body.email } : {}),
    role_id: body.roleId,
    team_id: body.teamId,
    ...(body.userId !== undefined ? { user_id: body.userId } : {}),
  };
}

export function toIamRoleBindingUpdateWireBody(body: IamRoleBindingUpdateBody) {
  return {
    role_id: body.roleId,
  };
}

export function toIamInvitationWireBody(body: IamInvitationCreateBody) {
  return {
    ...(body.appId !== undefined ? { app_id: body.appId } : {}),
    ...(body.email !== undefined ? { email: body.email } : {}),
    ...(body.githubHandle !== undefined
      ? { github_handle: body.githubHandle }
      : {}),
    ...(body.expiresInDays !== undefined
      ? { expires_in_days: body.expiresInDays }
      : {}),
    role_id: body.roleId,
    team_id: body.teamId,
  };
}

export function toIamUserProvisionWireBody(body: IamUserProvisionBody) {
  return {
    ...(body.appId !== undefined ? { app_id: body.appId } : {}),
    ...(body.displayName !== undefined ? { display_name: body.displayName } : {}),
    email: body.email,
    ...(body.expiresInDays !== undefined
      ? { expires_in_days: body.expiresInDays }
      : {}),
    role_id: body.roleId,
    team_id: body.teamId,
    ...(body.tokenDisplayName !== undefined
      ? { token_display_name: body.tokenDisplayName }
      : {}),
  };
}

/** The user id is a path segment, so the body carries the team and token options only. */
export function toIamUserTokenRotateWireBody(body: IamUserTokenRotateBody) {
  return {
    ...(body.expiresInDays !== undefined
      ? { expires_in_days: body.expiresInDays }
      : {}),
    team_id: body.teamId,
    ...(body.tokenDisplayName !== undefined
      ? { token_display_name: body.tokenDisplayName }
      : {}),
  };
}

export type ServerStatusProbeWire<
  TDetails extends object = Record<never, never>,
> =
  | ({ status: "ok" } & TDetails)
  | { error: string; status: "error" }
  | { reason: string; status: "skipped" };

export interface ServerStatusWire {
  verdict?: "ok" | "failing";
  warnings?: Array<{ code: string; detail: string }>;
  checks: {
    database: ServerStatusProbeWire;
    disk: ServerStatusProbeWire<{
      free_bytes: number;
      path: string;
      total_bytes: number;
    }>;
    download_url: ServerStatusProbeWire<{
      http_status: number;
      url: string;
    }>;
    latest_release: ServerStatusProbeWire<{
      html_url: string;
      published_at: string | null;
      tag: string;
      version: string;
    }>;
    storage: ServerStatusProbeWire;
  };
  topology: {
    database: "bundled" | "external";
    hosting: "managed" | "self-hosted";
    storage: "bundled" | "external" | "none";
  };
  version: {
    running: string | null;
    update_available: boolean | null;
  };
}

/** Maps a probe's `ok` details; `error` and `skipped` pass through unchanged. */
function fromProbeWire<TWire extends object, TModel extends object>(
  probe: ServerStatusProbeWire<TWire>,
  details: (wire: TWire) => TModel,
): ServerStatusProbe<TModel> {
  if (probe.status === "ok") {
    const { status, ...rest } = probe;
    return { status, ...details(rest as TWire) };
  }
  return probe;
}

export function fromServerStatusWire(wire: ServerStatusWire): ServerStatus {
  return {
    ...(wire.verdict === undefined ? {} : { verdict: wire.verdict }),
    ...(wire.warnings === undefined ? {} : { warnings: wire.warnings }),
    checks: {
      database: fromProbeWire(wire.checks.database, () => ({})),
      disk: fromProbeWire(wire.checks.disk, (disk) => ({
        freeBytes: disk.free_bytes,
        path: disk.path,
        totalBytes: disk.total_bytes,
      })),
      downloadUrl: fromProbeWire(wire.checks.download_url, (download) => ({
        httpStatus: download.http_status,
        url: download.url,
      })),
      latestRelease: fromProbeWire(wire.checks.latest_release, (release) => ({
        htmlUrl: release.html_url,
        publishedAt: release.published_at,
        tag: release.tag,
        version: release.version,
      })),
      storage: fromProbeWire(wire.checks.storage, () => ({})),
    },
    topology: {
      database: wire.topology.database,
      hosting: wire.topology.hosting,
      storage: wire.topology.storage,
    },
    version: {
      running: wire.version.running,
      updateAvailable: wire.version.update_available,
    },
  };
}
