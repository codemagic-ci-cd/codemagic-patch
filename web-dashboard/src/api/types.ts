import type { PhasedRolloutPolicy } from "../model/deployment";
// OAuth and IAM inputs use camelCase in the UI and are converted at the API boundary.

import type { ApiTokenMetadata } from "../model/apiToken";
import type { App } from "../model/app";
import type { AppPlatform } from "../model/platform";
import type { Deployment } from "../model/deployment";
import type { RoleBinding, RoleDefinition, TeamInvitation } from "../model/iam";
import type { ReleaseDelivery, ReleaseMetrics } from "../model/metrics";
import type {
  BinaryVersionDeliveryChange,
  BinaryVersionListEntry,
  BinaryVersionReconcile,
  BinaryVersionRecord,
} from "../model/binaryVersion";
import type { Release, ReleaseJob, ReleaseTarget } from "../model/release";
import type { AutoDisablePolicyWire } from "./wire";
import type { Team } from "../model/team";
import type { User } from "../model/user";

export interface TeamCreateBody {
  name: string;
}

/** The server defaults an omitted framework to react-native. */
export interface AppCreateBody {
  framework?: string;
  name: string;
  /** Omitted: no platform. */
  platform?: AppPlatform;
  require_code_signing?: boolean;
  team_id: string;
}

/**
 * `PATCH /v1/apps/:appId` — at least one field is required. The route also
 * accepts `framework`; the dashboard never sends it, because an app's framework
 * is set when the app is created.
 */
export interface AppUpdateBody {
  name?: string;
  /** `null` clears it. Allowed while the app has releases; they are not rechecked. */
  platform?: AppPlatform | null;
  require_code_signing?: boolean;
}

/** Transfers require an idempotency key. */
export interface AppTransferBody {
  team_id: string;
}

export interface DeploymentCreateBody {
  name: string;
}

/** `PATCH /v1/deployments/:deploymentId` — at least one of `name` / `auto_disable` / `protected`. */
export interface DeploymentUpdateBody {
  phased_rollout?: PhasedRolloutPolicy;
  auto_disable?: Partial<AutoDisablePolicyWire>;
  name?: string;
  protected?: boolean;
}

/** Status cannot be combined with metadata changes. */
export interface ReleasePatchBody {
  is_mandatory?: boolean;
  release_notes?: string | null;
  rollout_percentage?: number;
  status?: "disabled" | "published";
  target_binary_version?: string;
}

export interface ReleasePromoteBody {
  destination_deployment_id: string;
  disabled?: boolean;
  is_mandatory?: boolean;
  /** Resubmit with `true` to bypass a 409 `duplicate-release`. */
  no_duplicate_release_error?: boolean;
  release_notes?: string | null;
  rollout_percentage?: number;
  target_binary_version?: string;
}

/** Omit the label to target the previous release. */
export interface DeploymentRollbackBody {
  expected_target_release_id?: string;
  target_release_label?: string;
}

export interface ApiTokenCreateBody {
  display_name: string;
  expires_in_days?: number;
}

export interface OAuthCallbackBody {
  provider: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}

export interface OAuthRefreshBody {
  refreshToken: string;
}

/** Supply exactly one of userId or email. */
export interface IamRoleBindingCreateBody {
  teamId: string;
  roleId: string;
  /** Grant the role on this app of the team only; absent grants it team-wide. */
  appId?: string;
  userId?: string;
  email?: string;
}

export interface IamRoleBindingUpdateBody {
  bindingId: string;
  roleId: string;
  /** Needed for list invalidation and optimistic updates. */
  teamId: string;
}

export interface IamInvitationCreateBody {
  teamId: string;
  // Exactly one of email | githubHandle (validated server-side).
  email?: string;
  githubHandle?: string;
  roleId: string;
  /** Invite to this app of the team only; absent invites team-wide. */
  appId?: string;
  expiresInDays?: number;
}

export interface IamUserProvisionBody {
  teamId: string;
  email: string;
  roleId: string;
  /** Limit the account to this app of the team; absent grants team-wide. */
  appId?: string;
  displayName?: string;
  tokenDisplayName?: string;
  expiresInDays?: number;
}

export interface IamUserTokenRotateBody {
  teamId: string;
  userId: string;
  tokenDisplayName?: string;
  expiresInDays?: number;
}

export interface TeamsListResponse {
  teams: Team[];
}

export interface TeamResponse {
  team: Team;
}

export interface AppsListResponse {
  apps: App[];
}

export interface AppWithDeploymentsResponse {
  app: App;
  deployments: Deployment[];
}

export interface AppResponse {
  app: App;
}

export interface DeploymentsListResponse {
  deployments: Deployment[];
}

export interface DeploymentResponse {
  deployment: Deployment;
}

export interface DeploymentClearResponse {
  deletedReleaseCount: number;
  deployment: Deployment;
}

/** Pagination envelope shared by the release and metrics list endpoints. */
export interface Pagination {
  limit: number;
  offset: number;
  total: number;
}

/** Element of `GET /v1/deployments/:deploymentId/releases` — `metrics` only with `include=metrics`. */
export interface ReleaseListItem {
  release: Release;
  job: ReleaseJob | null;
  metrics?: ReleaseMetrics;
}

export interface ReleasesListResponse {
  releases: ReleaseListItem[];
  pagination: Pagination;
}

export interface ReleaseReadResponse {
  release: Release;
  job: ReleaseJob | null;
  targets: ReleaseTarget[];
}

export interface BinaryVersionsListResponse {
  binaryVersions: BinaryVersionListEntry[];
}

export interface BinaryVersionRemoveResponse {
  previous: BinaryVersionRecord;
  deliveryChanges: BinaryVersionDeliveryChange[];
  job: ReleaseJob | null;
  previewToken: string;
  reconcile: BinaryVersionReconcile | null;
}

/** A no-op patch has no response body. */
export interface ReleasePatchResponse {
  release: Release;
  job: ReleaseJob;
  warnings?: ReleaseCreationWarning[];
}

export type ReleaseCreationWarning =
  | {
      code: "duplicate-release";
      detail: string;
    }
  | {
      code: "fingerprint-disagreement";
      detail: string;
      binaryVersion: string;
      storedFingerprint: string;
      storedSource?: "registered" | "inferred" | null;
      storedEngine?: string | null;
      releaseFingerprint: string;
      releaseEngine?: string | null;
    };

export interface ReleaseLifecycleResponse {
  release: Release;
  job: ReleaseJob;
  warnings?: ReleaseCreationWarning[];
}

/** Per-release counter element emitted by both metrics query endpoints (hash-keyed aggregation). */
export interface ReleaseMetricsEntry {
  delivery: ReleaseDelivery | null;
  releaseId: string;
  releaseLabel: string;
  targetBinaryVersion: string;
  targetPackageHash: string | null;
  metrics: ReleaseMetrics;
}

export interface DeploymentMetricsResponse {
  releases: ReleaseMetricsEntry[];
  pagination: Pagination;
}

/** One package's lifetime counters from devices on one binary version. */
export interface ReleaseBinaryVersionMetrics {
  /** Null when the events carried no binary version. */
  binaryVersion: string | null;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
  /** Server-computed success / (success + failed); null when both are 0. */
  successRate: number | null;
}

export interface ReleaseMetricsResponse {
  release: ReleaseMetricsEntry;
}

/** What `useReleaseMetrics` resolves to: the entry plus its per-binary split. */
export interface ReleaseMetricsDetail extends ReleaseMetricsEntry {
  /** Newest binary version first; null version last. */
  binaryVersions: ReleaseBinaryVersionMetrics[];
}

export interface RolesListResponse {
  roles: RoleDefinition[];
}

export interface RoleBindingsListResponse {
  roleBindings: RoleBinding[];
}

export interface InvitationsListResponse {
  invitations: TeamInvitation[];
}

/** An invitation can resolve immediately when the account or role already exists. */
export type InvitationCreateResponse =
  | {
      created?: boolean;
      invitation: TeamInvitation;
      outcome: "pending";
    }
  | {
      created?: boolean;
      invitation: TeamInvitation;
      outcome: "accepted_existing_user";
      roleBinding: RoleBinding;
    }
  | {
      created?: boolean;
      invitation: null;
      outcome: "already_granted";
      roleBinding: RoleBinding;
    };

/**
 * `POST /v1/iam/role-bindings` (201 when created, 200 when the binding already
 * existed): the binding, and whether this call inserted it. `DELETE` returns
 * 204.
 */
export interface RoleBindingCreateResponse {
  created?: boolean;
  roleBinding: RoleBinding;
}

export interface IamProvisionedUser {
  created: boolean;
  email: string;
  id: string;
}

/** The plaintext token is available only in this response. */
export interface IamUserProvisionResponse {
  apiToken: ApiTokenMetadata;
  roleBinding: RoleBinding;
  token: string;
  user: IamProvisionedUser;
}

/** All previous tokens stop working on rotation. */
export interface IamUserTokenRotateResponse {
  apiToken: ApiTokenMetadata;
  revokedApiTokenCount: number;
  token: string;
  user: {
    email: string;
    id: string;
    ownerTeamId: string | null;
  };
}

/** Trimmed user embedded in session responses (NOT the full `User` from `GET /v1/users/me`). */
export interface SessionUser {
  createdAt: string;
  displayName: string | null;
  email: string;
  id: string;
}

export interface SessionResponse {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  user: SessionUser;
}

export interface RefreshResponse {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

export interface MeResponse {
  user: User;
}

export type ServerStatusProbe<TDetails extends object = Record<never, never>> =
  | ({ status: "ok" } & TDetails)
  | { error: string; status: "error" }
  | { reason: string; status: "skipped" };

export interface ServerStatusDisk {
  freeBytes: number;
  path: string;
  totalBytes: number;
}

/** `PUBLIC_BASE_URL` reachability, probed from the server process. */
export interface ServerStatusDownloadUrl {
  httpStatus: number;
  url: string;
}

export interface ServerStatusLatestRelease {
  htmlUrl: string;
  publishedAt: string | null;
  tag: string;
  version: string;
}

export interface ServerStatusChecks {
  database: ServerStatusProbe;
  disk: ServerStatusProbe<ServerStatusDisk>;
  downloadUrl: ServerStatusProbe<ServerStatusDownloadUrl>;
  latestRelease: ServerStatusProbe<ServerStatusLatestRelease>;
  storage: ServerStatusProbe;
}

/**
 * What the process sits on. The server derives it from existing config (the
 * bundled Compose overlays pin fixed service hosts) and the entrypoint; the
 * page uses it to hide cards that only describe the bundled single-VM install.
 */
export interface ServerStatusTopology {
  database: "bundled" | "external";
  hosting: "managed" | "self-hosted";
  storage: "bundled" | "external" | "none";
}

export interface ServerStatus {
  verdict?: "ok" | "failing";
  warnings?: Array<{ code: string; detail: string }>;
  checks: ServerStatusChecks;
  topology: ServerStatusTopology;
  version: {
    running: string | null;
    updateAvailable: boolean | null;
  };
}

export interface ApiTokensListResponse {
  apiTokens: ApiTokenMetadata[];
}

/** The plaintext token is available only in this response. */
export interface ApiTokenCreateResponse {
  apiToken: ApiTokenMetadata;
  token: string;
}

export interface CliAuthorizationBody {
  codeChallenge: string;
  port: number;
}

/** `POST /v1/auth/cli/authorizations` (201) — short-lived code redirected to the CLI's loopback listener. */
export interface CliAuthorizationResponse {
  code: string;
  expiresInSeconds: number;
}

/** One sign-in provider entry from the web-config provider list. */
export interface OAuthWebConfigProvider {
  /** Echoed into the callback body; "github" / "bitbucket" on stock servers. */
  provider: string;
  clientId: string;
  /** "" = the provider carries no authorize-URL scopes (e.g. Bitbucket). */
  scopes: string;
  /**
   * Complete authorize endpoint — absolute URL (scheme + host + path, no
   * query), or a same-origin absolute path (the SPA's own consent route in
   * local-dev mode). The SPA appends the per-flow query params.
   */
  authorizeEndpoint: string;
}

/**
 * `GET /v1/auth/oauth/web-config` (public). When web OAuth is
 * unconfigured the server returns a 404 problem with `type: "about:blank"`
 * (no suffix) so it is distinguishable from resource `not-found`.
 */
export interface OAuthWebConfig {
  /** One login button per entry, in order. */
  providers: OAuthWebConfigProvider[];
  /** Absent = normal mode; "local-dev" = local evaluation stack. */
  mode?: string;
}

export type ProblemTypeSuffix =
  | "account-disabled"
  | "active-release-job"
  | "authentication-required"
  | "app-conflict"
  | "binary-version-conflict"
  | "duplicate-release"
  | "fingerprint-disagreement"
  | "forbidden"
  | "idempotency-in-progress"
  | "idempotency-mismatch"
  | "deployment-conflict"
  | "invitation-conflict"
  | "invitation-not-pending"
  | "invalid-status-transition"
  | "not-found"
  | "platform-mismatch"
  | "release-conflict"
  | "role-not-supported"
  | "rollback-no-op"
  | "rollback-target-changed"
  | "status-transition-conflict"
  | "team-conflict"
  | "last-owner"
  | "user-exists"
  | "validation-error";

export interface ProblemFieldError {
  field: string;
  message: string;
  reason: string;
}

/**
 * `application/problem+json` body. `type` is
 * `https://codemagic.io/patch/errors/<ProblemTypeSuffix>` or `about:blank`; the
 * index signature carries extensions (`outcome`, `reason`, `activeJob`,
 * `latestRelease`, ...).
 */
export interface ProblemDetails {
  detail: string;
  errors?: ProblemFieldError[];
  instance?: string;
  status: number;
  title: string;
  type: string;
  [key: string]: unknown;
}
