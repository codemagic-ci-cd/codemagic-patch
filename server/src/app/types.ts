import type { PhasedRolloutDecision } from "./phasedRolloutPolicy";
import { type PhasedRolloutPatch } from "./phasedRolloutPolicy";
import type { FastifyBaseLogger } from "fastify";

import type { StorageAdapter } from "../adapters";
import type { AutoDisablePolicyPatch } from "./autoDisablePolicy";
import type { AuthorizationService } from "./authorizationService";
import type {
  ApiTokenMetadata,
  App,
  AppPlatform,
  BinaryVersionFilter,
  ControlPlaneAction,
  Deployment,
  FailureCodeBreakdown,
  FailureDistribution,
  FailureEventPage,
  MetricIngestResult,
  Release,
  ReleaseDeliveryBreakdown,
  ReleaseJob,
  ReleaseMetrics,
  RoleBindingRestriction,
  Team,
  UserAccount,
} from "../domain";
import type { ControlPlaneAuthHandler } from "./controlPlaneAuth";
import type { ProblemDetails } from "./problemDetails";
import type { ReleasePreviewResult } from "./releasePreview";
import type {
  RollbackPreview,
  BinaryVersionDeliveryChange,
  BinaryVersionListEntry,
  BinaryVersionReconcilePlan,
  BinaryVersionRecord,
  GetBinaryVersionResult,
  RegisterBinaryVersionResult,
  RegisterEmbeddedBundleInput,
  ReleaseTargetView,
  RemoveBinaryVersionResult,
  StoredEmbeddedBundleCheck,
} from "../repositories";
import type {
  BinaryVersionFingerprintSource,
  BinaryVersionPlatform,
  BinaryVersionRegistrationValueSource,
} from "../domain";
import type { SlackConnectionHandlers } from "../slack/handlers";
import type { WebhookRouteHandlers } from "../webhooks/handlers";

export type ServerMode = "all" | "api" | "worker";

export interface WorkerReconcilePlanSummary {
  bundleInternalUpload: boolean;
  bundlePublicCopyCount: number;
  manifestCount: number;
  needsDeploymentMetaUpdate: boolean;
  patchCount: number;
}

export type WorkerReconcileHandlerResult =
  | { outcome: "succeeded"; planSummary: WorkerReconcilePlanSummary }
  | { outcome: "noop"; reason: string }
  | {
      outcome: "failed";
      reason: string;
      retryAttemptCount?: number;
      retryable: boolean;
      stage: string;
    };

export interface WorkerReconcileRouteHandler {
  (jobId: string): Promise<WorkerReconcileHandlerResult>;
}

export interface TeamCreateHandlerInput {
  name: string;
  /**
   * Invite an owner into the new team in the same transaction. `createdBy` is
   * the invitation's creator, kept apart from `userId` so a wrapper can drop
   * the caller's own membership and still record who invited. Null means the
   * system created the invitation without a user actor.
   */
  owner?: {
    createdBy: string | null;
    target: IamInvitationCreateHandlerInput["target"];
  };
  userId?: string;
}

export type TeamCreateHandlerResult =
  | {
      outcome: "created";
      /** Present when `owner` was given: pending, accepted_existing_user or already_granted. */
      ownerInvitation?: IamInvitationCreateHandlerResult;
      team: Team;
    }
  | {
      // The owner invitation was refused; no team was created.
      outcome: "owner_invitation_refused";
      ownerInvitation: IamInvitationCreateHandlerResult;
    }
  | {
      outcome: "conflict";
      reason: "team_name_exists";
    }
  | {
      // A service account cannot create a team. Embedders that wrap the
      // handler with their own authorization policy return it too.
      outcome: "forbidden";
    }
  | {
      outcome: "not_found";
      reason: "user_not_found";
    }
  | {
      outcome: "account_disabled";
      reason: "user_disabled";
    };

export interface TeamCreateRouteHandler {
  (input: TeamCreateHandlerInput): Promise<TeamCreateHandlerResult>;
}

export interface TeamListRouteHandler {
  (): Promise<{ teams: Team[] }>;
}

export type TeamReadHandlerResult =
  | {
      outcome: "found";
      team: Team;
    }
  | {
      outcome: "not_found";
      reason: "team_not_found";
    };

export interface TeamReadRouteHandler {
  (teamId: string): Promise<TeamReadHandlerResult>;
}

export interface AppCreateHandlerInput {
  framework: string;
  name: string;
  platform: AppPlatform | null;
  requireCodeSigning: boolean;
  teamId: string;
}

export type AppCreateHandlerResult =
  | {
      app: App;
      deployments: Deployment[];
      outcome: "created";
    }
  | {
      outcome: "not_found";
      reason: "team_not_found";
    }
  | {
      outcome: "conflict";
      reason: "app_name_exists";
    }
  | {
      outcome: "failed";
      reason: "deployment_key_generation_exhausted";
    };

export interface AppCreateRouteHandler {
  (input: AppCreateHandlerInput): Promise<AppCreateHandlerResult>;
}

export interface AppUpdateHandlerInput {
  appId: string;
  framework?: string;
  name?: string;
  /** Null clears it. */
  platform?: AppPlatform | null;
  requireCodeSigning?: boolean;
}

export type AppUpdateHandlerResult =
  | {
      app: App;
      before: App;
      outcome: "updated";
    }
  | {
      outcome: "not_found";
      reason: "app_not_found";
    }
  | {
      outcome: "conflict";
      reason: "app_name_exists";
    };

export interface AppUpdateRouteHandler {
  (input: AppUpdateHandlerInput): Promise<AppUpdateHandlerResult>;
}

export interface AppTransferHandlerInput {
  appId: string;
  destinationTeamId: string;
}

export type AppTransferHandlerResult =
  | {
      app: App;
      before: App;
      deployments: Deployment[];
      outcome: "transferred";
    }
  | {
      outcome: "not_found";
      reason: "app_not_found" | "destination_team_not_found";
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "conflict";
      reason: "app_name_exists";
    }
  | {
      outcome: "invalid";
      reason: "same_team";
    };

export interface AppTransferRouteHandler {
  (input: AppTransferHandlerInput): Promise<AppTransferHandlerResult>;
}

export type AppDeleteHandlerResult =
  | {
      app: App;
      deletedDeploymentCount: number;
      deletedReleaseCount: number;
      outcome: "deleted";
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        sourceReleaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "source_release_active_job_exists";
    }
  | {
      outcome: "not_found";
      reason: "app_not_found";
    };

export interface AppDeleteRouteHandler {
  (appId: string): Promise<AppDeleteHandlerResult>;
}

export type TeamAppsListHandlerResult =
  | {
      apps: App[];
      outcome: "found";
    }
  | {
      outcome: "not_found";
      reason: "team_not_found";
    };

/** Which of a team's apps to list; an empty filter lists them all. */
export interface TeamAppsListFilter {
  framework?: string;
  platform?: AppPlatform;
}

export interface TeamAppsListRouteHandler {
  (
    teamId: string,
    filter?: TeamAppsListFilter,
  ): Promise<TeamAppsListHandlerResult>;
}

export type AppReadHandlerResult =
  | {
      app: App;
      outcome: "found";
    }
  | {
      outcome: "not_found";
      reason: "app_not_found";
    };

export interface AppReadRouteHandler {
  (appId: string): Promise<AppReadHandlerResult>;
}

export type AppDeploymentsListHandlerResult =
  | {
      deployments: Deployment[];
      outcome: "found";
    }
  | {
      outcome: "not_found";
      reason: "app_not_found";
    };

export interface AppDeploymentsListRouteHandler {
  (appId: string): Promise<AppDeploymentsListHandlerResult>;
}

export type DeploymentReadHandlerResult =
  | {
      deployment: Deployment;
      outcome: "found";
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface DeploymentReadRouteHandler {
  (deploymentId: string): Promise<DeploymentReadHandlerResult>;
}

export interface DeploymentCreateHandlerInput {
  appId: string;
  name: string;
  protected?: boolean;
  requirePromotion?: boolean;
  requireServiceAccount?: boolean;
}

export type DeploymentCreateHandlerResult =
  | {
      deployment: Deployment;
      outcome: "created";
    }
  | {
      outcome: "not_found";
      reason: "app_not_found";
    }
  | {
      outcome: "conflict";
      reason: "deployment_name_exists";
    }
  | {
      outcome: "failed";
      reason: "deployment_key_generation_exhausted";
    };

export interface DeploymentCreateRouteHandler {
  (input: DeploymentCreateHandlerInput): Promise<DeploymentCreateHandlerResult>;
}

export interface DeploymentUpdateHandlerInput {
  /** Whether the caller may rename a protected deployment (holds `app.manage`). */
  allowProtected: boolean;
  phasedRollout?: PhasedRolloutPatch;
  autoDisable?: AutoDisablePolicyPatch;
  deploymentId: string;
  name?: string;
  protected?: boolean;
  requirePromotion?: boolean;
  requireServiceAccount?: boolean;
}

export type DeploymentUpdateHandlerResult =
  | {
      before: Deployment;
      deployment: Deployment;
      outcome: "updated";
    }
  | {
      field: string;
      message: string;
      outcome: "invalid";
      reason: "invalid_value";
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    }
  | {
      outcome: "conflict";
      reason: "deployment_name_exists";
    }
  | DeploymentProtectedHandlerResult;

/** A rename or delete of a protected deployment refused for lack of `app.manage`. */
export interface DeploymentProtectedHandlerResult {
  deployment: Deployment;
  outcome: "protected";
  reason: "deployment_protected";
}

export interface DeploymentUpdateRouteHandler {
  (
    input: DeploymentUpdateHandlerInput,
  ): Promise<DeploymentUpdateHandlerResult>;
}

export type ReleaseGateCheckResult =
  | { outcome: "allowed" }
  | { outcome: "denied"; problem: ProblemDetails }
  | { outcome: "not_found"; reason: "deployment_not_found" | "user_not_found" };

export interface ReleaseGateCheckInput {
  deploymentId: string;
  mutation: "create" | "promote";
  userId: string;
}

export interface ReleaseGateCheckRouteHandler {
  (input: ReleaseGateCheckInput): Promise<ReleaseGateCheckResult>;
}

export type DeploymentDeleteHandlerResult =
  | {
      deletedReleaseCount: number;
      deployment: Deployment;
      outcome: "deleted";
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        sourceReleaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "source_release_active_job_exists";
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    }
  | DeploymentProtectedHandlerResult;

export interface DeploymentDeleteRouteHandler {
  (
    deploymentId: string,
    options: { allowProtected: boolean },
  ): Promise<DeploymentDeleteHandlerResult>;
}

export type DeploymentClearHandlerResult =
  | {
      deletedReleaseCount: number;
      deployment: Deployment;
      outcome: "cleared";
      staticState?: {
        binaryVersions: string[];
        deploymentKey: string;
        packageHashes: string[];
      };
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface DeploymentClearRouteHandler {
  (deploymentId: string): Promise<DeploymentClearHandlerResult>;
}

export type UserProfileHandlerResult =
  | {
      outcome: "found";
      user: UserAccount;
    }
  | {
      outcome: "not_found";
      reason: "user_not_found";
    };

export interface UserProfileRouteHandler {
  (userId: string): Promise<UserProfileHandlerResult>;
}

export interface ApiTokenCreateHandlerInput {
  displayName: string;
  expiresInDays?: number;
  /** The session the request authenticated with; re-checked at insert. */
  issuingSessionId: string;
  userId: string;
}

export type ApiTokenCreateHandlerResult =
  | {
      apiToken: ApiTokenMetadata;
      outcome: "created";
      plaintextToken: string;
    }
  | {
      /** The issuing session ended after the request authenticated. */
      outcome: "session_revoked";
    };

export interface ApiTokenCreateRouteHandler {
  (input: ApiTokenCreateHandlerInput): Promise<ApiTokenCreateHandlerResult>;
}

export interface ApiTokenListRouteHandler {
  (userId: string): Promise<{ apiTokens: ApiTokenMetadata[] }>;
}

/**
 * Ends every session and API token of the caller, including the calling
 * session, by advancing the caller's credential generation.
 */
export interface CredentialsRevokeAllRouteHandler {
  (input: { sessionId: string; userId: string }): Promise<
    | {
        outcome: "revoked";
        revokedApiTokenCount: number;
        revokedSessionCount: number;
      }
    | {
        /** The calling session had already ended; nothing changed. */
        outcome: "session_revoked";
      }
  >;
}

export interface ApiTokenDeleteRouteHandler {
  (
    userId: string,
    tokenId: string,
  ): Promise<
    | {
        outcome: "deleted";
      }
    | {
        outcome: "not_found";
      }
  >;
}

export interface PublicAuthAuditContext {
  ip: string | null;
  requestId: string | null;
  userAgent: string | null;
}

export interface OAuthWebConfigProvider {
  /**
   * Complete authorize endpoint — scheme + host + path, no query (e.g.
   * "https://github.com/login/oauth/authorize"), or a same-origin absolute
   * path ("/login/oauth/authorize", the local-dev consent route). The SPA
   * appends the per-flow query params (client_id, state, PKCE challenge,
   * redirect_uri, and scope only when `scopes` is non-empty).
   */
  authorizeEndpoint: string;
  clientId: string;
  provider: string;
  /** "" = no authorize-URL scope param (e.g. Bitbucket: consumer-side scopes). */
  scopes: string;
}

export interface OAuthWebConfig {
  /**
   * Origin serving the dashboard SPA when it is NOT the API origin (e.g. the
   * local-dev stack's separate dashboard container). Absent = same origin as
   * the server, the production shape. The CLI builds its /cli/authorize URL
   * from this.
   */
  dashboardOrigin?: string;
  /** Absent = normal mode; "local-dev" switches the dashboard login. */
  mode?: string;
  /** One login button per entry, in order. */
  providers: OAuthWebConfigProvider[];
}

export interface OAuthCallbackHandlerInput {
  code: string;
  codeVerifier: string;
  auditContext?: PublicAuthAuditContext;
  provider: string;
  redirectUri: string;
}

export interface OAuthSessionCreatedHandlerResult {
  accessToken: string;
  accessTokenExpiresAt: Date;
  outcome: "created";
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  user: {
    createdAt: Date;
    displayName: string | null;
    email: string;
    id: string;
  };
}

export type OAuthCallbackHandlerResult =
  | OAuthSessionCreatedHandlerResult
  | {
      outcome: "conflict";
      reason: "oauth_identity_conflict";
    }
  | {
      outcome: "account_disabled";
      reason: "user_disabled";
    }
  | {
      outcome: "registration_closed";
      reason: "registration_invite_only";
    }
  | {
      outcome: "auth_failed";
      reason:
        | "invalid_grant"
        | "provider_error"
        | "unknown_provider"
        | "unverified_email"
        | "verified_email_required";
    };

export interface OAuthCallbackRouteHandler {
  (input: OAuthCallbackHandlerInput): Promise<OAuthCallbackHandlerResult>;
}

export interface OAuthCliAuthorizationIssueHandlerInput {
  codeChallenge: string;
  port: number;
  /** The approving session; the exchange refuses the code once it ends. */
  sessionId: string;
  userId: string;
}

export interface OAuthCliAuthorizationIssueHandlerResult {
  code: string;
  expiresInSeconds: number;
  outcome: "issued";
}

/**
 * Issues a short-TTL CLI authorization code for the signed-in dashboard user
 * (control-plane authenticated; the dashboard's /cli/authorize approve page is
 * the caller). The code binds the CLI's PKCE challenge and loopback port.
 */
export interface OAuthCliAuthorizationIssueRouteHandler {
  (
    input: OAuthCliAuthorizationIssueHandlerInput,
  ): Promise<OAuthCliAuthorizationIssueHandlerResult>;
}

export interface OAuthCliExchangeHandlerInput {
  auditContext?: PublicAuthAuditContext;
  code: string;
  codeVerifier: string;
}

export type OAuthCliExchangeHandlerResult =
  | OAuthSessionCreatedHandlerResult
  | {
      outcome: "account_disabled";
      reason: "user_disabled";
    }
  | {
      outcome: "auth_failed";
      // One collapsed reason for bad signature, expiry, unknown user, and
      // PKCE mismatch — no oracle for guessing which check failed.
      reason: "invalid_cli_authorization_code";
    };

/** Public JSON exchange: CLI authorization code + PKCE verifier → session. */
export interface OAuthCliExchangeRouteHandler {
  (input: OAuthCliExchangeHandlerInput): Promise<OAuthCliExchangeHandlerResult>;
}

export interface OAuthRefreshHandlerInput {
  refreshToken: string;
}

export type OAuthRefreshHandlerResult =
  | {
      accessToken: string;
      accessTokenExpiresAt: Date;
      outcome: "rotated";
      refreshToken: string;
      refreshTokenExpiresAt: Date;
    }
  | {
      outcome: "authentication_failed";
    }
  | {
      outcome: "account_disabled";
      reason: "user_disabled";
    };

export interface OAuthRefreshRouteHandler {
  (input: OAuthRefreshHandlerInput): Promise<OAuthRefreshHandlerResult>;
}

export interface OAuthLogoutHandlerInput {
  refreshToken: string;
}

export interface OAuthLogoutHandlerResult {
  outcome: "logged_out";
}

export interface OAuthLogoutRouteHandler {
  (input: OAuthLogoutHandlerInput): Promise<OAuthLogoutHandlerResult>;
}

export interface IamRoleRouteModel {
  id: string;
  key: string;
  displayName: string;
  isSystem: boolean;
  permissions: ControlPlaneAction[];
}

export interface IamRoleBindingRouteModel {
  id: string;
  principalType: "user";
  user: {
    id: string;
    email: string;
    displayName: string | null;
    /** Set on a service account: the team that owns it. */
    ownerTeamId: string | null;
  };
  role: {
    id: string;
    key: string;
    displayName: string;
  };
  /** The team the binding is in: its scope, or its app's team. */
  teamId: string;
  scope:
    | {
        type: "team";
        id: string;
      }
    | {
        type: "app";
        id: string;
        appName: string;
      };
  createdAt: Date;
  createdBy: string | null;
}

export interface IamInvitationRouteModel {
  id: string;
  teamId: string;
  /** The one app the invitation grants its role on; null: the whole team. */
  app: { id: string; name: string } | null;
  // Exactly one is set: email for email invites, githubHandle for handle invites.
  email: string | null;
  githubHandle: string | null;
  role: {
    id: string;
    key: string;
    displayName: string;
  };
  status: "pending" | "accepted" | "revoked" | "expired";
  createdAt: Date;
  expiresAt: Date;
  /** Null for a system-created invitation. */
  createdBy: string | null;
  acceptedAt: Date | null;
  acceptedBy: string | null;
  roleBindingId: string | null;
  revokedAt: Date | null;
  revokedBy: string | null;
}

export interface IamRoleListRouteHandler {
  (): Promise<{
    roles: IamRoleRouteModel[];
  }>;
}

/**
 * A binding as the member list reports it. `restriction` is the server's
 * judgment of what cannot be done to it now (`null`: nothing); a handler
 * that does not judge leaves it out, and the response then has no field.
 */
export interface IamListedRoleBindingRouteModel extends IamRoleBindingRouteModel {
  restriction?: RoleBindingRestriction | null;
}

export type IamRoleBindingListHandlerResult =
  | {
      outcome: "found";
      roleBindings: IamListedRoleBindingRouteModel[];
    }
  | {
      outcome: "not_found";
      reason: "team_not_found";
    };

export interface IamRoleBindingListRouteHandler {
  (teamId: string): Promise<IamRoleBindingListHandlerResult>;
}

export interface IamRoleBindingCreateHandlerInput {
  /** Grant the role on this app of the team only; null grants it team-wide. */
  appId: string | null;
  createdBy: string;
  roleId: string;
  teamId: string;
  userSelector:
    | {
        type: "userId";
        userId: string;
      }
    | {
        type: "email";
        email: string;
      };
}

export type IamRoleBindingCreateHandlerResult =
  | {
      membershipCreated: boolean;
      outcome: "created" | "already_exists";
      roleBinding: IamRoleBindingRouteModel;
    }
  | {
      outcome: "not_found";
      reason:
        | "app_not_found"
        | "role_not_found"
        | "team_not_found"
        | "user_not_found";
    }
  | {
      outcome: "account_disabled";
      reason: "team_disabled" | "user_disabled";
    }
  | {
      outcome: "role_not_supported";
    }
  | {
      /** Only viewer and developer can be granted on one app. */
      outcome: "app_scope_role_not_supported";
    }
  | {
      /** The user is a service account owned by another team. */
      outcome: "service_account_other_team";
    };

export interface IamRoleBindingCreateRouteHandler {
  (
    input: IamRoleBindingCreateHandlerInput,
  ): Promise<IamRoleBindingCreateHandlerResult>;
}

export type IamRoleBindingReadHandlerResult =
  | {
      outcome: "found";
      roleBinding: IamRoleBindingRouteModel;
    }
  | {
      outcome: "not_found";
      reason: "role_binding_not_found";
    };

export interface IamRoleBindingReadRouteHandler {
  (bindingId: string): Promise<IamRoleBindingReadHandlerResult>;
}

export type IamRoleBindingDeleteHandlerResult =
  | {
      membershipRemoved: boolean;
      outcome: "deleted";
      roleBinding: IamRoleBindingRouteModel;
    }
  | {
      outcome: "not_found";
      reason: "role_binding_not_found";
    }
  | {
      outcome: "last_owner";
    };

export interface IamRoleBindingDeleteRouteHandler {
  (bindingId: string): Promise<IamRoleBindingDeleteHandlerResult>;
}

export interface IamRoleBindingUpdateHandlerInput {
  bindingId: string;
  roleId: string;
}

export type IamRoleBindingUpdateHandlerResult =
  | {
      outcome: "updated";
      previousRole: IamRoleBindingRouteModel["role"];
      roleBinding: IamRoleBindingRouteModel;
    }
  | {
      outcome: "unchanged";
      roleBinding: IamRoleBindingRouteModel;
    }
  | {
      outcome: "not_found";
      reason: "role_binding_not_found" | "role_not_found";
    }
  | {
      outcome: "role_binding_exists";
      roleBinding: IamRoleBindingRouteModel;
    }
  | {
      outcome: "last_owner";
    }
  | {
      outcome: "role_not_supported";
    }
  | {
      /** An app binding can only hold viewer or developer. */
      outcome: "app_scope_role_not_supported";
    };

export interface IamRoleBindingUpdateRouteHandler {
  (
    input: IamRoleBindingUpdateHandlerInput,
  ): Promise<IamRoleBindingUpdateHandlerResult>;
}

export interface IamInvitationCreateHandlerInput {
  /** The invitation grants its role on this app of the team only; null grants it team-wide. */
  appId: string | null;
  createdBy: string;
  expiresInDays: number | null;
  roleId: string;
  target:
    | {
        type: "email";
        email: string;
      }
    | {
        type: "github_handle";
        githubHandle: string;
      };
  teamId: string;
}

export type IamInvitationCreateHandlerResult =
  | {
      created: boolean;
      outcome: "pending";
      invitation: IamInvitationRouteModel;
    }
  | {
      // The GitHub handle does not resolve to an account.
      outcome: "handle_not_found";
    }
  | {
      // GitHub handle lookup is unavailable (not configured or upstream error).
      outcome: "handle_lookup_failed";
    }
  | {
      outcome: "accepted_existing_user";
      invitation: IamInvitationRouteModel;
      membershipCreated: boolean;
      roleBinding: IamRoleBindingRouteModel;
      roleBindingCreated: boolean;
    }
  | {
      outcome: "already_granted";
      invitation: null;
      roleBinding: IamRoleBindingRouteModel;
    }
  | {
      outcome: "conflict";
      reason: "pending_invitation_role_mismatch";
      invitation: IamInvitationRouteModel;
    }
  | {
      outcome: "not_found";
      reason: "app_not_found" | "role_not_found" | "team_not_found";
    }
  | {
      outcome: "account_disabled";
      reason: "team_disabled" | "user_disabled";
    }
  | {
      outcome: "role_not_supported";
    }
  | {
      /** Only viewer and developer can be granted on one app. */
      outcome: "app_scope_role_not_supported";
    }
  | {
      /** The email belongs to a service account owned by another team. */
      outcome: "service_account_other_team";
    };

export interface IamInvitationCreateRouteHandler {
  (
    input: IamInvitationCreateHandlerInput,
  ): Promise<IamInvitationCreateHandlerResult>;
}

export interface IamUserProvisionHandlerInput {
  /** Grant the role on this app of the team only; null grants it team-wide. */
  appId: string | null;
  createdBy: string;
  displayName: string | null;
  email: string;
  expiresInDays?: number;
  /** The admin's session; the token is minted only while it is live. */
  issuingSessionId: string;
  roleId: string;
  teamId: string;
  tokenDisplayName: string;
}

export type IamUserProvisionHandlerResult =
  | {
      outcome: "provisioned";
      apiToken: ApiTokenMetadata;
      membershipCreated: boolean;
      plaintextToken: string;
      roleBinding: IamRoleBindingRouteModel;
      roleBindingCreated: boolean;
      user: {
        created: boolean;
        email: string;
        id: string;
      };
    }
  | {
      outcome: "user_exists";
    }
  | {
      outcome: "not_found";
      reason: "app_not_found" | "role_not_found" | "team_not_found";
    }
  | {
      outcome: "account_disabled";
      reason: "team_disabled" | "user_disabled";
    }
  | {
      outcome: "role_not_supported";
    }
  | {
      /** Only viewer and developer can be granted on one app. */
      outcome: "app_scope_role_not_supported";
    }
  | {
      /** The admin's session ended after it authenticated; nothing was kept. */
      outcome: "session_revoked";
    };

export interface IamUserProvisionRouteHandler {
  (
    input: IamUserProvisionHandlerInput,
  ): Promise<IamUserProvisionHandlerResult>;
}

export interface IamUserTokenRotateHandlerInput {
  expiresInDays?: number;
  /** The rotating admin. */
  issuedBy: string;
  /** The admin's session; the token is minted only while it is live. */
  issuingSessionId: string;
  teamId: string;
  /** Null names the token after the account. */
  tokenDisplayName: string | null;
  userId: string;
}

export type IamUserTokenRotateHandlerResult =
  | {
      outcome: "rotated";
      apiToken: ApiTokenMetadata;
      plaintextToken: string;
      revokedApiTokenCount: number;
      user: {
        email: string;
        id: string;
        ownerTeamId: string | null;
      };
    }
  | {
      /** Not a service account this team owns; an unknown id answers the same. */
      outcome: "not_found";
      reason: "user_not_found";
    }
  | {
      outcome: "account_disabled";
      reason: "user_disabled";
    }
  | {
      /** The admin's session ended after it authenticated; nothing changed. */
      outcome: "session_revoked";
    };

export interface IamUserTokenRotateRouteHandler {
  (
    input: IamUserTokenRotateHandlerInput,
  ): Promise<IamUserTokenRotateHandlerResult>;
}

export type IamInvitationStatusFilter =
  | "pending"
  | "accepted"
  | "revoked"
  | "expired"
  | "all";

export type IamInvitationListHandlerResult =
  | {
      outcome: "found";
      invitations: IamInvitationRouteModel[];
    }
  | {
      outcome: "not_found";
      reason: "team_not_found";
    };

export interface IamInvitationListRouteHandler {
  (
    teamId: string,
    status: IamInvitationStatusFilter,
  ): Promise<IamInvitationListHandlerResult>;
}

export type IamInvitationReadHandlerResult =
  | {
      outcome: "found";
      invitation: IamInvitationRouteModel;
    }
  | {
      outcome: "not_found";
      reason: "invitation_not_found";
    };

export interface IamInvitationReadRouteHandler {
  (invitationId: string): Promise<IamInvitationReadHandlerResult>;
}

export type IamInvitationRevokeHandlerResult =
  | {
      outcome: "revoked";
      invitation: IamInvitationRouteModel;
    }
  | {
      outcome: "conflict";
      reason: "invitation_not_pending";
      invitation: IamInvitationRouteModel;
    }
  | {
      outcome: "not_found";
      reason: "invitation_not_found";
    };

export interface IamInvitationRevokeRouteHandler {
  (invitationId: string, revokedBy: string): Promise<IamInvitationRevokeHandlerResult>;
}

export interface ReleaseCreationHandlerInput {
  bundleStorageKey: string;
  createdBy: string | null;
  deploymentId: string;
  disabled: boolean;
  fingerprint: string | null;
  fingerprintEngine?: string | null;
  isMandatory: boolean;
  jobId: string;
  noDuplicateReleaseError: boolean;
  platform?: AppPlatform | null;
  releaseId: string;
  releaseNotes: string | null;
  rolloutPercentage?: number;
  safetyPolicy: ReleaseCreationSafetyPolicy;
  sourceMapStorageKey: string | null;
  signature: string | null;
  signatureHashAlgorithm: string | null;
  targetBinaryVersion: string;
  targetPackageHash: string | null;
}

export interface ReleaseCreationSafetyPolicy {
  fingerprintMismatch: "block" | "warn";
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
      storedSource?: BinaryVersionFingerprintSource;
      storedEngine?: string | null;
      releaseFingerprint: string;
      releaseEngine?: string | null;
    };

export type ReleaseCreationHandlerResult =
  | {
      job: ReleaseJob;
      outcome: "created";
      release: Release;
      phasedRollout?: PhasedRolloutDecision | null;
      warnings?: ReleaseCreationWarning[];
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "conflict";
      reason: "active_rollout_exists";
    }
  | {
      latestRelease: {
        releaseId: string;
        releaseLabel: string;
        targetPackageHash: string;
      };
      outcome: "conflict";
      reason: "duplicate_release";
    }
  | {
      binaryVersion: string;
      outcome: "conflict";
      reason: "fingerprint_disagreement";
      releaseEngine?: string | null;
      releaseFingerprint: string;
      storedEngine?: string | null;
      storedFingerprint: string;
      storedSource?: BinaryVersionFingerprintSource;
    }
  | {
      appPlatform: AppPlatform;
      outcome: "conflict";
      reason: "platform_mismatch";
      requestPlatform: AppPlatform;
    }
  | {
      outcome: "invalid";
      reason: "signature_required";
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface ReleaseCreationPreflightHandlerInput {
  deploymentId: string;
  fingerprint: string | null;
  fingerprintEngine?: string | null;
  platform?: AppPlatform | null;
  safetyPolicy: ReleaseCreationSafetyPolicy;
  signature: string | null;
  targetBinaryVersion: string;
}

export type ReleaseCreationPreflightHandlerResult =
  | {
      outcome: "accepted";
    }
  | Exclude<ReleaseCreationHandlerResult, { outcome: "created" }>;

export interface ReleaseCreationRouteHandler {
  (
    input: ReleaseCreationHandlerInput,
  ): Promise<ReleaseCreationHandlerResult>;
}

export interface ReleaseCreationPreflightRouteHandler {
  (
    input: ReleaseCreationPreflightHandlerInput,
  ): Promise<ReleaseCreationPreflightHandlerResult>;
}

export type RolloutPauseHandler = (releaseId: string, paused: boolean) => Promise<ReleaseReadHandlerResult>;

export type ReleaseReadHandlerResult =
  | {
      job: ReleaseJob | null;
      outcome: "found";
      release: Release;
      phasedRollout?: PhasedRolloutDecision | null;
      targets?: ReleaseTargetView[];
    }
  | {
      outcome: "not_found";
      reason: "release_not_found";
    };

export interface BinaryVersionRegisterHandlerInput {
  artifactSha256: string | null;
  binaryVersion: string;
  buildNumber: string | null;
  buildTime: Date | null;
  checkoutCommit: string | null;
  checkoutDirty: boolean | null;
  deploymentId: string;
  dryRun: boolean;
  embeddedBundle: RegisterEmbeddedBundleInput | null;
  engine: string | null;
  fingerprint: string | null;
  fingerprintSource: BinaryVersionRegistrationValueSource | null;
  force: boolean;
  jobId: string;
  platform: BinaryVersionPlatform | null;
  previewToken?: string;
  registeredBy: string | null;
  storedBundleCheck: StoredEmbeddedBundleCheck | null;
  versionSource: BinaryVersionRegistrationValueSource;
}

export interface BinaryVersionRemoveHandlerInput {
  binaryVersion: string;
  deploymentId: string;
  dryRun: boolean;
  jobId: string;
  previewToken?: string;
  requestedBy: string | null;
}

export interface BinaryVersionRouteHandlers {
  get(deploymentId: string, binaryVersion: string): Promise<GetBinaryVersionResult>;
  list(deploymentId: string): Promise<
    | { binaryVersions: BinaryVersionListEntry[]; outcome: "found" }
    | { outcome: "not_found"; reason: "deployment_not_found" }
  >;
  register(
    input: BinaryVersionRegisterHandlerInput,
  ): Promise<RegisterBinaryVersionResult>;
  remove(
    input: BinaryVersionRemoveHandlerInput,
  ): Promise<RemoveBinaryVersionResult>;
}

export type {
  BinaryVersionDeliveryChange,
  BinaryVersionListEntry,
  BinaryVersionReconcilePlan,
  BinaryVersionRecord,
  ReleaseTargetView,
};

export interface ReleaseReadRouteHandler {
  (releaseId: string): Promise<ReleaseReadHandlerResult>;
}

export interface ReleaseListHandlerInput {
  /** When set, lists only releases whose explicit or resolved targets match. */
  binaryVersion: BinaryVersionFilter | null;
  deploymentId: string;
  includeMetrics: boolean;
  limit: number;
  offset: number;
}

export type ReleaseListHandlerResult =
  | {
      outcome: "found";
      releases: Array<{
        release: Release;
        job: ReleaseJob | null;
        metrics?: ReleaseMetrics;
      }>;
      pagination: {
        limit: number;
        offset: number;
        total: number;
      };
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface ReleaseListRouteHandler {
  (input: ReleaseListHandlerInput): Promise<ReleaseListHandlerResult>;
}

export interface DeploymentMetricsHandlerInput {
  deploymentId: string;
  limit: number;
  offset: number;
}

export type DeploymentMetricsHandlerResult =
  | {
      outcome: "found";
      releases: Array<{
        releaseId: string;
        releaseLabel: string;
        targetBinaryVersion: string;
        targetPackageHash: string | null;
        metrics: ReleaseMetrics;
      }>;
      pagination: {
        limit: number;
        offset: number;
        total: number;
      };
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface DeploymentMetricsRouteHandler {
  (
    input: DeploymentMetricsHandlerInput,
  ): Promise<DeploymentMetricsHandlerResult>;
}

export interface DeploymentTimeseriesHandlerInput {
  /** When set, series and totals include only events matching this filter. */
  binaryVersion: BinaryVersionFilter | null;
  deploymentId: string;
  /** Inclusive, already truncated down to the UTC day boundary. */
  from: Date;
  seriesLimit: number;
  /** Exclusive. */
  to: Date;
}

/** One UTC-day bucket of counters; buckets with no events are omitted. */
export interface TimeseriesBucket {
  /** COUNT(DISTINCT device_id) over Active events in the bucket. */
  activeDevices: number;
  bucketStart: Date;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
}

export interface TimeseriesSeries {
  points: TimeseriesBucket[];
  /** Null when the hash matches no release (deleted release, embedded binary). */
  releaseId: string | null;
  releaseLabel: string | null;
  targetPackageHash: string | null;
}

export type DeploymentTimeseriesHandlerResult =
  | {
      /**
       * Binary versions that reported in the range, independent of
       * `binaryVersion`, newest comparable token first.
       */
      binaryVersions: string[];
      outcome: "found";
      /**
       * When the newest precomputed day inside the range was computed; null
       * when the read used no precomputed day.
       */
      refreshedAt: Date | null;
      series: TimeseriesSeries[];
      seriesTruncated: boolean;
      /**
       * Deployment-wide per-bucket aggregates across ALL hashes, including
       * series dropped by the series cap. `activeDevices` here counts each
       * device once per bucket, so summing `series` does not reproduce it.
       */
      totals: TimeseriesBucket[];
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface DeploymentTimeseriesRouteHandler {
  (
    input: DeploymentTimeseriesHandlerInput,
  ): Promise<DeploymentTimeseriesHandlerResult>;
}

export interface MonthlyActiveDevicesMonth {
  /** Estimated distinct devices that reported Active in the UTC month. */
  activeDevices: number;
  /** When counting began in the month across the server, UTC, `YYYY-MM-DD`. */
  firstDay: string;
  /** UTC calendar month, `YYYY-MM`. */
  month: string;
}

export interface MonthlyActiveDevices {
  /** Last UTC day the figures can include, `YYYY-MM-DD`; null before the first fold run. */
  dataThrough: string | null;
  /** Newest month first. */
  months: MonthlyActiveDevicesMonth[];
}

export interface DeploymentMonthlyActiveDevicesRouteHandler {
  (deploymentId: string): Promise<MonthlyActiveDevices>;
}

export type ReleaseMetricsReadHandlerResult =
  | {
      /**
       * Lifetime counters for this package hash split by the reporting
       * binary version, newest comparable first; null version last.
       */
      binaryVersions: Array<{
        binaryVersion: string | null;
        downloaded: number;
        failed: number;
        installed: number;
        success: number;
      }>;
      outcome: "found";
      release: {
        delivery: ReleaseDeliveryBreakdown;
        releaseId: string;
        releaseLabel: string;
        targetBinaryVersion: string;
        targetPackageHash: string | null;
        metrics: ReleaseMetrics;
      };
    }
  | {
      outcome: "not_found";
      reason: "release_not_found";
    };

export interface ReleaseMetricsReadRouteHandler {
  (releaseId: string): Promise<ReleaseMetricsReadHandlerResult>;
}

export interface FailureCodesHandlerInput {
  /** The `attributes.reason` bucket being drilled into. */
  reason: string;
}

/** Identifies one `payload.code` bucket under a reason. */
export interface FailureBucketHandlerInput extends FailureCodesHandlerInput {
  /** Null selects the bucket of failures whose payload carried no code. */
  code: string | null;
}

export interface FailureEventsHandlerInput extends FailureBucketHandlerInput {
  /** Opaque keyset cursor; null starts at the newest event. */
  cursor: string | null;
  limit: number;
}

export type DeploymentFailureCodesHandlerResult =
  | {
      outcome: "found";
      codes: FailureCodeBreakdown[];
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface DeploymentFailureCodesRouteHandler {
  (
    deploymentId: string,
    input: FailureCodesHandlerInput,
  ): Promise<DeploymentFailureCodesHandlerResult>;
}

export type ReleaseFailureCodesHandlerResult =
  | {
      outcome: "found";
      codes: FailureCodeBreakdown[];
      /**
       * The hash the breakdown was scoped to. Null while a release is still
       * being processed and has no hash yet, where no failure can be
       * attributed to it and `codes` is therefore empty.
       */
      targetPackageHash: string | null;
    }
  | {
      outcome: "not_found";
      reason: "release_not_found";
    };

export interface ReleaseFailureCodesRouteHandler {
  (
    releaseId: string,
    input: FailureCodesHandlerInput,
  ): Promise<ReleaseFailureCodesHandlerResult>;
}

export type FailureDistributionHandlerResult =
  | ({ outcome: "found" } & FailureDistribution)
  | {
      outcome: "not_found";
      reason: "deployment_not_found" | "release_not_found";
    };

export interface FailureDistributionRouteHandler {
  (
    resourceId: string,
    input: FailureBucketHandlerInput,
  ): Promise<FailureDistributionHandlerResult>;
}

export type FailureEventsHandlerResult =
  | ({ outcome: "found" } & FailureEventPage)
  | {
      outcome: "not_found";
      reason: "deployment_not_found" | "release_not_found";
    };

export interface FailureEventsRouteHandler {
  (
    resourceId: string,
    input: FailureEventsHandlerInput,
  ): Promise<FailureEventsHandlerResult>;
}

export interface ReleasePatchHandlerInput {
  createdBy: string | null;
  isMandatory?: boolean;
  jobId: string;
  releaseId: string;
  releaseNotes?: string | null;
  rolloutPercentage?: number;
  status?: "disabled" | "published";
  targetBinaryVersion?: string;
}

export type ReleasePatchHandlerResult =
  | {
      job: ReleaseJob;
      outcome: "updated";
      release: Release;
      warnings?: ReleaseCreationWarning[];
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "invalid";
      reason:
        | "automation_not_applicable"
        | "release_not_patchable"
        | "rollout_percentage_decrease"
        | "signature_required"
        | "status_transition_not_allowed";
    }
  | {
      outcome: "not_found";
      reason: "release_not_found";
    }
  | {
      outcome: "not_modified";
    };

export interface ReleasePatchRouteHandler {
  (
    input: ReleasePatchHandlerInput,
  ): Promise<ReleasePatchHandlerResult>;
}

export interface ReleasePromoteHandlerInput {
  createdBy: string | null;
  destinationDeploymentId: string;
  disabled: boolean;
  isMandatory?: boolean;
  jobId: string;
  noDuplicateReleaseError: boolean;
  releaseId: string;
  releaseNotes?: string | null;
  rolloutPercentage?: number;
  sourceReleaseId: string;
  targetBinaryVersion?: string;
}

export type ReleaseLifecycleCreateHandlerResult =
  | {
      job: ReleaseJob;
      outcome: "created";
      release: Release;
      phasedRollout?: PhasedRolloutDecision | null;
      warnings?: ReleaseCreationWarning[];
    }
  | {
      activeJob: {
        jobId: string;
        releaseId: string;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "conflict";
      reason: "active_rollout_exists";
    }
  | {
      latestRelease: {
        releaseId: string;
        releaseLabel: string;
        targetPackageHash: string;
      };
      outcome: "conflict";
      reason: "duplicate_release";
    }
  | {
      outcome: "conflict";
      reason: "rollback_no_op";
      noPreviousTarget?: true;
    }
  | {
      outcome: "conflict";
      reason: "rollback_target_changed";
    }
  | {
      appPlatform: AppPlatform;
      outcome: "conflict";
      reason: "platform_mismatch";
      requestPlatform: AppPlatform;
    }
  | {
      outcome: "invalid";
      reason: "release_not_promotable" | "signature_required";
    }
  | {
      outcome: "not_found";
      reason:
        | "deployment_not_found"
        | "release_not_found"
        | "rollback_target_not_found";
    };

export interface ReleasePromoteRouteHandler {
  (
    input: ReleasePromoteHandlerInput,
  ): Promise<ReleaseLifecycleCreateHandlerResult>;
}

export interface ReleasePreviewHandlerInput {
  actorUserId: string | null;
  blockOnFingerprintMismatch: boolean;
  deploymentId: string;
  fingerprint: string | null;
  fingerprintEngine: string | null;
  noDuplicateReleaseError: boolean;
  packageHash: string | null;
  platform: AppPlatform | null;
  signed: boolean;
  targetBinaryVersion: string | null;
}

export type ReleasePreviewHandlerResult =
  | {
      outcome: "found";
      preview: ReleasePreviewResult;
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface ReleasePreviewRouteHandler {
  (input: ReleasePreviewHandlerInput): Promise<ReleasePreviewHandlerResult>;
}

export type RollbackPreviewRouteHandler = (
  deploymentId: string, label: string | null, page?: { limit: number; offset: number },
) => Promise<RollbackPreview>;

export interface DeploymentRollbackHandlerInput {
  expectedTargetReleaseId?: string;
  createdBy: string | null;
  deploymentId: string;
  jobId: string;
  releaseId: string;
  targetReleaseLabel: string | null;
}

export interface DeploymentRollbackRouteHandler {
  (
    input: DeploymentRollbackHandlerInput,
  ): Promise<ReleaseLifecycleCreateHandlerResult>;
}

export interface MetricEventIngestHandlerInput {
  attributes: Record<string, unknown> | null;
  binaryVersion: string | null;
  deploymentKey: string;
  deviceId: string;
  emittedAt: Date;
  eventId: string;
  eventName: "Downloaded" | "Ready" | "Applied" | "Failed" | "Active";
  /** Keep the raw attributes.payload even if decoding fails. */
  failurePayload: Record<string, unknown> | null;
  id: string;
  platform: string | null;
  runningPackageHash: string | null;
  targetPackageHash: string | null;
}

export type MetricEventIngestHandlerResult = MetricIngestResult;

/** Takes the valid events of one request; one result per input, in input order. */
export interface MetricEventIngestRouteHandler {
  (
    inputs: MetricEventIngestHandlerInput[],
  ): Promise<MetricEventIngestHandlerResult[]>;
}

export interface IdempotencyStartHandlerInput {
  bodyHash: string;
  key: string;
  method: string;
  path: string;
}

export type IdempotencyStartHandlerResult =
  | {
      outcome: "started";
    }
  | {
      body: unknown;
      outcome: "replay";
      status: number;
    }
  | {
      outcome: "in_progress";
    }
  | {
      outcome: "mismatch";
    };

export interface IdempotencyCompleteHandlerInput {
  body: unknown;
  key: string;
  status: number;
}

export interface IdempotencyHandler {
  complete(input: IdempotencyCompleteHandlerInput): Promise<void>;
  start(
    input: IdempotencyStartHandlerInput,
  ): Promise<IdempotencyStartHandlerResult>;
}

export interface AuditEventWriteHandlerInput {
  action: string;
  actorId: string | null;
  actorType: string;
  afterState: Record<string, unknown> | null;
  beforeState: Record<string, unknown> | null;
  ip: string | null;
  requestId: string | null;
  resourceId: string;
  resourceType: string;
  result: "success" | "failure";
  teamId: string;
  userAgent: string | null;
}

export interface AuditEventWriteRouteHandler {
  (input: AuditEventWriteHandlerInput): Promise<void>;
}

export interface ReadinessCheckResult {
  checks: {
    db: "ok" | "error";
  };
  ok: boolean;
}

export interface ReadinessCheckRouteHandler {
  (): Promise<ReadinessCheckResult>;
}

export type ServerStatusProbeState = "error" | "ok" | "skipped";

/**
 * Every probe on `GET /v1/server/status` shares this envelope, so the
 * dashboard renders them uniformly and a new probe is one more key in
 * `ServerStatusChecks` rather than a new response shape. `ok` carries the
 * probe's details inline; `skipped` means the probe does not apply to this
 * process (for example no bucket in `api` mode, or the update check is
 * disabled) and is not a failure.
 */
export type ServerStatusProbe<TDetails extends object = Record<never, never>> =
  | ({ status: "ok" } & TDetails)
  | { error: string; status: "error" }
  | { reason: string; status: "skipped" };

export interface ServerStatusDiskDetails {
  free_bytes: number;
  /** Mount the numbers describe — the server container's root today. */
  path: string;
  total_bytes: number;
}

/**
 * Reachability of `PUBLIC_BASE_URL` (the origin SDK clients download
 * artifacts from), probed from the server process. It lives here rather than
 * in the dashboard because the SPA ships with `connect-src 'self'`, which
 * blocks a browser-side fetch to a separate storage or CDN origin.
 */
export interface ServerStatusDownloadUrlDetails {
  /** HTTP status the origin answered; a 403/404 on the prefix still counts. */
  http_status: number;
  url: string;
}

export interface ServerStatusLatestReleaseDetails {
  html_url: string;
  published_at: string | null;
  /** GitHub release tag, e.g. `codemagic-patch-server-v0.2.0`. */
  tag: string;
  /** The tag without its prefix, comparable to `version.running`. */
  version: string;
}

export interface ServerStatusChecks {
  database: ServerStatusProbe;
  disk: ServerStatusProbe<ServerStatusDiskDetails>;
  download_url: ServerStatusProbe<ServerStatusDownloadUrlDetails>;
  latest_release: ServerStatusProbe<ServerStatusLatestReleaseDetails>;
  storage: ServerStatusProbe;
}

/**
 * What this process sits on, derived from existing config rather than a new
 * env: the bundled Compose overlays pin `DATABASE_URL` to host `postgres` and
 * `S3_ENDPOINT` to host `minio`, so those literals identify a bundled
 * service; anything else is operator-managed. `hosting` comes from the
 * entrypoint (`mainManaged` vs `main`). The dashboard uses it to drop cards
 * that only describe the bundled single-VM install.
 */
export interface ServerStatusTopology {
  database: "bundled" | "external";
  hosting: "managed" | "self-hosted";
  /** `none` is the in-process memory adapter (local dev, `api` mode). */
  storage: "bundled" | "external" | "none";
}

export interface ServerStatus {
  verdict: "ok" | "failing";
  warnings: Array<{ code: string; detail: string }>;
  checks: ServerStatusChecks;
  topology: ServerStatusTopology;
  version: {
    /** `server/package.json` version of the running process. */
    running: string | null;
    /** null when either side is unknown or not semver. */
    update_available: boolean | null;
  };
}

export interface ServerStatusRouteHandler {
  (): Promise<ServerStatus>;
}

export interface ServerUpdateNotice {
  latestVersion: string;
  runningVersion: string;
}

/**
 * Synchronous, non-blocking provider of an available self-hosted server update,
 * used by the control-plane `onSend` hook to attach response headers.
 */
export type ServerUpdateProvider = () => ServerUpdateNotice | null;

export interface BuildAppOptions {
  apiTokenCreateHandler?: ApiTokenCreateRouteHandler;
  apiTokenDeleteHandler?: ApiTokenDeleteRouteHandler;
  apiTokenListHandler?: ApiTokenListRouteHandler;
  credentialsRevokeAllHandler?: CredentialsRevokeAllRouteHandler;
  appCreateHandler?: AppCreateRouteHandler;
  appDeleteHandler?: AppDeleteRouteHandler;
  appUpdateHandler?: AppUpdateRouteHandler;
  appTransferHandler?: AppTransferRouteHandler;
  binaryVersionHandlers?: BinaryVersionRouteHandlers;
  deploymentClearHandler?: DeploymentClearRouteHandler;
  deploymentCreateHandler?: DeploymentCreateRouteHandler;
  deploymentDeleteHandler?: DeploymentDeleteRouteHandler;
  deploymentFailureCodesHandler?: DeploymentFailureCodesRouteHandler;
  deploymentFailureDistributionHandler?: FailureDistributionRouteHandler;
  deploymentFailureEventsHandler?: FailureEventsRouteHandler;
  deploymentMetricsHandler?: DeploymentMetricsRouteHandler;
  deploymentMonthlyActiveDevicesHandler?: DeploymentMonthlyActiveDevicesRouteHandler;
  deploymentReadHandler?: DeploymentReadRouteHandler;
  rollbackPreviewHandler?: RollbackPreviewRouteHandler;
  deploymentRollbackHandler?: DeploymentRollbackRouteHandler;
  deploymentTimeseriesHandler?: DeploymentTimeseriesRouteHandler;
  deploymentUpdateHandler?: DeploymentUpdateRouteHandler;
  iamInvitationCreateHandler?: IamInvitationCreateRouteHandler;
  iamInvitationListHandler?: IamInvitationListRouteHandler;
  iamInvitationReadHandler?: IamInvitationReadRouteHandler;
  iamInvitationRevokeHandler?: IamInvitationRevokeRouteHandler;
  iamRoleBindingCreateHandler?: IamRoleBindingCreateRouteHandler;
  iamRoleBindingDeleteHandler?: IamRoleBindingDeleteRouteHandler;
  iamRoleBindingListHandler?: IamRoleBindingListRouteHandler;
  iamRoleBindingReadHandler?: IamRoleBindingReadRouteHandler;
  iamRoleBindingUpdateHandler?: IamRoleBindingUpdateRouteHandler;
  iamRoleListHandler?: IamRoleListRouteHandler;
  iamUserProvisionHandler?: IamUserProvisionRouteHandler;
  iamUserTokenRotateHandler?: IamUserTokenRotateRouteHandler;
  appDeploymentsListHandler?: AppDeploymentsListRouteHandler;
  appReadHandler?: AppReadRouteHandler;
  auditEventWriteHandler?: AuditEventWriteRouteHandler;
  authorizationService?: AuthorizationService;
  controlPlaneAuthHandler?: ControlPlaneAuthHandler;
  /**
   * Absolute path of a built dashboard SPA. When set (and mode serves the
   * API), static assets are served from it, `/` and unknown non-API paths
   * fall back to `index.html`, and dashboard security headers are added.
   */
  dashboardStaticDir?: string;
  /**
   * Serve HTTP/2 cleartext (h2c) instead of HTTP/1.1. The server then speaks
   * only HTTP/2; a fronting layer (e.g. Cloud Run with use-http2) must
   * convert client traffic.
   */
  http2Cleartext?: boolean;
  idempotencyHandler?: IdempotencyHandler;
  loggerInstance?: FastifyBaseLogger;
  maxUploadSizeBytes?: number;
  metricEventIngestHandler?: MetricEventIngestRouteHandler;
  mode?: ServerMode;
  oauthCallbackHandler?: OAuthCallbackRouteHandler;
  oauthCliAuthorizationIssueHandler?: OAuthCliAuthorizationIssueRouteHandler;
  oauthCliExchangeHandler?: OAuthCliExchangeRouteHandler;
  oauthLogoutHandler?: OAuthLogoutRouteHandler;
  oauthRefreshHandler?: OAuthRefreshRouteHandler;
  oauthWebConfig?: OAuthWebConfig;
  readinessCheckHandler?: ReadinessCheckRouteHandler;
  releaseCreationHandler?: ReleaseCreationRouteHandler;
  releaseCreationPreflightHandler?: ReleaseCreationPreflightRouteHandler;
  releaseGateCheckHandler?: ReleaseGateCheckRouteHandler;
  releaseFailureCodesHandler?: ReleaseFailureCodesRouteHandler;
  releaseFailureDistributionHandler?: FailureDistributionRouteHandler;
  releaseFailureEventsHandler?: FailureEventsRouteHandler;
  releaseListHandler?: ReleaseListRouteHandler;
  releaseMetricsReadHandler?: ReleaseMetricsReadRouteHandler;
  rolloutPauseHandler?: RolloutPauseHandler;
  releasePatchHandler?: ReleasePatchRouteHandler;
  releasePreviewHandler?: ReleasePreviewRouteHandler;
  releasePromoteHandler?: ReleasePromoteRouteHandler;
  releaseReadHandler?: ReleaseReadRouteHandler;
  releaseUploadStorage?: StorageAdapter;
  /**
   * Client download origin (`CodemagicPatchDownloadBaseUrl`) and, when the
   * operator set one, the URL a CLI passes as `--server-url`. Served by
   * `GET /v1/sdk-config`.
   */
  sdkConfig?: {
    apiUrl?: string | null;
    downloadBaseUrl: string;
  };
  serverStatusHandler?: ServerStatusRouteHandler;
  serverUpdateProvider?: ServerUpdateProvider;
  /**
   * The Slack management routes answer 501 without it, and `/patch` answers
   * only Slack's `ssl_check`.
   */
  slackConnectionHandlers?: SlackConnectionHandlers;
  teamAppsListHandler?: TeamAppsListRouteHandler;
  teamCreateHandler?: TeamCreateRouteHandler;
  teamListHandler?: TeamListRouteHandler;
  teamReadHandler?: TeamReadRouteHandler;
  userProfileHandler?: UserProfileRouteHandler;
  /** The webhook management routes answer 501 without it. */
  webhookHandlers?: WebhookRouteHandlers;
  workerReconcileHandler?: WorkerReconcileRouteHandler;
  workerSharedSecret?: string;
}
