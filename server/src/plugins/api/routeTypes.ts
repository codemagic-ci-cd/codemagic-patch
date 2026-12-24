import type { StorageAdapter } from "../../adapters";
import type { AuthorizationService } from "../../app/authorizationService";
import type { ControlPlaneAuthHandler } from "../../app/controlPlaneAuth";
import type { SlackConnectionHandlers } from "../../slack/handlers";
import type { WebhookRouteHandlers } from "../../webhooks/handlers";
import type {
  ApiTokenCreateRouteHandler,
  ApiTokenDeleteRouteHandler,
  ApiTokenListRouteHandler,
  CredentialsRevokeAllRouteHandler,
  AppCreateRouteHandler,
  AppDeleteRouteHandler,
  AppDeploymentsListRouteHandler,
  AppReadRouteHandler,
  AppTransferRouteHandler,
  AppUpdateRouteHandler,
  AuditEventWriteRouteHandler,
  BinaryVersionRouteHandlers,
  DeploymentClearRouteHandler,
  DeploymentCreateRouteHandler,
  DeploymentDeleteRouteHandler,
  DeploymentFailureCodesRouteHandler,
  FailureDistributionRouteHandler,
  FailureEventsRouteHandler,
  DeploymentMetricsRouteHandler,
  DeploymentMonthlyActiveDevicesRouteHandler,
  DeploymentReadRouteHandler,
  DeploymentRollbackRouteHandler,
  RollbackPreviewRouteHandler,
  DeploymentTimeseriesRouteHandler,
  DeploymentUpdateRouteHandler,
  IamInvitationCreateRouteHandler,
  IamInvitationListRouteHandler,
  IamInvitationReadRouteHandler,
  IamInvitationRevokeRouteHandler,
  IamRoleBindingCreateRouteHandler,
  IamRoleBindingDeleteRouteHandler,
  IamRoleBindingListRouteHandler,
  IamRoleBindingReadRouteHandler,
  IamRoleBindingUpdateRouteHandler,
  IamRoleListRouteHandler,
  IamUserProvisionRouteHandler,
  IamUserTokenRotateRouteHandler,
  IdempotencyHandler,
  MetricEventIngestRouteHandler,
  OAuthCallbackRouteHandler,
  OAuthCliAuthorizationIssueRouteHandler,
  OAuthCliExchangeRouteHandler,
  OAuthLogoutRouteHandler,
  OAuthRefreshRouteHandler,
  OAuthWebConfig,
  ReadinessCheckRouteHandler,
  ReleaseCreationPreflightRouteHandler,
  ReleaseCreationRouteHandler,
  ReleaseGateCheckRouteHandler,
  ReleaseListRouteHandler,
  ReleaseFailureCodesRouteHandler,
  ReleaseMetricsReadRouteHandler,
  RolloutPauseHandler,
  ReleasePatchRouteHandler,
  ReleasePreviewRouteHandler,
  ReleasePromoteRouteHandler,
  ReleaseReadRouteHandler,
  ServerStatusRouteHandler,
  ServerUpdateProvider,
  TeamAppsListRouteHandler,
  TeamCreateRouteHandler,
  TeamListRouteHandler,
  TeamReadRouteHandler,
  UserProfileRouteHandler,
} from "../../app/types";

export interface ReleaseCreationParams {
  deploymentId: string;
}

export interface PaginationQuery {
  limit?: unknown;
  offset?: unknown;
}

export interface ReleaseListQuery extends PaginationQuery {
  binary_version?: unknown;
  binary_version_prefix?: unknown;
  include?: unknown;
}

export interface FailureCodesQuery {
  reason?: string;
}

export interface FailureBucketQuery extends FailureCodesQuery {
  /** Omitted selects the no-code bucket, matching a payload with none. */
  code?: string;
}

export interface FailureEventsQuery extends FailureBucketQuery {
  cursor?: string;
  limit?: string;
}

export interface TimeseriesRangeQuery {
  binary_version?: unknown;
  binary_version_prefix?: unknown;
  from?: unknown;
  series_limit?: unknown;
  to?: unknown;
}

export interface TeamParams {
  teamId: string;
}

export interface AppParams {
  appId: string;
}

export interface DeploymentParams {
  deploymentId: string;
}

export interface ReleaseReadParams {
  releaseId: string;
}

export interface TeamCreateBody {
  name?: unknown;
  owner?: unknown;
}

export interface AppCreateBody {
  framework?: unknown;
  name?: unknown;
  platform?: unknown;
  require_code_signing?: unknown;
  team_id?: unknown;
}

export interface AppUpdateBody {
  framework?: unknown;
  name?: unknown;
  platform?: unknown;
  require_code_signing?: unknown;
}

export interface AppTransferBody {
  team_id?: unknown;
}

export interface DeploymentCreateBody {
  name?: unknown;
  protected?: unknown;
  require_promotion?: unknown;
  require_service_account?: unknown;
}

export interface DeploymentUpdateBody {
  phased_rollout?: unknown;
  auto_disable?: unknown;
  name?: unknown;
  protected?: unknown;
  require_promotion?: unknown;
  require_service_account?: unknown;
}

export interface ReleasePatchBody {
  is_mandatory?: boolean;
  release_notes?: string | null;
  rollout_percentage?: number;
  status?: string;
  target_binary_version?: string;
}

export interface ReleasePromoteBody {
  destination_deployment_id?: unknown;
  disabled?: unknown;
  is_mandatory?: unknown;
  no_duplicate_release_error?: unknown;
  release_notes?: unknown;
  rollout_percentage?: unknown;
  target_binary_version?: unknown;
}

export interface DeploymentRollbackBody {
  expected_target_release_id?: unknown;
  target_release_label?: unknown;
}

export interface ApiTokenCreateBody {
  display_name?: unknown;
  expires_in_days?: unknown;
}

export interface OAuthCallbackBody {
  code?: unknown;
  code_verifier?: unknown;
  provider?: unknown;
  redirect_uri?: unknown;
}

export interface OAuthCliAuthorizationIssueBody {
  code_challenge?: unknown;
  port?: unknown;
}

export interface OAuthCliExchangeBody {
  code?: unknown;
  code_verifier?: unknown;
}

export interface OAuthRefreshBody {
  refresh_token?: unknown;
}

export interface MetricEventBatchRequestBody {
  events?: unknown;
}

export interface ApiTokenParams {
  tokenId: string;
}

export interface IamRoleBindingListQuery {
  team_id?: unknown;
}

export interface IamRoleBindingBody {
  email?: unknown;
  role_id?: unknown;
  team_id?: unknown;
  user_id?: unknown;
}

export interface IamRoleBindingUpdateBody {
  role_id?: unknown;
}

export interface IamRoleBindingParams {
  bindingId: string;
}

export interface IamInvitationListQuery {
  status?: unknown;
  team_id?: unknown;
}

export interface IamInvitationBody {
  email?: unknown;
  expires_in_days?: unknown;
  github_handle?: unknown;
  role_id?: unknown;
  team_id?: unknown;
}

export interface IamInvitationParams {
  invitationId: string;
}

export interface IamUserProvisionBody {
  display_name?: unknown;
  email?: unknown;
  expires_in_days?: unknown;
  role_id?: unknown;
  team_id?: unknown;
  token_display_name?: unknown;
}

export interface IamUserParams {
  userId: string;
}

export interface IamUserTokenRotateBody {
  expires_in_days?: unknown;
  team_id?: unknown;
  token_display_name?: unknown;
}

export interface ApiRoutesOptions {
  apiTokenCreateHandler?: ApiTokenCreateRouteHandler;
  apiTokenDeleteHandler?: ApiTokenDeleteRouteHandler;
  apiTokenListHandler?: ApiTokenListRouteHandler;
  credentialsRevokeAllHandler?: CredentialsRevokeAllRouteHandler;
  appCreateHandler?: AppCreateRouteHandler;
  appDeleteHandler?: AppDeleteRouteHandler;
  appDeploymentsListHandler?: AppDeploymentsListRouteHandler;
  appReadHandler?: AppReadRouteHandler;
  appTransferHandler?: AppTransferRouteHandler;
  appUpdateHandler?: AppUpdateRouteHandler;
  auditEventWriteHandler?: AuditEventWriteRouteHandler;
  authorizationService?: AuthorizationService;
  controlPlaneAuthHandler: ControlPlaneAuthHandler;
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
  idempotencyHandler?: IdempotencyHandler;
  maxUploadSizeBytes: number;
  metricEventIngestHandler?: MetricEventIngestRouteHandler;
  mode: "all" | "api";
  oauthCallbackHandler?: OAuthCallbackRouteHandler;
  oauthCliAuthorizationIssueHandler?: OAuthCliAuthorizationIssueRouteHandler;
  oauthCliExchangeHandler?: OAuthCliExchangeRouteHandler;
  oauthLogoutHandler?: OAuthLogoutRouteHandler;
  oauthRefreshHandler?: OAuthRefreshRouteHandler;
  oauthWebConfig?: OAuthWebConfig;
  readinessCheckHandler?: ReadinessCheckRouteHandler;
  releaseCreationHandler?: ReleaseCreationRouteHandler;
  releaseCreationPreflightHandler?: ReleaseCreationPreflightRouteHandler;
  releaseFailureCodesHandler?: ReleaseFailureCodesRouteHandler;
  releaseFailureDistributionHandler?: FailureDistributionRouteHandler;
  releaseFailureEventsHandler?: FailureEventsRouteHandler;
  releaseListHandler?: ReleaseListRouteHandler;
  releaseMetricsReadHandler?: ReleaseMetricsReadRouteHandler;
  rolloutPauseHandler?: RolloutPauseHandler;
  releasePatchHandler?: ReleasePatchRouteHandler;
  releasePreviewHandler?: ReleasePreviewRouteHandler;
  releaseGateCheckHandler?: ReleaseGateCheckRouteHandler;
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
  slackConnectionHandlers?: SlackConnectionHandlers;
  teamAppsListHandler?: TeamAppsListRouteHandler;
  teamCreateHandler?: TeamCreateRouteHandler;
  teamListHandler?: TeamListRouteHandler;
  teamReadHandler?: TeamReadRouteHandler;
  userProfileHandler?: UserProfileRouteHandler;
  binaryVersionHandlers?: BinaryVersionRouteHandlers;
  webhookHandlers?: WebhookRouteHandlers;
}
