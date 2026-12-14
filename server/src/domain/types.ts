/**
 * Core domain types for the CodemagicPatch control-plane server.
 *
 * These types model persistent control-plane entities and cross API, worker,
 * and adapter boundaries. Transport / ORM representations should map to and
 * from these types at the edge.
 */

// ---------------------------------------------------------------------------
// Branded ID helpers
// ---------------------------------------------------------------------------

/**
 * Prefixed text IDs (e.g. "tm_cuid...", "rel_cuid...").
 * The brand prevents accidental cross-entity assignment at compile time.
 */
type PrefixedId<Prefix extends string> = string & { readonly __brand: Prefix };

export type TeamId = PrefixedId<"tm">;
export type UserId = PrefixedId<"usr">;
export type MembershipId = PrefixedId<"mem">;
export type RoleDefinitionId = PrefixedId<"role">;
export type RoleBindingId = PrefixedId<"rb">;
export type TeamInvitationId = PrefixedId<"inv">;
export type ApiTokenId = PrefixedId<"tok">;
export type OAuthSessionId = PrefixedId<"os">;
export type OAuthAccessTokenId = PrefixedId<"oat">;
export type RefreshTokenId = PrefixedId<"ort">;
export type AppId = PrefixedId<"app">;
export type DeploymentId = PrefixedId<"dpl">;
export type ReleaseId = PrefixedId<"rel">;
export type ReleaseJobId = PrefixedId<"rj">;
export type ReleaseTargetId = PrefixedId<"rt">;
export type ReleaseArtifactId = PrefixedId<"ra">;
export type WebhookEndpointId = PrefixedId<"wh">;
export type WebhookEventId = PrefixedId<"whe">;
export type WebhookDeliveryId = PrefixedId<"whd">;
export type SlackConnectionId = PrefixedId<"slk">;

// ---------------------------------------------------------------------------
// Enums (matching CHECK constraints in DDL)
// ---------------------------------------------------------------------------

export type ReleaseStatus =
  | "uploaded"
  | "processing"
  | "published"
  | "failed"
  | "disabled";

export type ReleaseJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "dead_letter";

export type ReleaseJobTriggerType =
  | "release_created"
  | "release_promoted"
  | "release_rolled_back"
  | "release_patched"
  | "release_disabled"
  | "release_enabled"
  | "binary_version_registered";

export type BinaryVersionFingerprintSource = "registered" | "inferred";

export type BinaryVersionRegistrationValueSource = "artifact" | "project" | "flag";

export type ReleaseTargetStatus = "pending" | "active";

export type ReleaseTargetResolutionSource = "explicit" | "fingerprint";

export type ArtifactType = "bundle" | "patch" | "sourcemap";

export type UserStatus = "active" | "disabled";

export type TeamInvitationStatus =
  | "pending"
  | "accepted"
  | "revoked"
  | "expired";

export type MetricEventName =
  | "Downloaded"
  | "Ready"
  | "Applied"
  | "Failed"
  | "Active";

export type ControlPlaneAction =
  | "team.read"
  | "app.create"
  | "app.manage"
  | "app.read"
  | "deployment.manage"
  | "release.view"
  | "release.deploy"
  | "iam.manage"
  | "webhook.manage"
  | "slack.manage"
  | "instance.read";

export type AuthorizationResourceScope =
  | {
      /**
       * The whole install rather than one team's resources (host health,
       * running version). Carries no id: there is exactly one instance.
       */
      type: "instance";
    }
  | {
      type: "team";
      teamId: TeamId;
    }
  | {
      type: "app";
      appId: AppId;
      teamId: TeamId;
    }
  | {
      type: "deployment";
      /** The deployment's app: an app-scoped role binding on it counts. */
      appId: AppId;
      deploymentId: DeploymentId;
      teamId: TeamId;
    }
  | {
      type: "release";
      /** The release's app: an app-scoped role binding on it counts. */
      appId: AppId;
      releaseId: ReleaseId;
      teamId: TeamId;
    };

export type AuthorizationResult =
  | {
      outcome: "authorized";
    }
  | {
      outcome: "account_disabled";
      reason: "team_disabled" | "user_disabled";
    }
  | {
      outcome: "forbidden";
    }
  | {
      outcome: "not_found";
    };

// ---------------------------------------------------------------------------
// Core domain entities
// ---------------------------------------------------------------------------

export interface UserAccount {
  id: UserId;
  email: string;
  displayName: string | null;
  status: UserStatus;
  oauthProvider: string | null;
  oauthSubject: string | null;
  /** Set on a service account: the one team that owns it. */
  ownerTeamId: TeamId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Team {
  id: TeamId;
  name: string;
  status: "active" | "disabled";
  createdAt: Date;
  updatedAt: Date;
}

export interface RoleDefinition {
  id: RoleDefinitionId;
  teamId: TeamId | null;
  key: string;
  displayName: string;
  isSystem: boolean;
  createdAt: Date;
}

export interface RoleBinding {
  id: RoleBindingId;
  principalType: "user";
  principalId: UserId;
  roleDefinitionId: RoleDefinitionId;
  scopeType: "team" | "app";
  scopeId: string;
  createdAt: Date;
  createdBy: UserId | null;
}

/**
 * Why a listed role binding cannot be removed or changed right now, judged by
 * the server when it listed the binding. `last_owner`: the binding is the
 * team's only owner the last-owner guard counts, so removing it or changing
 * its role answers 409 `last-owner`.
 */
export interface RoleBindingRestriction {
  blocked: Array<"change_role" | "remove">;
  code: "last_owner";
  detail: string;
}

export interface TeamInvitation {
  id: TeamInvitationId;
  teamId: TeamId;
  /** The one app of the team the invitation grants its role on; null: the team. */
  appId: AppId | null;
  // Exactly one target: an email claim, or a GitHub OAuth identity
  // (`oauthProvider`/`oauthSubject`, resolved from `githubHandle` at invite
  // time). Enforced by chk_team_invitation_target.
  email: string | null;
  githubHandle: string | null;
  oauthProvider: string | null;
  oauthSubject: string | null;
  roleDefinitionId: RoleDefinitionId;
  status: TeamInvitationStatus;
  /** Null for a system-created invitation; user creators remain FK-protected. */
  createdBy: UserId | null;
  createdAt: Date;
  expiresAt: Date;
  acceptedBy: UserId | null;
  acceptedAt: Date | null;
  roleBindingId: RoleBindingId | null;
  revokedBy: UserId | null;
  revokedAt: Date | null;
}

export interface App {
  id: AppId;
  teamId: TeamId;
  name: string;
  requireCodeSigning: boolean;
  /**
   * The framework the app is built with, e.g. "react-native" or "capacitor".
   * Stored and returned for clients that show framework-specific guidance; no
   * server behaviour depends on it, so the set of values is open.
   */
  framework: string;
  /**
   * The store platform the app ships to; null when not recorded. Release
   * creation, binary registration and promote refuse a request for the other one.
   */
  platform: AppPlatform | null;
  createdAt: Date;
  updatedAt: Date;
}

export type AppPlatform = "ios" | "android";

export interface AutoDisablePolicy {
  /** Crash-rollback rate in (0, 1] above which the release is disabled; null turns auto-disable off. */
  disableThreshold: number | null;
  enabled: boolean;
  minAgeMinutes: number;
  minReports: number;
  /** Crash-rollback rate in (0, 1] above which `release.health_alert` is sent once; null turns warnings off. */
  warningThreshold: number | null;
}

export interface Deployment {
  id: DeploymentId;
  appId: AppId;
  teamId: TeamId;
  name: string;
  /** Immutable key used in download paths and client SDK. */
  deploymentKey: string;
  /** Opt-in crash-rollback-rate policy; defaults fill omitted fields. */
  autoDisable: AutoDisablePolicy;
  /** When true, direct release creation is refused; releases must arrive via promote. */
  requirePromotion: boolean;
  /** When true, create and promote require a service account owned by this deployment's team. */
  requireServiceAccount: boolean;
  /** When true, renaming or deleting the deployment needs `app.manage`, not only `deployment.manage`. */
  protected: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Release {
  id: ReleaseId;
  teamId: TeamId;
  appId: AppId;
  deploymentId: DeploymentId;
  /** Sequential label, e.g. "v1", "v2". */
  releaseLabel: string;
  /** Exact binary version target, e.g. "1.0.0" or "2024.06". Matched as an opaque string. */
  targetBinaryVersion: string;
  /** Native project fingerprint at release time; null while fingerprint support is deferred. */
  fingerprint: string | null;
  /** Calculator/engine that produced `fingerprint`; null when not supplied. */
  fingerprintEngine: string | null;
  /** Computed by worker; null until computed. */
  targetPackageHash: string | null;
  rolloutPercentage: number;
  isMandatory: boolean;
  releaseNotes: string | null;
  status: ReleaseStatus;
  /** If this release is a rollback, points to the source release. */
  rollbackOf: ReleaseId | null;
  /** Signed JWT string, opaque to server. */
  signature: string | null;
  signatureHashAlgorithm: string | null;
  // Worker processing metadata
  processingStartedAt: Date | null;
  processingFinishedAt: Date | null;
  processingAttemptCount: number;
  failureStage: string | null;
  failureReason: string | null;
  /** When the server disabled this release automatically; null otherwise. */
  autoDisabledAt: Date | null;
  autoDisabledReports: number | null;
  autoDisabledRate: number | null;
  /** When `release.health_alert` was recorded. Cleared on enable. */
  autoDisableAlertedAt: Date | null;
  createdBy: UserId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReleaseJob {
  id: ReleaseJobId;
  releaseId: ReleaseId;
  deploymentId: DeploymentId;
  triggerType: ReleaseJobTriggerType;
  status: ReleaseJobStatus;
  attemptCount: number;
  /** Fencing token — incremented on each claim. */
  claimGeneration: number;
  maxTotalAttempts: number;
  leaseExpiresAt: Date | null;
  lastHeartbeatAt: Date | null;
  failureStage: string | null;
  failureReason: string | null;
  requestedBy: UserId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReleaseTarget {
  id: ReleaseTargetId;
  releaseId: ReleaseId;
  binaryVersion: string;
  resolutionSource: ReleaseTargetResolutionSource;
  fingerprint: string | null;
  /** Monotonically increasing per release. */
  reconcileGeneration: number;
  status: ReleaseTargetStatus;
  /** The reconcile job that created this generation. */
  jobId: ReleaseJobId;
  createdAt: Date;
}

export interface ReleaseArtifact {
  id: ReleaseArtifactId;
  releaseId: ReleaseId;
  artifactType: ArtifactType;
  /** Public or internal storage key. */
  storageKey: string;
  fileSize: number | null;
  /** Content hash for dedup. */
  contentHash: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

export type BinaryVersionPlatform = "android" | "ios";

export interface BinaryVersionFingerprint {
  id: string;
  deploymentId: DeploymentId;
  binaryVersion: string;
  fingerprint: string | null;
  source: BinaryVersionFingerprintSource;
  engine: string | null;
  expansionFloor: Date | null;
  inferredFromReleaseId: ReleaseId | null;
  registeredBy: UserId | null;
  fingerprintSource: BinaryVersionRegistrationValueSource | null;
  versionSource: BinaryVersionRegistrationValueSource | null;
  artifactSha256: string | null;
  /** The platform of the artifact the registration was read from; null when there was none. */
  platform: BinaryVersionPlatform | null;
  buildNumber: string | null;
  buildTime: Date | null;
  checkoutCommit: string | null;
  checkoutDirty: boolean | null;
  /** All four embedded fields are null, or all set: the bundle the binary was built with. */
  embeddedPackageHash: string | null;
  embeddedBundleSize: number | null;
  embeddedFileCount: number | null;
  /** Names the stored zip's key; a new id per upload. */
  embeddedBundleId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Narrows a read to one binary version (`exact`), or to a numeric-dotted
 * group (`prefix` `1` matches `1` and `1.*`; `1.0` matches `1.0` and `1.0.*`).
 */
export type BinaryVersionFilter =
  | { kind: "exact"; version: string }
  | { kind: "prefix"; prefix: string };

export interface MetricEvent {
  id: string;
  eventId: string;
  eventName: MetricEventName;
  emittedAt: Date;
  teamId: TeamId;
  appId: AppId;
  deploymentId: DeploymentId;
  deploymentKey: string;
  binaryVersion: string | null;
  runningPackageHash: string | null;
  targetPackageHash: string | null;
  deviceId: string;
  platform: string | null;
  attributes: Record<string, unknown> | null;
  /**
   * Decoded `attributes.payload` (PROTOCOL.md §Metric Event `Failed` Payload).
   * Null when the event carried no payload or the payload could not be
   * decoded — the raw string stays in `attributes` either way.
   */
  failurePayload: Record<string, unknown> | null;
  createdAt: Date;
}

export type MetricIngestResult =
  | { outcome: "created" | "duplicate" }
  | { outcome: "not_found"; reason: "deployment_not_found" }
  /** The device has already reported Applied for the same package. */
  | { outcome: "superseded" }
  /** The event falls on or before the raw retention cutoff. */
  | { outcome: "expired" }
  /** The event was emitted more than a day ahead of the server clock. */
  | { outcome: "future" };

export interface ReleaseMetrics {
  active: number;
  downloaded: number;
  failed: number;
  /**
   * Failed-event counts keyed by the client-reported `attributes.reason`
   * (client/specs/metrics/Spec.md §`Failed` Event Reason Values). Events
   * missing a reason land in the `"unknown"` bucket, so values sum to
   * `failed`.
   */
  failureReasons: Record<string, number>;
  /**
   * How many of each reason's failures carried a decodable `payload` with a
   * `code`, `message`, or `android_previous_process_exit` (PROTOCOL.md
   * §Metric Event `Failed` Payload), keyed the same way. The
   * dashboard needs it to decide whether a reason row is worth opening: a
   * reason no device ever sent detail for has nothing behind it, and offering
   * a drill-down into an empty dialog is a dead end. Reasons with no detail
   * at all are absent rather than zero.
   */
  failureReasonDetailCounts: Record<string, number>;
  /**
   * Failed-event counts nested by `reason` → `attributes.failure_subtype`
   * (open string capped at 64 UTF-8 bytes). Failures whose subtype is absent,
   * empty, exceeds 64 bytes, or came from rows folded before subtype tracking
   * are omitted; reasons with no subtypes are omitted. For every reason,
   * `sum(failureSubtypes[reason]) <= failureReasons[reason]`.
   */
  failureSubtypes: Record<string, Record<string, number>>;
  /** Ready count, including historical Installed events; retained wire key. */
  installed: number;
  /** Applied count, including historical Success events; retained wire key. */
  success: number;
}

/** One delivery path on a release: event count plus the artifact's byte size. */
export interface ReleaseDeliveryLane {
  downloads: number;
  sizeBytes: number | null;
}

/**
 * Patch vs full-bundle mix for one release. `patch` covers patches diffed
 * from a release: its size is the one-step jump from the previous published
 * release in the explicit binary-version chain, not a range across every
 * from-hash, and its downloads count every patch download from any release.
 * `embeddedPatch` covers patches diffed from the embedded bundle of the
 * release's binary version: its size is the patch from the registered
 * embedded hash, else from the newest recorded one that has a patch.
 */
export interface ReleaseDeliveryBreakdown {
  embeddedPatch: ReleaseDeliveryLane;
  fullBundle: ReleaseDeliveryLane;
  patch: ReleaseDeliveryLane & {
    fromReleaseLabel: string | null;
  };
}

/**
 * Failures sharing one `payload.code` under a reason. `code` is null for
 * failures reported without a decodable payload: the pre-payload SDK versions
 * and the malformed-blob cases both land in that bucket.
 *
 * The bucket's detail is not inlined. Its value distributions and its raw
 * events are fetched only when a reader opens it, so a code nobody looks at
 * costs nothing beyond this row.
 */
export interface FailureCodeBreakdown {
  code: string | null;
  count: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

/**
 * Every distinct code under one reason, highest count first.
 *
 * Not paged. The value space is the enumerable set of HTTP statuses plus two
 * sentinels (PROTOCOL.md §Metric Event `Failed` Payload), so the result is
 * small and bounded by the contract rather than by the data — the same shape
 * as the reason counts this drills into, which are also returned whole.
 */
export interface FailureCodeBreakdownList {
  codes: FailureCodeBreakdown[];
}

/** One value and its occurrence count inside a code bucket. */
export interface FailureDistributionEntry {
  count: number;
  value: string;
}

/**
 * A code bucket's top values, aggregated over the whole bucket.
 *
 * Deliberately not derived from the event page a reader has scrolled to: that
 * would describe the newest N events and would shift under them as they
 * scrolled, which is the opposite of what a distribution is for.
 */
export interface FailureDistribution {
  /** Top `payload.android_previous_process_exit` values; empty off Android. */
  exitReasons: FailureDistributionEntry[];
  /** Top `payload.message` values. */
  messages: FailureDistributionEntry[];
  /** Events in the bucket, so shares account for the values below the cut. */
  total: number;
}

/** One raw `Failed` event inside a code bucket. */
export interface FailureEventSample {
  androidPreviousProcessExit: string | null;
  deviceId: string;
  emittedAt: Date;
  id: string;
  message: string | null;
}

/**
 * One keyset page of a code bucket's events, newest first.
 */
export interface FailureEventPage {
  events: FailureEventSample[];
  /** Null once the last page has been served. */
  nextCursor: string | null;
}

export interface AuditEvent {
  id: string;
  timestamp: Date;
  teamId: TeamId;
  actorType: string;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  result: "success" | "failure";
}

// ---------------------------------------------------------------------------
// Webhooks (server/specs/webhooks-tech-spec.md)
// ---------------------------------------------------------------------------

/** Event types an endpoint can filter on. */
export const WEBHOOK_RELEASE_EVENT_TYPES = [
  "release.published",
  "release.promoted",
  "release.rolled_back",
  "release.updated",
  "release.disabled",
  "release.enabled",
  "release.failed",
  "release.health_alert",
] as const;

export type WebhookReleaseEventType = (typeof WEBHOOK_RELEASE_EVENT_TYPES)[number];

/** `ping` is sent by the test route only and is never part of a filter. */
export type WebhookEventType = WebhookReleaseEventType | "ping";

export type WebhookEndpointStatus = "active" | "disabled";

export type WebhookDeliveryStatus = "pending" | "succeeded" | "failed";

export type WebhookDeliveryError =
  | "http_error"
  | "timeout"
  | "network_error"
  | "blocked_address"
  | "endpoint_disabled";

/** An endpoint as the API shows it. The secret is deliberately not here. */
export interface WebhookEndpoint {
  id: WebhookEndpointId;
  teamId: TeamId;
  url: string;
  description: string | null;
  /** Empty means every event type. */
  eventTypes: WebhookReleaseEventType[];
  status: WebhookEndpointStatus;
  createdBy: UserId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookDelivery {
  id: WebhookDeliveryId;
  endpointId: WebhookEndpointId;
  eventId: WebhookEventId;
  eventType: WebhookEventType;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  /** The due time, or the lease end while an attempt is in flight. */
  nextAttemptAt: Date | null;
  lastAttemptAt: Date | null;
  lastResponseStatus: number | null;
  lastError: WebhookDeliveryError | null;
  createdAt: Date;
  completedAt: Date | null;
}

/** A team's Slack app for `/patch`, as the API shows it. The signing secret is deliberately not here. */
export interface SlackConnection {
  id: SlackConnectionId;
  teamId: TeamId;
  slackAppId: string;
  slackTeamId: string | null;
  createdBy: UserId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApiTokenMetadata {
  id: ApiTokenId;
  userId: UserId;
  displayName: string;
  maskedPrefix: string;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export interface OAuthSession {
  id: OAuthSessionId;
  userId: UserId;
  provider: string;
  subject: string;
  createdAt: Date;
  revokedAt: Date | null;
}

export interface OAuthAccessTokenMetadata {
  id: OAuthAccessTokenId;
  sessionId: OAuthSessionId;
  userId: UserId;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export interface RefreshTokenMetadata {
  id: RefreshTokenId;
  sessionId: OAuthSessionId;
  userId: UserId;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}
