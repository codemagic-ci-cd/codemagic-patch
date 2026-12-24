import type { PhasedRolloutDecision } from "../../app/phasedRolloutPolicy";
import { type phasedRolloutPolicyToJson } from "../../app/phasedRolloutPolicy";
import type {
  App,
  AppPlatform,
  ApiTokenMetadata,
  BinaryVersionFingerprintSource,
  BinaryVersionPlatform,
  BinaryVersionRegistrationValueSource,
  Deployment,
  Release,
  ReleaseJob,
  ReleaseStatus,
  ReleaseTargetResolutionSource,
  RoleBindingRestriction,
  Team,
  UserAccount,
} from "../../domain";
import type { ProblemDetails } from "../../app/problemDetails";
import type {
  ReleasePreviewDeployBlockerReason,
  ReleasePreviewNativeCompatibilityReason,
  ReleasePreviewNativeCompatibilityStatus,
  ReleasePreviewScope,
  ReleasePreviewSummaryReason,
  ReleasePreviewTargetStatus,
} from "../../app/releasePreview";
import type {
  IamInvitationRouteModel,
  IamRoleBindingRouteModel,
  IamRoleRouteModel,
} from "../../app/types";
import type { AppScopedAction } from "../../app/appScope";
import type { TeamScopedAction } from "../../app/authorizationService";

// These types describe the pre-JSON response objects. Date values are serialized
// to ISO strings by JSON.stringify at the HTTP boundary.
export interface TeamWire {
  created_at: Date;
  id: Team["id"];
  name: string;
  status: Team["status"];
  updated_at: Date;
}

export interface AppWire {
  created_at: Date;
  framework: string;
  id: App["id"];
  name: string;
  platform: App["platform"];
  require_code_signing: boolean;
  team_id: App["teamId"];
  updated_at: Date;
}

export interface AutoDisablePolicyWire {
  disable_threshold: number | null;
  enabled: boolean;
  min_age_minutes: number;
  min_reports: number;
  warning_threshold: number | null;
}

export interface DeploymentWire {
  app_id: Deployment["appId"];
  phased_rollout: ReturnType<typeof phasedRolloutPolicyToJson>;
  auto_disable: AutoDisablePolicyWire;
  created_at: Date;
  deployment_key: string;
  id: Deployment["id"];
  name: string;
  protected: boolean;
  require_promotion: boolean;
  require_service_account: boolean;
  team_id: Deployment["teamId"];
  updated_at: Date;
}

export interface ReleaseWire {
  phased_rollout?: PhasedRolloutDecision | null;
  app_id: Release["appId"];
  auto_disabled_at: Release["autoDisabledAt"];
  auto_disabled_reports: Release["autoDisabledReports"];
  auto_disabled_rate: Release["autoDisabledRate"];
  created_at: Date;
  created_by: Release["createdBy"];
  deployment_id: Release["deploymentId"];
  failure_reason: Release["failureReason"];
  failure_stage: Release["failureStage"];
  fingerprint: Release["fingerprint"];
  fingerprint_engine: Release["fingerprintEngine"];
  id: Release["id"];
  is_mandatory: boolean;
  processing_attempt_count: number;
  processing_finished_at: Release["processingFinishedAt"];
  processing_started_at: Release["processingStartedAt"];
  release_label: string;
  release_notes: Release["releaseNotes"];
  rollback_of: Release["rollbackOf"];
  rollout_percentage: number;
  signature: Release["signature"];
  signature_hash_algorithm: Release["signatureHashAlgorithm"];
  status: Release["status"];
  target_binary_version: string;
  target_package_hash: Release["targetPackageHash"];
  team_id: Release["teamId"];
  updated_at: Date;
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
      stored_source: BinaryVersionFingerprintSource | null;
      stored_engine: string | null;
      release_fingerprint: string;
      release_engine: string | null;
    };

export interface ReleaseTargetWire {
  binary_version: string;
  delivered: boolean;
  resolution_source: ReleaseTargetResolutionSource;
  stored_fingerprint_matches: boolean | null;
  stored_source: BinaryVersionFingerprintSource | null;
}

export interface BinaryVersionDeliveryReleaseRefWire {
  created_at: Date;
  id: string;
  is_mandatory: boolean;
  release_label: string;
  status: ReleaseStatus;
  target_package_hash: string | null;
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

export interface BinaryVersionChainChangeWire {
  added: BinaryVersionDeliveryReleaseRefWire[];
  binary_version: string;
  removed: BinaryVersionDeliveryReleaseRefWire[];
}

export interface BinaryVersionReconcileWire {
  chain_changes: BinaryVersionChainChangeWire[];
  release: BinaryVersionDeliveryReleaseRefWire;
}

export interface BinaryVersionWire {
  artifact_sha256: string | null;
  binary_version: string;
  build_number: string | null;
  build_time: Date | null;
  checkout_commit: string | null;
  checkout_dirty: boolean | null;
  created_at: Date;
  deployment_id: string;
  embedded_bundle_size: number | null;
  embedded_file_count: number | null;
  embedded_package_hash: string | null;
  engine: string | null;
  expansion_floor: Date | null;
  fingerprint: string | null;
  fingerprint_source: BinaryVersionRegistrationValueSource | null;
  id: string;
  inferred_from_release_id: string | null;
  platform: BinaryVersionPlatform | null;
  registered_by: string | null;
  registered_by_email: string | null;
  source: BinaryVersionFingerprintSource;
  updated_at: Date;
  version_source: BinaryVersionRegistrationValueSource | null;
}

export interface BinaryVersionListEntryWire extends BinaryVersionWire {
  current_release: BinaryVersionDeliveryReleaseRefWire | null;
}

export interface ReleaseJobWire {
  attempt_count: number;
  claim_generation: number;
  created_at: Date;
  deployment_id: ReleaseJob["deploymentId"];
  failure_reason: ReleaseJob["failureReason"];
  failure_stage: ReleaseJob["failureStage"];
  id: ReleaseJob["id"];
  last_heartbeat_at: ReleaseJob["lastHeartbeatAt"];
  lease_expires_at: ReleaseJob["leaseExpiresAt"];
  max_total_attempts: number;
  release_id: ReleaseJob["releaseId"];
  requested_by: ReleaseJob["requestedBy"];
  status: ReleaseJob["status"];
  trigger_type: ReleaseJob["triggerType"];
  updated_at: Date;
}

/** Conflict problem extension describing the release job blocking the request. */
export interface ActiveJobWire {
  job_id: string;
  release_id: string;
  source_release_id?: string;
  status: "queued" | "running";
}

export interface ApiTokenWire {
  created_at: ApiTokenMetadata["createdAt"];
  display_name: string;
  expires_at: ApiTokenMetadata["expiresAt"];
  id: ApiTokenMetadata["id"];
  last_used_at: ApiTokenMetadata["lastUsedAt"];
  masked_prefix: string;
}

export interface UserWire {
  created_at: UserAccount["createdAt"];
  display_name: UserAccount["displayName"];
  email: string;
  id: UserAccount["id"];
  oauth_provider: UserAccount["oauthProvider"];
  oauth_subject: UserAccount["oauthSubject"];
  owner_team_id: UserAccount["ownerTeamId"];
  status: UserAccount["status"];
  updated_at: UserAccount["updatedAt"];
}

/** Subset of the user account exposed on OAuth session creation. */
export interface OAuthSessionUserWire {
  created_at: Date;
  display_name: string | null;
  email: string;
  id: string;
}

export interface OAuthSessionWire {
  access_token: string;
  access_token_expires_at: Date;
  refresh_token: string;
  refresh_token_expires_at: Date;
  user: OAuthSessionUserWire;
}

export interface OAuthRefreshWire {
  access_token: string;
  access_token_expires_at: Date;
  refresh_token: string;
  refresh_token_expires_at: Date;
}

export interface OAuthWebConfigProviderWire {
  /** Absolute URL, or a same-origin absolute path (local-dev consent route). */
  authorize_endpoint: string;
  client_id: string;
  provider: string;
  /** "" = the SPA omits the scope param on the authorize URL. */
  scopes: string;
}

export interface OAuthWebConfigWire {
  /** Optional; absent = the dashboard is served from the API origin. */
  dashboard_origin?: string;
  /** Optional; absent = normal mode. */
  mode?: string;
  providers: OAuthWebConfigProviderWire[];
  /**
   * Judgments about this sign-in configuration, empty when there are none. A
   * client shows them as given; an older server omits the field.
   */
  warnings: OAuthWebConfigWarningWire[];
}

export interface OAuthWebConfigWarningWire {
  /** `local-evaluation`: the server runs in local evaluation mode. */
  code: "local-evaluation";
  detail: string;
}

export interface OAuthCliAuthorizationWire {
  code: string;
  expires_in_seconds: number;
}

export interface RoleWire {
  display_name: string;
  id: string;
  is_system: boolean;
  key: string;
  permissions: IamRoleRouteModel["permissions"];
}

/** Role summary embedded in role-binding and invitation responses. */
export interface RoleRefWire {
  display_name: string;
  id: string;
  key: string;
}

/** The caller's own roles and effective permissions on one team. */
export interface TeamAccessWire {
  /** One entry per app the caller holds an app-scoped role on. */
  apps: Array<{
    app_id: string;
    app_name: string;
    permissions: AppScopedAction[];
    roles: RoleRefWire[];
  }>;
  permissions: TeamScopedAction[];
  roles: RoleRefWire[];
  team_id: string;
}

export interface RoleBindingWire {
  created_at: Date;
  created_by: string | null;
  id: string;
  principal_type: IamRoleBindingRouteModel["principalType"];
  role: RoleRefWire;
  scope: {
    id: string;
    type: "app" | "team";
  };
  /** The binding's app for an app-scoped binding; null for a team binding. */
  app: { id: string; name: string } | null;
  /** The team the binding is in (for an app binding, the app's team). */
  team_id: string;
  user: {
    display_name: string | null;
    email: string;
    id: string;
    owner_team_id: string | null;
  };
}

/**
 * A binding in the member list (`GET /v1/iam/role-bindings`). Only the list
 * carries `restriction`; the add, update, provision and invite responses use
 * RoleBindingWire. An absent field means the handler did not judge.
 */
export interface ListedRoleBindingWire extends RoleBindingWire {
  restriction?: {
    blocked: RoleBindingRestriction["blocked"];
    code: RoleBindingRestriction["code"];
    detail: string;
  } | null;
}

export interface InvitationWire {
  /** The one app the invitation grants its role on; null: the whole team. */
  app: { id: string; name: string } | null;
  accepted_at: Date | null;
  accepted_by: string | null;
  created_at: Date;
  created_by: string | null;
  email: string | null;
  expires_at: Date;
  github_handle: string | null;
  id: string;
  revoked_at: Date | null;
  revoked_by: string | null;
  role: RoleRefWire;
  role_binding_id: string | null;
  status: IamInvitationRouteModel["status"];
  team_id: string;
}

export interface ReleaseMetricsWire {
  active: number;
  downloaded: number;
  failed: number;
  /** Failed counts keyed by client-reported reason; unreported → "unknown". */
  failure_reasons: Record<string, number>;
  /** Of those, how many carried a payload with a code, message, or exit reason; reasons with none are absent. */
  failure_reason_detail_counts: Record<string, number>;
  /** Failed counts nested by reason → failure_subtype; failures without a valid subtype are omitted. */
  failure_subtypes: Record<string, Record<string, number>>;
  /** Per reason, failed counts without a valid subtype: failure_reasons minus the failure_subtypes sum; reasons with none are absent. */
  failure_subtype_unspecified_counts: Record<string, number>;
  installed: number;
  success: number;
  /** success / (success + failed); null when both are 0. */
  success_rate: number | null;
}

/**
 * Sum of the rows on one page of deployment metrics, each package hash
 * counted once. `coverage` is "deployment" only when that page holds every
 * release; a "page" summary is not a deployment total and cannot be added to
 * another page's, since hashes recur across pages.
 */
export interface DeploymentMetricsSummaryWire {
  coverage: "deployment" | "page";
  metrics: ReleaseMetricsWire;
}

export interface ReleaseDeliveryLaneWire {
  downloads: number;
  size_bytes: number | null;
}

export interface ReleaseDeliveryWire {
  embedded_patch: ReleaseDeliveryLaneWire;
  full_bundle: ReleaseDeliveryLaneWire;
  patch: ReleaseDeliveryLaneWire & {
    from_release_label: string | null;
  };
}

/** One value and its count inside a code bucket's distribution. */
export interface FailureDistributionEntryWire {
  count: number;
  value: string;
}

/** Failures sharing one `payload.code`; `code` is null when no payload decoded. */
export interface FailureCodeWire {
  code: string | null;
  count: number;
  first_seen_at: string;
  last_seen_at: string;
}

/** Every code under one reason. Not paged; see domain FailureCodeBreakdownList. */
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
  /** Opaque; echoed back as `cursor`. Null once the last page has been served. */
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

export interface ReleaseBinaryVersionMetricsWire {
  binary_version: string | null;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
  success_rate: number | null;
}

export interface TimeseriesBucketWire {
  active_devices: number;
  bucket_start: string;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
}

export interface TimeseriesSeriesWire {
  /** Running `success` per UTC day of the range; null for the null hash. */
  cumulative_success: number[] | null;
  points: TimeseriesBucketWire[];
  release_id: string | null;
  release_label: string | null;
  target_package_hash: string | null;
}

export interface DeploymentTimeseriesWire {
  /** Versions that reported in the range, ignoring `binary_version`. */
  binary_versions: string[];
  bucket: "day";
  from: string;
  /**
   * When the newest precomputed day inside the requested range was computed;
   * every precomputed day in the response was computed within the last 3
   * hours. Null when the response used no precomputed day.
   */
  refreshed_at: string | null;
  series: TimeseriesSeriesWire[];
  series_truncated: boolean;
  summary: DeploymentTimeseriesSummaryWire;
  to: string;
  totals: TimeseriesBucketWire[];
  /**
   * What a package hash missing from `series` means: "no_events" when every
   * hash with events is listed, "unavailable" when `series` was cut at
   * `series_limit` and the missing hash's values are unknown, not zero.
   */
  unlisted_series: "no_events" | "unavailable";
}

export interface DeploymentTimeseriesSummaryWire {
  last_complete_day: { active_devices: number; bucket_start: string } | null;
  totals: {
    downloaded: number;
    failed: number;
    installed: number;
    success: number;
    success_rate: number | null;
  };
}

export interface MonthlyActiveDevicesMonthWire {
  active_devices: number;
  first_day: string;
  month: string;
}

export interface MonthlyActiveDevicesWire {
  data_through: string | null;
  months: MonthlyActiveDevicesMonthWire[];
}

export interface ReleasePreviewDeploymentWire {
  phased_rollout: DeploymentWire["phased_rollout"];
  app_id: string;
  app_name: string;
  id: string;
  name: string;
  platform: AppPlatform | null;
}

export interface ReleasePreviewNativeCompatibilityWire {
  compared_count: number;
  latest_contiguous_matches: string[];
  matching_binary_versions: string[];
  reason: ReleasePreviewNativeCompatibilityReason;
  scope: ReleasePreviewScope;
  status: ReleasePreviewNativeCompatibilityStatus;
}

export type ReleasePreviewCheckWire =
  | {
      binary_version?: string;
      code: "fingerprint";
      reason?:
        | "engine_mismatch"
        | "fingerprint_disagreement"
        | "no_fingerprint"
        | "unknown_fingerprint"
        | "unregistered";
      status: "blocked" | "not_checked" | "ok" | "warning";
      stored_engine?: string | null;
      stored_fingerprint?: string | null;
      stored_fingerprint_source?: BinaryVersionRegistrationValueSource | null;
      stored_source?: BinaryVersionFingerprintSource;
    }
  | {
      app_platform?: AppPlatform;
      code: "platform";
      reason?: "platform_mismatch";
      request_platform?: AppPlatform;
      status: "blocked" | "ok";
    }
  | {
      code: "release_gate";
      reason?: "promotion_required";
      status: "blocked" | "ok";
    }
  | {
      code: "active_rollout";
      reason?: "active_rollout_exists";
      release_id?: string;
      release_label?: string;
      rollout_percentage?: number;
      status: "blocked" | "ok";
    }
  | {
      code: "signature";
      reason?: "signature_required";
      status: "blocked" | "ok";
    }
  | {
      active_job?: ActiveJobWire;
      code: "active_job";
      reason?: "active_release_job_exists";
      status: "ok" | "warning";
    }
  | {
      code: "duplicate_release";
      latest_release_id?: string;
      latest_release_label?: string;
      reason?: "duplicate_release" | "no_bundle";
      status: "blocked" | "not_checked" | "ok" | "warning";
    };

export interface ReleasePreviewTargetWire {
  binary_version: string;
  embedded_bundle: boolean;
  matches: boolean | null;
  resolution_source: ReleaseTargetResolutionSource;
}

export interface ReleasePreviewBinaryVersionWire {
  binary_version: string;
  embedded_bundle: boolean;
  engine_matches: boolean | null;
  fingerprint_source: BinaryVersionRegistrationValueSource | null;
  matches: boolean | null;
  source: BinaryVersionFingerprintSource;
  version_source: BinaryVersionRegistrationValueSource | null;
}

export interface ReleasePreviewWire {
  binary_versions: ReleasePreviewBinaryVersionWire[];
  can_deploy: boolean;
  checks: ReleasePreviewCheckWire[];
  deploy_blocker_reason: ReleasePreviewDeployBlockerReason | null;
  deployment: ReleasePreviewDeploymentWire;
  eligible: boolean;
  hint: string | null;
  matching_binary_versions: string[];
  native_compatibility: ReleasePreviewNativeCompatibilityWire | null;
  problem: ProblemDetails | null;
  recommended_target_binary_version: string | null;
  summary_reason: ReleasePreviewSummaryReason;
  target_status: ReleasePreviewTargetStatus | null;
  targets: ReleasePreviewTargetWire[];
}

/** Public client download origin (`CodemagicPatchDownloadBaseUrl`). */
export interface SdkConfigWire {
  /** `PUBLIC_API_URL`; null when the API is reached at the dashboard's origin. */
  api_url: string | null;
  download_base_url: string;
}
