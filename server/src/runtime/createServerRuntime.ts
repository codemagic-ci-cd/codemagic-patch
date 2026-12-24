import { requireDisable, requireStep } from "../repositories/autoDisable";
import { randomUUID } from "node:crypto";

import { S3Client } from "@aws-sdk/client-s3";
import { Storage } from "@google-cloud/storage";

import {
  BaseUrlDeliveryAdapter,
  CloudFrontDeliveryAdapter,
  CloudflareDeliveryAdapter,
  createNativeGcsStorageClient,
  type DeliveryAdapter,
  GcsStorageAdapter,
  type JobQueueAdapter,
  type StorageAdapter,
  InMemoryStorageAdapter,
  InProcessJobQueue,
  S3StorageAdapter,
} from "../adapters";
import {
  createDatabasePool,
  dbMigrations,
  migrateDatabase,
  QUERY_TIMEOUT_MS,
  queryWithTimeout,
  type DatabasePool,
  type SqlMigration,
} from "../db";
import type {
  ApiTokenId,
  AppId,
  DeploymentId,
  MembershipId,
  OAuthSessionId,
  ReleaseId,
  ReleaseJobId,
  RoleBindingId,
  RoleDefinitionId,
  TeamId,
  TeamInvitationId,
  UserId,
} from "../domain";
import {
  createPostgresAuditRepository,
  createPostgresBinaryVersionRepository,
  createPostgresIamInvitationRepository,
  createPostgresIamRepository,
  createPostgresSlackConnectionRepository,
  createPostgresWebhookRepository,
  createPostgresIdempotencyRepository,
  createPostgresAuthRepository,
  createPostgresManagementRepository,
  createPostgresMetricsRepository,
  createPostgresReconcileContextRepository,
  createPostgresReleaseArtifactRepository,
  createPostgresReleaseRepository,
  createPostgresReleaseFinalizeRepository,
  createPostgresReleaseJobRepository,
  createPostgresReleaseTargetRepository,
  createPostgresTeamOwnerInvitationRepository,
  ZERO_RELEASE_METRICS,
  type AppDeleteStaticState,
  type AuditRepository,
  type AuthRepository,
  type DeploymentClearStaticState,
  type DeploymentDeleteStaticState,
  type CreateTeamInvitationResult,
  type ManagementRepository,
  type TeamInvitationTarget,
} from "../repositories";
import { evaluateDeploymentReleaseGates } from "../app/deploymentReleaseGates";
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
  IamRoleBindingCreateRouteHandler,
  IamRoleBindingDeleteRouteHandler,
  IamRoleBindingListRouteHandler,
  IamRoleBindingReadRouteHandler,
  IamRoleBindingUpdateRouteHandler,
  IamInvitationCreateHandlerInput,
  IamInvitationCreateHandlerResult,
  IamInvitationCreateRouteHandler,
  IamInvitationListRouteHandler,
  IamInvitationReadRouteHandler,
  IamInvitationRevokeRouteHandler,
  IamInvitationRouteModel,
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
  ReleaseCreationPreflightRouteHandler,
  ReleaseCreationRouteHandler,
  ReleaseFailureCodesRouteHandler,
  ReleaseListRouteHandler,
  ReleaseMetricsReadRouteHandler,
  ReadinessCheckResult,
  ServerStatusRouteHandler,
  ServerUpdateProvider,
  ReleaseGateCheckRouteHandler,
  RolloutPauseHandler,
  ReleasePatchRouteHandler,
  ReleasePreviewRouteHandler,
  ReleasePromoteRouteHandler,
  ReleaseReadRouteHandler,
  TeamAppsListRouteHandler,
  TeamCreateRouteHandler,
  TeamListRouteHandler,
  TeamReadRouteHandler,
  UserProfileRouteHandler,
} from "../app/types";
import { createSlackConnectionHandlers, type SlackConnectionHandlers } from "../slack/handlers";
import { createWebhookDeliverer } from "../webhooks/deliver";
import { createWebhookHandlers, type WebhookRouteHandlers } from "../webhooks/handlers";
import { createReleaseWebhookRecorder } from "../webhooks/recordReleaseEvent";
import type { AuthNAdapter } from "../app/authNAdapter";
import {
  createAuthNAdapterRegistry,
  type AuthNAdapterRegistration,
} from "../app/authNAdapterRegistry";
import { assembleDeploymentTimeseries } from "../app/metricsTimeseries";
import { createLatestServerReleaseLookup } from "../app/latestServerRelease";
import {
  collectServerStatus,
  compareRunningToLatest,
  downloadUrlProbe,
  readProcessDisk,
  readinessProbe,
  resolveServerStatusTopology,
  skipProbe,
} from "../app/serverStatus";
import { METRICS_FAILURE_DISTRIBUTION_LIMIT } from "../plugins/api/routeConstants";
import {
  WEB_OAUTH_PROVIDERS,
  webOAuthProviderDescriptor,
} from "../app/webOAuthProviders";
import {
  createGitHubUserLookupService,
  type GitHubUserLookupService,
} from "../app/githubUserLookupService";
import {
  createApiTokenMaskedPrefix,
  generateApiToken,
} from "../app/apiToken";
import { canonicalizeEmail } from "../app/email";
import {
  createOAuthSessionRouteHandlers,
  type OAuthInitialAdminTeamMembershipService,
  type OAuthInvitationFulfillmentService,
  type OAuthSessionHandlerIdGenerator,
  type OAuthSignInGrantService,
} from "../app/oauthSessionHandlers";
import {
  createAuthorizationService,
  type AuthorizationService,
} from "../app/authorizationService";
import {
  createDbApiTokenControlPlaneAuth,
  type ControlPlaneAuthHandler,
} from "../app/controlPlaneAuth";
import {
  makeDeploymentMetaPublicKey,
  makeFallbackManifestPublicKey,
  makeManifestPublicKey,
  manifestSerializer,
  reconcileRelease,
  startupSweep,
  type ReconcileResult,
} from "../worker/index";
import { sortBinaryVersionsDescending } from "../worker/binaryVersionPrecedence";
import { createTelemetryReporter } from "../app/telemetryReport";
import { getServerVersion, readServerVersion } from "../version";
import type { RuntimeConfig } from "./config";
import { createNoopLogger, type RuntimeLogger } from "./logger";
import { RELEASE_HEALTH_INTERVAL_MS, createReleaseHealthTimer } from "./releaseHealthTimer";
import { createMetricFoldTimer } from "./metricFoldTimer";
import { createMetricProvisionalTimer } from "./metricProvisionalTimer";
import { createMetricIngestStatsTimer } from "./metricIngestStatsTimer";
import { createRecurringTask } from "./recurringTask";
import { createTelemetryReportTimer } from "./telemetryReportTimer";
import { createWebhookDeliveryTimer } from "./webhookDeliveryTimer";
import { createTrackedReconcileExecutor } from "./trackedReconcileExecutor";
import { recordAutoDisableHealthAlert } from "../webhooks/recordHealthAlert";
import { createReleaseJobId } from "../plugins/api/releaseIds";

// Self-host runs a single fixed team. The name is intentionally hard-coded
// (not configurable) so every deployment, CLI, and dashboard agree on it.
const DEFAULT_TEAM_NAME = "default-team";

export interface ServerRuntime {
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
  close(): Promise<void>;
  controlPlaneAuthHandler?: ControlPlaneAuthHandler;
  deploymentClearHandler?: DeploymentClearRouteHandler;
  deploymentCreateHandler?: DeploymentCreateRouteHandler;
  deploymentDeleteHandler?: DeploymentDeleteRouteHandler;
  deploymentFailureCodesHandler?: DeploymentFailureCodesRouteHandler;
  deploymentFailureDistributionHandler?: FailureDistributionRouteHandler;
  deploymentFailureEventsHandler?: FailureEventsRouteHandler;
  deploymentMetricsHandler?: DeploymentMetricsRouteHandler;
  /** Set only by an embedder; absent means the route answers 501. */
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
  metricEventIngestHandler?: MetricEventIngestRouteHandler;
  oauthCallbackHandler?: OAuthCallbackRouteHandler;
  oauthCliAuthorizationIssueHandler?: OAuthCliAuthorizationIssueRouteHandler;
  oauthCliExchangeHandler?: OAuthCliExchangeRouteHandler;
  oauthLogoutHandler?: OAuthLogoutRouteHandler;
  oauthRefreshHandler?: OAuthRefreshRouteHandler;
  oauthWebConfig?: OAuthWebConfig;
  readinessCheckHandler: () => Promise<ReadinessCheckResult>;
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
  serverStatusHandler?: ServerStatusRouteHandler;
  serverUpdateProvider?: ServerUpdateProvider;
  slackConnectionHandlers?: SlackConnectionHandlers;
  start(): Promise<void>;
  teamAppsListHandler?: TeamAppsListRouteHandler;
  teamCreateHandler?: TeamCreateRouteHandler;
  teamListHandler?: TeamListRouteHandler;
  teamReadHandler?: TeamReadRouteHandler;
  userProfileHandler?: UserProfileRouteHandler;
  binaryVersionHandlers?: BinaryVersionRouteHandlers;
  webhookHandlers?: WebhookRouteHandlers;
  workerReconcileHandler?: (jobId: string) => Promise<ReconcileResult>;
}

export interface ManagementIdGenerator {
  createAppId(): string;
  createDeploymentId(): string;
  createDeploymentKey(): string;
  createTeamId(): string;
}

export interface ServerRuntimeOptions {
  authNAdapter?: AuthNAdapter;
  /**
   * Replaces the built-in authorization service. The factory receives the
   * runtime's database pool, so embedders can layer custom policy on top of
   * (or delegate to) `createAuthorizationService(pool)`.
   */
  authorizationService?: (pool: DatabasePool) => AuthorizationService;
  /**
   * "auto" (default) idempotently provisions the fixed single-team setup on
   * boot. "none" skips it for embedders that manage team provisioning
   * themselves; the initial-admin bootstrap-team grant becomes a no-op.
   */
  bootstrapTeam?: "auto" | "none";
  /**
   * Additional migrations appended after the built-in chain. Tracked by name
   * in the same schema_migration table, so names must be unique across both.
   */
  extraMigrations?: readonly SqlMigration[];
  githubUserLookupService?: GitHubUserLookupService;
  /**
   * How this process is operated, reported on `GET /v1/server/status`.
   * "self-hosted" (default) is an operator-run install; "managed" is the
   * internal multi-team entrypoint, where upgrades are not the viewer's job,
   * so the GitHub release lookup is skipped and the dashboard hides the
   * version card.
   */
  hosting?: "managed" | "self-hosted";
  /**
   * Interval for the recurring job sweep that requeues expired-lease work
   * lost to a crashed instance. The boot sweep alone recovers such jobs only
   * on the first start after their lease expires; the interval closes the
   * gap for long-lived instances. 0 disables the recurring sweep.
   */
  jobSweepIntervalMs?: number;
  logger?: RuntimeLogger;
  managementIdGenerator?: ManagementIdGenerator;
  managementRetryLimit?: number;
  /**
   * Interval for folding raw metric events older than the eight-day raw
   * window into daily aggregates, in the modes that serve metrics (`all`,
   * `api`). The first fold runs right after start; the default is one day,
   * since a day only expires at UTC midnight. 0 disables folding.
   */
  metricFoldIntervalMs?: number;
  /**
   * Interval for refreshing the provisional daily aggregates of the days not
   * folded yet, in modes `all` and `api`. The first run starts right after
   * start. Default 5 minutes; 0 disables it.
   */
  metricProvisionalIntervalMs?: number;
  /**
   * Interval for judging the delivered releases of deployments with
   * auto-disable on, in modes `all` and `api`. The first run starts right after start.
   * Default 5 minutes; 0 disables it.
   */
  releaseHealthIntervalMs?: number;
  /**
   * Statement timeout of the metric read pool, also the limit of a whole
   * timeseries read. Default 30 seconds.
   */
  metricReadStatementTimeoutMs?: number;
  /** How long a metric read waits for a read connection. Default 30 seconds. */
  metricReadWaitTimeoutMs?: number;
  /** Webhook delivery tick; `<= 0` turns delivery off. Default 5 seconds. */
  webhookDeliveryIntervalMs?: number;
  oauthSessionIdGenerator?: OAuthSessionHandlerIdGenerator;
  /**
   * Replaces the post-sign-in grant hook (runs on web OAuth sign-ins).
   * Defaults to the initial-admin bootstrap-team ownership grant.
   */
  oauthSignInGrantService?: (pool: DatabasePool) => OAuthSignInGrantService;
  /**
   * Replaces the GitHub-config-derived web OAuth config served by
   * GET /v1/auth/oauth/web-config, so embedders that inject an authNAdapter
   * can point the dashboard login at their own authorize endpoint.
   */
  oauthWebConfig?: OAuthWebConfig;
  /**
   * Omitting telemetry disables reporting and instance ID creation. Only the API and
   * combined modes serve metrics.
   */
  telemetry?: {
    endpoint: string;
    fetchImpl?: typeof globalThis.fetch;
    initialDelayMs?: number;
    tickMs?: number;
    token?: string;
  };
}

export async function createServerRuntime(
  config: RuntimeConfig,
  options: ServerRuntimeOptions = {},
): Promise<ServerRuntime> {
  if (
    (config.mode === "all" || config.mode === "worker") &&
    !config.workerSharedSecret
  ) {
    throw new Error(
      "WORKER_SHARED_SECRET is required when worker capabilities are enabled",
    );
  }

  const needsControlPlaneAuth = config.mode === "all" || config.mode === "api";

  if (
    needsControlPlaneAuth &&
    config.webOAuthProviders.length === 0 &&
    !options.authNAdapter
  ) {
    const clientIdEnvNames = WEB_OAUTH_PROVIDERS.map(
      (descriptor) => `${descriptor.envPrefix}_OAUTH_CLIENT_ID`,
    );
    throw new Error(
      `${clientIdEnvNames.slice(0, -1).join(", ")}, or ${clientIdEnvNames.at(-1)} is required when control-plane auth is enabled`,
    );
  }

  if (
    needsControlPlaneAuth &&
    config.registrationMode === "invite_only" &&
    config.initialAdminEmails.length === 0
  ) {
    // Booting in this state would lock the deployment out permanently: the
    // first admin cannot sign in (registration is invite-only) and no admin
    // exists to send invitations.
    throw new Error(
      "INITIAL_ADMIN_EMAILS is required when registration is invite-only: set it so the first admin can sign in via OAuth, or set REGISTRATION_MODE=open. On a deployment upgraded from a pre-OAuth install, set it to the existing admin's email — their first sign-in links the OAuth identity to the existing account.",
    );
  }

  const logger = options.logger ?? createNoopLogger();
  const pool = createRequiredPool(config, logger);
  const metricReadPool = createMetricReadPool(config, options, logger);

  try {
    if (config.runMigrations) {
      // Boot migrations can wait on the advisory lock or run long DDL, so they
      // use a short-lived pool without the main pool's client-side query timeout.
      const migrationPool = createBootMigrationPool(config, logger);
      try {
        await migrateDatabase(
          migrationPool,
          options.extraMigrations?.length
            ? [...dbMigrations, ...options.extraMigrations]
            : undefined,
        );
      } finally {
        await migrationPool.end();
      }
    }

    const releaseRepository = createPostgresReleaseRepository(pool, metricReadPool);
    const auditRepository = createPostgresAuditRepository(pool);
    const idempotencyRepository = createPostgresIdempotencyRepository(pool);
    const metricsRepository = createPostgresMetricsRepository(
      pool,
      metricReadPool,
      { readTimeLimitMs: metricReadStatementTimeoutMs(options) },
    );
    const authRepository = needsControlPlaneAuth
      ? createPostgresAuthRepository(pool)
      : null;
    const iamInvitationRepository = authRepository
      ? createPostgresIamInvitationRepository(pool)
      : null;
    const controlPlaneAuthHandler = needsControlPlaneAuth
      ? createControlPlaneAuthHandler(authRepository)
      : undefined;
    const authorizationService = authRepository
      ? (options.authorizationService?.(pool) ?? createAuthorizationService(pool))
      : undefined;
    const userAuthHandlers = authRepository
      ? createUserAuthHandlers(authRepository)
      : {};
    // Web OAuth (authorization-code exchange) providers. Every config carries
    // a client secret (config parsing fails fast without one), so a configured
    // provider is always web-capable. The registry dispatches on the callback
    // body's provider and enforces the per-provider redirect-URI allowlists.
    // Injection always wins.
    const authNAdapterRegistrations: AuthNAdapterRegistration[] =
      config.webOAuthProviders.map((provider) => ({
        adapter: webOAuthProviderDescriptor(provider.provider).createAdapter(
          provider,
        ),
        allowedRedirectUris: provider.allowedRedirectUris,
        provider: provider.provider,
      }));
    const authNAdapter =
      authRepository && authNAdapterRegistrations.length > 0
        ? options.authNAdapter ??
          createAuthNAdapterRegistry(authNAdapterRegistrations)
        : options.authNAdapter;
    // Handle→subject directory lookup for GitHub-handle invitations. Enabled
    // whenever GitHub OAuth is configured (self-host always is); injection wins
    // for tests. Unauthenticated public lookups — see githubUserLookupService.
    const githubOAuth = config.webOAuthProviders.find(
      (provider) => provider.provider === "github",
    );
    const githubUserLookupService = githubOAuth
      ? (options.githubUserLookupService ??
        createGitHubUserLookupService({
          apiBaseUrl: githubOAuth.apiBaseUrl,
        }))
      : options.githubUserLookupService;
    const managementIdGenerator =
      options.managementIdGenerator ?? createDefaultManagementIdGenerator();
    // Bootstrap-team id, resolved after migrations (see ensureBootstrapTeam
    // below). The initial-admin membership service reads it lazily at sign-in
    // time, so it is always populated before any request is served.
    let bootstrapTeamId: TeamId | null = null;
    const initialAdminEmailSet = new Set(
      config.initialAdminEmails.map((email) => canonicalizeEmail(email)),
    );
    const oauthSignInGrantService = !authRepository
      ? undefined
      : options.oauthSignInGrantService
        ? options.oauthSignInGrantService(pool)
        : initialAdminEmailSet.size > 0
          ? createInitialAdminTeamMembershipService(
              authRepository,
              initialAdminEmailSet,
              () => bootstrapTeamId,
            )
          : undefined;
    // The device-poll secret fallback is applied here as well as in env
    // parsing so embedders that assemble RuntimeConfig objects directly keep
    // the no-migration guarantee.
    const oauthCliAuthSecret =
      config.oauthCliAuthSecret ?? config.oauthDevicePollTokenSecret;
    const oauthSessionHandlers =
      authRepository && authNAdapter
        ? createOAuthSessionRouteHandlers({
            accessTokenTtlSeconds: config.oauthAccessTokenTtlSeconds,
            authNAdapter,
            cliAuthSecret: oauthCliAuthSecret,
            idGenerator: options.oauthSessionIdGenerator,
            initialAdminEmails: config.initialAdminEmails,
            initialAdminTeamMembershipService: oauthSignInGrantService,
            invitationFulfillmentService: iamInvitationRepository
              ? createIamInvitationFulfillmentService(
                  iamInvitationRepository,
                  auditRepository,
                )
              : undefined,
            refreshTokenTtlDays: config.oauthRefreshTokenTtlDays,
            registrationMode: config.registrationMode,
            repository: authRepository,
            sessionMaxAgeDays: config.oauthSessionMaxAgeDays,
          })
        : {};
    // Web OAuth is enabled exactly when at least one web provider is
    // configured; the public web-config route serves 404 (about:blank)
    // otherwise. An injected web config wins so embedders with an injected
    // authNAdapter can drive the dashboard login without any provider config.
    const oauthWebConfigProviders = config.webOAuthProviders.map(
      (provider) => ({
        authorizeEndpoint: `${provider.oauthBaseUrl}${webOAuthProviderDescriptor(provider.provider).authorizePath}`,
        clientId: provider.clientId,
        provider: provider.provider,
        // The SPA omits the scope param when this is empty (Bitbucket).
        scopes: provider.scopes,
      }),
    );
    const oauthWebConfig: OAuthWebConfig | undefined =
      options.oauthWebConfig ??
      (oauthWebConfigProviders.length > 0
        ? { providers: oauthWebConfigProviders }
        : undefined);

    // The env parser's fail-fast only covers env-driven web provider
    // configs; an embedder injecting authNAdapter/oauthWebConfig bypasses it.
    // Without the CLI auth secret such a runtime would pass the CLI's
    // web-config probe, complete the browser sign-in, and then answer 501 at
    // the /cli/authorize approve step — the worst possible failure point. Fail
    // at boot instead.
    if (authRepository && authNAdapter && oauthWebConfig && !oauthCliAuthSecret) {
      throw new Error(
        "a CLI auth secret is required when web OAuth sign-in is served — set OAUTH_CLI_AUTH_SECRET (RuntimeConfig.oauthCliAuthSecret) or the legacy OAUTH_DEVICE_POLL_TOKEN_SECRET fallback; CLI browser login signs its authorization codes with it",
      );
    }
    const storage = config.mode === "api" ? null : createStorageAdapter(config);
    const delivery =
      config.mode === "api" ? null : createDeliveryAdapter(config);
    const managementRepository =
      config.mode === "all" || config.mode === "api"
        ? createPostgresManagementRepository(pool)
        : null;
    const iamRepository =
      managementRepository && authRepository
        ? createPostgresIamRepository(pool)
        : null;

    // Self-host single-team bootstrap: ensure the fixed `default-team` exists
    // (idempotently) once the schema is migrated. The id is captured so the
    // initial-admin membership service can grant ownership on sign-in.
    // Skipped when the embedder opts out via bootstrapTeam: "none"; the
    // initial-admin grant then short-circuits on the null team id.
    if (managementRepository && (options.bootstrapTeam ?? "auto") === "auto") {
      await assertSingleTeamScopeModel(pool);
      bootstrapTeamId = await ensureBootstrapTeam(
        managementRepository,
        DEFAULT_TEAM_NAME,
        logger,
      );
    }

    const managementHandlers = managementRepository
      ? createManagementHandlers(
          managementRepository,
          managementIdGenerator,
          options.managementRetryLimit ?? 3,
          authRepository,
          {
            githubUserLookupService,
            invitationTtlDays: config.iamInvitationTtlDays,
            repository: createPostgresTeamOwnerInvitationRepository(pool),
          },
          storage && delivery
            ? {
                clearDeploymentStaticState:
                  createDeploymentStaticStateClearer({
                    delivery,
                    logger,
                    manifestCacheControl: config.manifestCacheControl,
                    storage,
                  }),
                deleteDeploymentStaticState:
                  createDeploymentDeleteStaticStateCleaner({
                    clearDeploymentStaticState:
                      createDeploymentStaticStateClearer({
                        delivery,
                        logger,
                        manifestCacheControl: config.manifestCacheControl,
                        storage,
                      }),
                    delivery,
                    logger,
                    storage,
                  }),
                deleteEmbeddedBundles: createEmbeddedBundleDeleter({
                  logger,
                  storage,
                }),
                deleteAppStaticState: createAppDeleteStaticStateCleaner({
                  deleteDeploymentStaticState:
                    createDeploymentDeleteStaticStateCleaner({
                      clearDeploymentStaticState:
                        createDeploymentStaticStateClearer({
                          delivery,
                          logger,
                          manifestCacheControl: config.manifestCacheControl,
                          storage,
                        }),
                      delivery,
                      logger,
                      storage,
                    }),
                }),
              }
            : undefined,
        )
      : {};
    const iamHandlers = iamRepository ? createIamHandlers(iamRepository) : {};
    const webhookRepository = createPostgresWebhookRepository(pool);
    const webhookTargetOptions = {
      allowPrivateTargets: config.webhookAllowPrivateTargets,
    };
    // Delivery runs where the worker runs; the API-only process just queues.
    const webhookDeliveryTimer =
      config.mode === "all" || config.mode === "worker"
        ? createWebhookDeliveryTimer({
            deleteExpiredEvents: (before) => webhookRepository.deleteExpiredEvents(before),
            deliverer: createWebhookDeliverer({
              onAttempt(attempt) {
                if (attempt.error !== null) {
                  logger.warn(
                    { ...attempt, event: "webhook.delivery_failed" },
                    attempt.willRetry
                      ? "webhook delivery attempt failed; it will be retried"
                      : "webhook delivery failed",
                  );
                }
              },
              repository: webhookRepository,
              serverVersion: readServerVersion(),
              targetOptions: webhookTargetOptions,
            }),
            intervalMs: options.webhookDeliveryIntervalMs,
            logger,
          })
        : null;
    const recordReleaseWebhookEvent = createReleaseWebhookRecorder({
      createDeliveryId: () => createRandomPrefixedId("whd"),
      createEventId: () => createRandomPrefixedId("whe"),
      onError(error, context) {
        logger.error(
          { ...context, err: error, event: "webhook.record_failed" },
          "could not record the webhook event for a settled release job; the release is unaffected",
        );
      },
    });
    const binaryVersionRepository = createPostgresBinaryVersionRepository(pool);
    const webhookHandlers =
      config.mode === "all" || config.mode === "api"
        ? createWebhookHandlers({
            createDeliveryId: () => createRandomPrefixedId("whd"),
            createEndpointId: () => createRandomPrefixedId("wh"),
            createEventId: () => createRandomPrefixedId("whe"),
            onDeliveryQueued: () => webhookDeliveryTimer?.poke(),
            repository: webhookRepository,
            targetOptions: webhookTargetOptions,
          })
        : undefined;
    const slackConnectionHandlers =
      config.mode === "all" || config.mode === "api"
        ? createSlackConnectionHandlers({
            createConnectionId: () => createRandomPrefixedId("slk"),
            repository: createPostgresSlackConnectionRepository(pool),
          })
        : undefined;
    const iamUserProvisionHandlers =
      authRepository && iamRepository
        ? createIamUserProvisionHandler(iamRepository)
        : {};
    const iamInvitationHandlers = managementRepository && iamInvitationRepository
      ? createIamInvitationHandlers(
          iamInvitationRepository,
          config.iamInvitationTtlDays,
          githubUserLookupService,
        )
      : {};
    const dependencies =
      storage && delivery
        ? {
            artifactRepository: createPostgresReleaseArtifactRepository(pool),
            contextRepository: createPostgresReconcileContextRepository(
              pool,
              config.patchWindow,
            ),
            delivery,
            finalizeRepository: createPostgresReleaseFinalizeRepository(pool, {
              onReleaseSettled: recordReleaseWebhookEvent,
            }),
            jobRepository: createPostgresReleaseJobRepository(pool, {
              onReleaseSettled: recordReleaseWebhookEvent,
            }),
            logger: {
              warn(message: string, context?: Record<string, unknown>) {
                logger.warn(context ?? {}, message);
              },
            },
            releaseRepository,
            manifestCacheControl: config.manifestCacheControl,
            stagedBundleRetention: config.stagedBundleRetention,
            storage,
            targetRepository: createPostgresReleaseTargetRepository(pool),
          }
        : null;

    const reconcileWithLifecycleLogs = async (
      jobId: ReleaseJobId,
    ): Promise<ReconcileResult> => {
      if (!dependencies) {
        throw new Error("reconcile dependencies are not available");
      }

      const startedAt = Date.now();
      logger.info({ event: "release_job.started", jobId }, "release job started");

      const result = await reconcileRelease(jobId, dependencies);
      const durationMs = Date.now() - startedAt;
      // A settled job may have recorded a webhook event; send it now rather
      // than at the next tick.
      webhookDeliveryTimer?.poke();

      if (result.outcome === "succeeded") {
        logger.info(
          {
            durationMs,
            event: "release_job.succeeded",
            jobId,
            planSummary: result.planSummary,
          },
          "release job succeeded",
        );
      } else if (result.outcome === "noop") {
        logger.info(
          { durationMs, event: "release_job.noop", jobId, reason: result.reason },
          "release job was a noop",
        );
      } else if (result.retryable) {
        logger.warn(
          {
            attemptCount: result.retryAttemptCount,
            durationMs,
            event: "release_job.failed_retryable",
            jobId,
            reason: result.reason,
            stage: result.stage,
          },
          "release job failed and is retryable",
        );
      } else {
        logger.error(
          {
            durationMs,
            event: "release_job.failed_terminal",
            jobId,
            reason: result.reason,
            stage: result.stage,
          },
          "release job failed terminally",
        );
      }

      return result;
    };

    const executor = dependencies
      ? createTrackedReconcileExecutor(reconcileWithLifecycleLogs, {
          onBackgroundError(error, jobId) {
            logger.error(
              { err: error, event: "release_job.execution_error", jobId },
              "background reconcile failed",
            );
          },
        })
      : null;

    let queue: InProcessJobQueue | null = null;

    const runReconcile = async (
      jobId: ReleaseJobId,
    ): Promise<ReconcileResult> => {
      if (!executor) {
        throw new Error(
          "worker reconcile handler is not available in api mode",
        );
      }

      const result = await executor.execute(jobId);
      if (result.outcome === "failed" && result.retryable && queue) {
        const delayMs = computeRetryDelay(result.retryAttemptCount ?? 1);
        await queue.enqueue(jobId, { delayMs });
        logger.info(
          {
            attemptCount: result.retryAttemptCount,
            delayMs,
            event: "release_job.retry_scheduled",
            jobId,
          },
          "release job retry scheduled",
        );
      }

      return result;
    };

    const enqueueRecoveredJob = async (jobId: ReleaseJobId): Promise<void> => {
      if (queue) {
        await queue.enqueue(jobId);
        return;
      }

      executor?.executeInBackground(jobId);
    };

    const runSweepWithLogs = async (
      trigger: "interval" | "startup",
    ): Promise<void> => {
      const sweep = await startupSweep(pool, { enqueue: enqueueRecoveredJob });
      const recoveredJobCount =
        sweep.createdQueuedJobCount +
        sweep.requeuedExpiredRunningCount +
        sweep.requeuedStuckProcessingCount;
      const context = {
        createdQueuedJobCount: sweep.createdQueuedJobCount,
        event: "job_sweep.completed",
        recoveredJobCount,
        requeuedExpiredRunningCount: sweep.requeuedExpiredRunningCount,
        requeuedStuckProcessingCount: sweep.requeuedStuckProcessingCount,
        trigger,
      };

      if (recoveredJobCount > 0) {
        logger.warn(context, "job sweep recovered jobs from a prior run");
      } else if (trigger === "startup") {
        logger.info(context, "startup job sweep completed");
      }
      // Quiet interval sweeps: an empty result every interval is not signal.
    };
    const runStartupSweepWithLogs = () => runSweepWithLogs("startup");

    // The recurring sweep is what recovers a job orphaned by an instance
    // crash without waiting for the next boot: the boot sweep only ever sees
    // leases that expired before this instance started. Errors are logged
    // and the next tick retries; the sweep's lease gate keeps sweeps on
    // several instances safe.
    const jobSweepTask = createRecurringTask({
      intervalMs: options.jobSweepIntervalMs ?? 60_000,
      logger,
      name: "job_sweep",
      onError(error) {
        logger.error(
          { err: error, event: "job_sweep.failed", trigger: "interval" },
          "recurring job sweep failed",
        );
      },
      run: () => runSweepWithLogs("interval"),
    });

    const metricFoldTimer =
      config.mode === "all" || config.mode === "api"
        ? createMetricFoldTimer({
            intervalMs: options.metricFoldIntervalMs ?? 86_400_000,
            logger,
            pool,
          })
        : null;
    const metricProvisionalTimer =
      config.mode === "all" || config.mode === "api"
        ? createMetricProvisionalTimer({
            intervalMs: options.metricProvisionalIntervalMs ?? 300_000,
            logger,
            pool,
          })
        : null;

    const auditEventWriteHandler = createAuditEventWriteHandler(auditRepository);

    const releaseHealthTimer =
      config.mode === "all" || config.mode === "api"
        ? createReleaseHealthTimer({
            actions: {
              async advanceRelease({ candidate }, percentage) {
                const patch = await releaseRepository.patchRelease({
                  createdAt: new Date(),
                  createdBy: null,
                  jobId: createReleaseJobId() as ReleaseJobId,
                  releaseId: candidate.releaseId,
                  precondition: requireStep(percentage),
                  rolloutPercentage: percentage,
                });
                if (patch.outcome !== "updated") return false;
                await queue?.enqueue(patch.job.id);
                await auditEventWriteHandler({
                  action: "release.phased_rollout_advanced",
                  actorId: null,
                  actorType: "system",
                  afterState: { rollout_percentage: percentage },
                  beforeState: { rollout_percentage: candidate.release.rolloutPercentage },
                  ip: null,
                  requestId: null,
                  resourceId: patch.release.id,
                  resourceType: "release",
                  result: "success",
                  teamId: patch.release.teamId,
                  userAgent: null,
                });
                return true;
              },
              async disableRelease({ candidate, decision }) {
                if (!decision.disable) {
                  return false;
                }
                const now = new Date();
                const patch = await releaseRepository.patchRelease({
                  autoDisabled: {
                    at: now,
                    reports: decision.reports,
                    rate: decision.rate,
                  },
                  createdAt: now,
                  createdBy: null,
                  jobId: createReleaseJobId() as ReleaseJobId,
                  releaseId: candidate.releaseId,
                  precondition: requireDisable,
                  status: "disabled",
                });
                if (patch.outcome !== "updated") {
                  return false;
                }
                await queue?.enqueue(patch.job.id);
                await auditEventWriteHandler({
                  action: "release.auto_disabled",
                  actorId: null,
                  actorType: "system",
                  afterState: patch.release as unknown as Record<string, unknown>,
                  beforeState: null,
                  ip: null,
                  requestId: null,
                  resourceId: patch.release.id,
                  resourceType: "release",
                  result: "success",
                  teamId: patch.release.teamId,
                  userAgent: null,
                });
                return true;
              },
              async emitHealthAlert(evaluation) {
                const { inserted } = await recordAutoDisableHealthAlert({
                  createDeliveryId: () => createRandomPrefixedId("whd"),
                  createEventId: () => createRandomPrefixedId("whe"),
                  evaluation,
                  pool,
                });
                if (inserted) {
                  webhookDeliveryTimer?.poke();
                }
                return inserted;
              },
            },
            intervalMs: options.releaseHealthIntervalMs ?? RELEASE_HEALTH_INTERVAL_MS,
            logger,
            readPool: metricReadPool,
          })
        : null;

    const metricIngestStatsTimer =
      config.mode === "all" || config.mode === "api"
        ? createMetricIngestStatsTimer({
            intervalMs: 60_000,
            logger,
            takeStats: () => metricsRepository.takeMetricEventWriteStats(),
          })
        : null;

    if (config.mode === "all" && executor) {
      queue = new InProcessJobQueue({
        async execute(jobId) {
          await runReconcile(jobId);
        },
        onExecutionError(error, jobId) {
          logger.error(
            { err: error, event: "release_job.execution_error", jobId },
            "in-process queue execution failed",
          );
        },
        runStartupSweep: runStartupSweepWithLogs,
      });
    }

    // Concurrent probes share one in-flight check so a slow/hung database
    // holds at most one pool connection regardless of probe frequency.
    let inflightReadinessCheck: Promise<ReadinessCheckResult> | null = null;
    const runReadinessCheck = async (): Promise<ReadinessCheckResult> => {
      const db = (await checkDatabaseReady(pool, logger)) ? "ok" : "error";
      return {
        checks: { db },
        ok: db === "ok",
      } as const;
    };
    const readinessCheckHandler = (): Promise<ReadinessCheckResult> => {
      inflightReadinessCheck ??= runReadinessCheck().finally(() => {
        inflightReadinessCheck = null;
      });
      return inflightReadinessCheck;
    };

    let inflightServerStatus: ReturnType<typeof collectServerStatus> | null =
      null;
    const statusTopology = resolveServerStatusTopology({
      databaseUrl: config.databaseUrl,
      hosting: options.hosting ?? "self-hosted",
      s3Endpoint: config.s3?.endpoint,
      storageAdapter: config.storageAdapter,
    });
    // Read once at runtime init so the control-plane onSend hook never does
    // synchronous disk I/O or throws after a route handler completes.
    const runningServerVersion = readServerVersion();
    const updateCheckAbortController = new AbortController();
    const latestServerRelease =
      config.updateCheck && statusTopology.hosting === "self-hosted"
        ? createLatestServerReleaseLookup({
            apiBaseUrl: config.updateCheck.githubApiBaseUrl,
            signal: updateCheckAbortController.signal,
          })
        : null;
    // The report describes the database and storage the way the Status page
    // does, so the same topology feeds both.
    const telemetryReportTimer =
      options.telemetry && (config.mode === "all" || config.mode === "api")
        ? createTelemetryReportTimer({
            initialDelayMs: options.telemetry.initialDelayMs,
            logger,
            reporter: createTelemetryReporter({
              endpoint: options.telemetry.endpoint,
              fetchImpl: options.telemetry.fetchImpl,
              hosting: statusTopology.hosting,
              instance: {
                database: statusTopology.database,
                delivery_adapter: config.deliveryAdapter,
                mode: config.mode,
                storage: statusTopology.storage,
                storage_adapter: config.storageAdapter,
              },
              logger,
              pool,
              serverVersion: getServerVersion(),
              token: options.telemetry.token,
            }),
            tickMs: options.telemetry.tickMs,
          })
        : null;

    return {
      ...userAuthHandlers,
      ...oauthSessionHandlers,
      ...managementHandlers,
      ...iamHandlers,
      ...iamUserProvisionHandlers,
      ...iamInvitationHandlers,
      binaryVersionHandlers:
        config.mode === "all" || config.mode === "api"
          ? createBinaryVersionHandlers(binaryVersionRepository, queue)
          : undefined,
      slackConnectionHandlers,
      webhookHandlers,
      auditEventWriteHandler,
      authorizationService,
      controlPlaneAuthHandler,
      deploymentFailureCodesHandler:
        config.mode === "all" || config.mode === "api"
          ? createDeploymentFailureCodesHandler(
              releaseRepository,
              metricsRepository,
            )
          : undefined,
      deploymentFailureDistributionHandler:
        config.mode === "all" || config.mode === "api"
          ? createFailureDistributionHandler(
              resolveDeploymentFailureScope(releaseRepository),
              metricsRepository,
            )
          : undefined,
      deploymentFailureEventsHandler:
        config.mode === "all" || config.mode === "api"
          ? createFailureEventsHandler(
              resolveDeploymentFailureScope(releaseRepository),
              metricsRepository,
            )
          : undefined,
      deploymentMetricsHandler:
        config.mode === "all" || config.mode === "api"
          ? createDeploymentMetricsHandler(releaseRepository, metricsRepository)
          : undefined,
      deploymentTimeseriesHandler:
        config.mode === "all" || config.mode === "api"
          ? createDeploymentTimeseriesHandler(
              releaseRepository,
              metricsRepository,
            )
          : undefined,
      idempotencyHandler: createIdempotencyHandler(idempotencyRepository),
      oauthWebConfig,
      releaseCreationHandler:
        config.mode === "all"
          ? createReleaseCreationHandler(releaseRepository, queue)
          : undefined,
      releaseCreationPreflightHandler:
        config.mode === "all"
          ? createReleaseCreationPreflightHandler(releaseRepository)
          : undefined,
      releaseListHandler:
        config.mode === "all" || config.mode === "api"
          ? createReleaseListHandler(releaseRepository, metricsRepository)
          : undefined,
      metricEventIngestHandler:
        config.mode === "all" || config.mode === "api"
          ? createMetricEventIngestHandler(metricsRepository)
          : undefined,
      releaseFailureCodesHandler:
        config.mode === "all" || config.mode === "api"
          ? createReleaseFailureCodesHandler(
              releaseRepository,
              metricsRepository,
            )
          : undefined,
      releaseFailureDistributionHandler:
        config.mode === "all" || config.mode === "api"
          ? createFailureDistributionHandler(
              resolveReleaseFailureScope(releaseRepository),
              metricsRepository,
            )
          : undefined,
      releaseFailureEventsHandler:
        config.mode === "all" || config.mode === "api"
          ? createFailureEventsHandler(
              resolveReleaseFailureScope(releaseRepository),
              metricsRepository,
            )
          : undefined,
      releaseMetricsReadHandler:
        config.mode === "all" || config.mode === "api"
          ? createReleaseMetricsReadHandler(releaseRepository, metricsRepository)
          : undefined,
      rolloutPauseHandler: config.mode === "all"
        ? (id, paused) => releaseRepository.setRolloutPaused(id as ReleaseId, paused)
        : undefined,
      releasePatchHandler:
        config.mode === "all"
          ? createReleasePatchHandler(releaseRepository, queue)
          : undefined,
      releasePreviewHandler:
        config.mode === "all" || config.mode === "api"
          ? (input) =>
              releaseRepository.previewCreateRelease({
                ...input,
                deploymentId: input.deploymentId as DeploymentId,
              })
          : undefined,
      releaseGateCheckHandler:
        managementRepository && authRepository
          ? createReleaseGateCheckHandler(managementRepository, authRepository)
          : undefined,
      releasePromoteHandler:
        config.mode === "all"
          ? createReleasePromoteHandler(releaseRepository, queue)
          : undefined,
      rollbackPreviewHandler: config.mode === "all"
        ? (id, label, page) => releaseRepository.previewRollback({ deploymentId: id as DeploymentId, targetReleaseLabel: label }, page)
        : undefined,
      deploymentRollbackHandler:
        config.mode === "all"
          ? createDeploymentRollbackHandler(releaseRepository, queue)
          : undefined,
      releaseReadHandler:
        config.mode === "all" || config.mode === "api"
          ? createReleaseReadHandler(releaseRepository)
          : undefined,
      releaseUploadStorage:
        config.mode === "all" && storage ? storage : undefined,

      async close() {
        updateCheckAbortController.abort();
        // First: a sweep in flight may enqueue recovered jobs, which the
        // queue and executor below then finish before they stop.
        await jobSweepTask.stop();
        // Before the pool ends: a report in flight is reading from it.
        await telemetryReportTimer?.stop();
        await metricFoldTimer?.stop();
        await metricProvisionalTimer?.stop();
        await releaseHealthTimer?.stop();
        await webhookDeliveryTimer?.stop();
        await queue?.stop();
        await executor?.waitForIdle();
        await metricsRepository.drainMetricEvents();
        metricIngestStatsTimer?.stop();
        if (storage instanceof S3StorageAdapter) {
          storage.dispose();
        }
        await metricReadPool.end();
        await pool.end();
      },

      async start() {
        // The first fold runs in the background: on a large backlog it can
        // take a while, and serving traffic does not depend on it.
        metricFoldTimer?.start();
        metricProvisionalTimer?.start();
        releaseHealthTimer?.start();
        metricIngestStatsTimer?.start();
        telemetryReportTimer?.start();
        webhookDeliveryTimer?.start();

        if (queue) {
          await queue.start();
          jobSweepTask.start();
          return;
        }

        if (executor) {
          await runStartupSweepWithLogs();
          jobSweepTask.start();
        }
      },

      readinessCheckHandler,

      serverStatusHandler() {
        // Same single-flight rule as readiness: concurrent dashboard loads
        // share one round of probes instead of each hitting the DB, the
        // bucket and the disk.
        inflightServerStatus ??= collectServerStatus({
          probes: {
            database: readinessProbe(readinessCheckHandler),
            disk: () => readProcessDisk("/"),
            download_url: downloadUrlProbe({ url: config.publicBaseUrl }),
            latest_release: async () =>
              latestServerRelease === null
                ? skipProbe(
                    statusTopology.hosting === "managed"
                      ? "managed hosting upgrades itself"
                      : "update check disabled",
                  )
                : ((await latestServerRelease()) ??
                  skipProbe("no published server release found")),
            storage: async () => {
              if (storage === null) {
                return skipProbe("no bucket attached to this process");
              }
              await storage.list("", { maxKeys: 1 });
              return {};
            },
          },
          readRunningVersion: () => runningServerVersion,
          topology: statusTopology,
        }).finally(() => {
          inflightServerStatus = null;
        });
        return inflightServerStatus;
      },

      serverUpdateProvider:
        latestServerRelease === null || runningServerVersion === null
          ? undefined
          : () => {
              const latest = latestServerRelease.peek();
              if (latest === null) {
                return null;
              }
              if (
                compareRunningToLatest(runningServerVersion, latest.version) !==
                true
              ) {
                return null;
              }
              return {
                latestVersion: latest.version,
                runningVersion: runningServerVersion,
              };
            },

      async workerReconcileHandler(jobId) {
        return runReconcile(jobId as ReleaseJobId);
      },
    };
  } catch (error) {
    await metricReadPool.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    throw error;
  }
}

function createControlPlaneAuthHandler(
  authRepository: ReturnType<typeof createPostgresAuthRepository> | null,
): ControlPlaneAuthHandler {
  if (!authRepository) {
    throw new Error("auth repository is required for DB-backed auth modes");
  }

  return createDbApiTokenControlPlaneAuth(authRepository);
}

function createUserAuthHandlers(
  repository: ReturnType<typeof createPostgresAuthRepository>,
): Pick<
  ServerRuntime,
  | "apiTokenCreateHandler"
  | "apiTokenDeleteHandler"
  | "apiTokenListHandler"
  | "credentialsRevokeAllHandler"
  | "userProfileHandler"
> {
  return {
    async apiTokenCreateHandler(input) {
      const createdAt = new Date();
      const generated = generateApiToken();
      const expiresAt =
        input.expiresInDays === undefined
          ? null
          : new Date(
              createdAt.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000,
            );
      const apiToken = await repository.createApiToken({
        createdAt,
        displayName: input.displayName,
        expiresAt,
        id: createRandomPrefixedId("tok") as ApiTokenId,
        issuingSession: {
          id: input.issuingSessionId as OAuthSessionId,
          userId: input.userId as UserId,
        },
        maskedPrefix: generated.maskedPrefix,
        tokenHash: generated.tokenHash,
      });
      if (!apiToken) {
        return {
          outcome: "session_revoked",
        };
      }

      return {
        apiToken,
        outcome: "created",
        plaintextToken: generated.token,
      };
    },

    async apiTokenDeleteHandler(userId, tokenId) {
      const deleted = await repository.deleteApiTokenForUser(
        userId as UserId,
        tokenId as ApiTokenId,
      );

      return deleted
        ? {
            outcome: "deleted",
          }
        : {
            outcome: "not_found",
          };
    },

    async apiTokenListHandler(userId) {
      return {
        apiTokens: await repository.listApiTokensForUser(userId as UserId),
      };
    },

    async credentialsRevokeAllHandler(input) {
      const result = await repository.revokeAllCredentials({
        callingSession: {
          id: input.sessionId as OAuthSessionId,
          userId: input.userId as UserId,
        },
        revokedAt: new Date(),
      });

      return result.outcome === "revoked"
        ? {
            outcome: "revoked",
            revokedApiTokenCount: result.apiTokenCount,
            revokedSessionCount: result.sessionCount,
          }
        : result;
    },

    async userProfileHandler(userId) {
      const user = await repository.getUserById(userId as UserId);

      return user
        ? {
            outcome: "found",
            user,
          }
        : {
            outcome: "not_found",
            reason: "user_not_found",
          };
    },
  };
}

function requireDatabaseUrl(config: RuntimeConfig): string {
  if (!config.databaseUrl) {
    throw new Error(`DATABASE_URL is required when MODE=${config.mode}`);
  }

  return config.databaseUrl;
}

function createRequiredPool(
  config: RuntimeConfig,
  logger: RuntimeLogger,
): DatabasePool {
  return createDatabasePool({
    connectionString: requireDatabaseUrl(config),
    logger,
    max: config.databaseMaxConnections,
    queryTimeoutMs: QUERY_TIMEOUT_MS.interactive,
    searchPath: config.databaseSearchPath,
  });
}

function createBootMigrationPool(
  config: RuntimeConfig,
  logger: RuntimeLogger,
): DatabasePool {
  return createDatabasePool({
    connectionString: requireDatabaseUrl(config),
    logger,
    max: 1,
    searchPath: config.databaseSearchPath,
  });
}

const METRIC_READ_POOL_SIZE = 2;
const METRIC_READ_STATEMENT_TIMEOUT_MS = 30_000;
const METRIC_READ_WAIT_TIMEOUT_MS = 30_000;
const METRIC_READ_QUERY_TIMEOUT_MARGIN_MS = 10_000;

function metricReadStatementTimeoutMs(options: ServerRuntimeOptions): number {
  return options.metricReadStatementTimeoutMs ?? METRIC_READ_STATEMENT_TIMEOUT_MS;
}

/**
 * Metric reads get their own small pool, so a slow one cannot take
 * connections from ingest or the rest of the API.
 */
function createMetricReadPool(
  config: RuntimeConfig,
  options: ServerRuntimeOptions,
  logger: RuntimeLogger,
): DatabasePool {
  const statementTimeoutMs = metricReadStatementTimeoutMs(options);
  return createDatabasePool({
    connectionString: requireDatabaseUrl(config),
    connectionTimeoutMillis:
      options.metricReadWaitTimeoutMs ?? METRIC_READ_WAIT_TIMEOUT_MS,
    logger,
    max: METRIC_READ_POOL_SIZE,
    // Margin over statement_timeout so Postgres cancels slow reads cleanly
    // while a silent TCP socket still fails instead of hanging indefinitely.
    queryTimeoutMs: statementTimeoutMs + METRIC_READ_QUERY_TIMEOUT_MARGIN_MS,
    searchPath: config.databaseSearchPath,
    statementTimeoutMs,
  });
}

function createStorageAdapter(config: RuntimeConfig): StorageAdapter {
  if (config.storageAdapter === "memory") {
    return new InMemoryStorageAdapter();
  }

  if (config.storageAdapter === "s3") {
    if (!config.s3) {
      throw new Error(
        "S3 storage adapter selected but S3 configuration is missing",
      );
    }

    const credentials =
      config.s3.accessKeyId && config.s3.secretAccessKey
        ? {
            accessKeyId: config.s3.accessKeyId,
            secretAccessKey: config.s3.secretAccessKey,
          }
        : undefined;

    const client = new S3Client({
      credentials,
      endpoint: config.s3.endpoint,
      forcePathStyle: config.s3.forcePathStyle,
      region: config.s3.region,
    });

    return new S3StorageAdapter({
      bucket: config.s3.bucket,
      internalBucket: config.s3.internalBucket,
      client,
    });
  }

  if (config.storageAdapter === "gcs") {
    if (!config.gcs) {
      throw new Error(
        "GCS storage adapter selected but GCS configuration is missing",
      );
    }

    return new GcsStorageAdapter({
      internalBucket: config.gcs.internalBucket,
      publicBucket: config.gcs.publicBucket,
      storage: createNativeGcsStorageClient(new Storage()),
    });
  }

  throw new Error(
    `Unsupported storage adapter: ${config.storageAdapter satisfies never}`,
  );
}

function createDeliveryAdapter(config: RuntimeConfig): DeliveryAdapter {
  if (config.deliveryAdapter === "base-url") {
    return new BaseUrlDeliveryAdapter({
      baseUrl: config.publicBaseUrl,
    });
  }

  if (config.deliveryAdapter === "cloudflare") {
    if (!config.cloudflare) {
      throw new Error(
        "Cloudflare delivery configuration is missing; CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID are required when DELIVERY_ADAPTER=cloudflare",
      );
    }
    return new CloudflareDeliveryAdapter({
      apiBaseUrl: config.cloudflare.apiBaseUrl,
      apiToken: config.cloudflare.apiToken,
      baseUrl: config.publicBaseUrl,
      zoneId: config.cloudflare.zoneId,
    });
  }

  if (config.deliveryAdapter === "cloudfront") {
    if (!config.cloudfront) {
      throw new Error(
        "CloudFront delivery configuration is missing; CLOUDFRONT_DISTRIBUTION_ID is required when DELIVERY_ADAPTER=cloudfront",
      );
    }
    return new CloudFrontDeliveryAdapter({
      accessKeyId: config.cloudfront.accessKeyId,
      baseUrl: config.publicBaseUrl,
      distributionId: config.cloudfront.distributionId,
      secretAccessKey: config.cloudfront.secretAccessKey,
    });
  }

  throw new Error(
    `Unsupported delivery adapter: ${config.deliveryAdapter satisfies never}`,
  );
}

function createDeploymentStaticStateClearer(options: {
  delivery: DeliveryAdapter;
  logger: RuntimeLogger;
  manifestCacheControl: string;
  storage: StorageAdapter;
}): (state: DeploymentClearStaticState) => Promise<void> {
  return async (state) => {
    const manifestKeys = buildDeploymentClearManifestKeys(state);
    const metaKey = makeDeploymentMetaPublicKey(state.deploymentKey);
    const clearManifest = manifestSerializer.serialize({
      isMandatory: false,
      releaseNotes: null,
      rolloutPercentage: 100,
      targetPackageHash: null,
    });

    await Promise.all([
      ...manifestKeys.map((key) =>
        options.storage.put(key, Buffer.from(clearManifest.json, "utf8"), {
          cacheControl: options.manifestCacheControl,
          contentType: "application/json",
          metadata: {
            content_hash: clearManifest.contentHash,
          },
        }),
      ),
      options.storage.delete(metaKey),
    ]);

    await options.delivery
      .purge([metaKey, ...manifestKeys], { scope: "manifest" })
      .then((result) => {
        if (result.failures.length > 0) {
          options.logger.warn(
            {
              deploymentKey: state.deploymentKey,
              failures: result.failures,
            },
            "deployment clear delivery cache purge completed with failures",
          );
        }
      })
      .catch((error) => {
        options.logger.warn(
          {
            deploymentKey: state.deploymentKey,
            error: error instanceof Error ? error.message : String(error),
          },
          "deployment clear delivery cache purge failed",
        );
      });
  };
}

function createDeploymentDeleteStaticStateCleaner(options: {
  clearDeploymentStaticState: (
    state: DeploymentClearStaticState,
  ) => Promise<void>;
  delivery: DeliveryAdapter;
  logger: RuntimeLogger;
  storage: StorageAdapter;
}): (state: DeploymentDeleteStaticState) => Promise<void> {
  return async (state) => {
    await options.clearDeploymentStaticState(state);

    const keys = new Set(state.artifactStorageKeys);
    for (const releaseId of state.releaseIds) {
      await collectStorageKeys(options.storage, `_internal/releases/${releaseId}/`)
        .then((internalKeys) => {
          for (const key of internalKeys) {
            keys.add(key);
          }
        })
        .catch((error) => {
          options.logger.warn(
            {
              error: error instanceof Error ? error.message : String(error),
              releaseId,
            },
            "deployment delete artifact listing failed",
          );
        });
    }

    const artifactKeys = [...keys].sort();
    const deleteFailures: Array<{ key: string; message: string }> = [];

    await Promise.all(
      artifactKeys.map((key) =>
        options.storage.delete(key).catch((error) => {
          deleteFailures.push({
            key,
            message: error instanceof Error ? error.message : String(error),
          });
        }),
      ),
    );

    if (deleteFailures.length > 0) {
      options.logger.warn(
        {
          deploymentKey: state.deploymentKey,
          failures: deleteFailures,
        },
        "deployment delete artifact cleanup completed with failures",
      );
    }

    const publicArtifactKeys = artifactKeys.filter(
      (key) => !key.startsWith("_internal/"),
    );
    if (publicArtifactKeys.length > 0) {
      await options.delivery
        .purge(publicArtifactKeys, { scope: "artifact-delete" })
        .then((result) => {
          if (result.failures.length > 0) {
            options.logger.warn(
              {
                deploymentKey: state.deploymentKey,
                failures: result.failures,
              },
              "deployment delete artifact delivery cache purge completed with failures",
            );
          }
        })
        .catch((error) => {
          options.logger.warn(
            {
              deploymentKey: state.deploymentKey,
              error: error instanceof Error ? error.message : String(error),
            },
            "deployment delete artifact delivery cache purge failed",
          );
        });
    }
  };
}

// Runs after the clear or delete commits: a rollback must not leave registry
// rows whose bundles are gone.
function createEmbeddedBundleDeleter(options: {
  logger: RuntimeLogger;
  storage: StorageAdapter;
}): (keys: string[]) => Promise<void> {
  return async (keys) => {
    const failures: Array<{ key: string; message: string }> = [];
    await Promise.all(
      keys.map((key) =>
        options.storage.delete(key).catch((error) => {
          failures.push({
            key,
            message: error instanceof Error ? error.message : String(error),
          });
        }),
      ),
    );
    if (failures.length > 0) {
      options.logger.warn(
        { failures },
        "embedded bundle cleanup completed with failures",
      );
    }
  };
}

function createAppDeleteStaticStateCleaner(options: {
  deleteDeploymentStaticState: (
    state: DeploymentDeleteStaticState,
  ) => Promise<void>;
}): (state: AppDeleteStaticState) => Promise<void> {
  return async (state) => {
    for (const deployment of state.deployments) {
      await options.deleteDeploymentStaticState(deployment);
    }
  };
}

async function collectStorageKeys(
  storage: StorageAdapter,
  prefix: string,
): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;

  do {
    const page = await storage.list(prefix, cursor ? { cursor } : undefined);
    keys.push(...page.keys);
    cursor = page.cursor;

    if (!page.isTruncated) {
      break;
    }
  } while (cursor);

  return keys;
}

function buildDeploymentClearManifestKeys(
  state: DeploymentClearStaticState,
): string[] {
  const keys = new Set<string>();

  for (const binaryVersion of state.binaryVersions) {
    keys.add(makeFallbackManifestPublicKey(state.deploymentKey, binaryVersion));

    for (const packageHash of state.packageHashes) {
      keys.add(
        makeManifestPublicKey(
          state.deploymentKey,
          binaryVersion,
          packageHash,
        ),
      );
    }
  }

  // Only recorded embedded hashes have a manifest; one written for any other
  // would turn its 404 into a "no update" that nothing rewrites.
  for (const { binaryVersion, packageHash } of state.embeddedPackageHashes) {
    keys.add(makeManifestPublicKey(state.deploymentKey, binaryVersion, packageHash));
  }

  return [...keys].sort();
}

function createManagementHandlers(
  repository: ReturnType<typeof createPostgresManagementRepository>,
  idGenerator: ManagementIdGenerator,
  retryLimit: number,
  authRepository: ReturnType<typeof createPostgresAuthRepository> | null,
  ownerInvitations: {
    githubUserLookupService: GitHubUserLookupService | undefined;
    invitationTtlDays: number;
    repository: ReturnType<typeof createPostgresTeamOwnerInvitationRepository>;
  },
  options: {
    clearDeploymentStaticState?: (
      state: DeploymentClearStaticState,
    ) => Promise<void>;
    deleteAppStaticState?: (state: AppDeleteStaticState) => Promise<void>;
    deleteDeploymentStaticState?: (
      state: DeploymentDeleteStaticState,
    ) => Promise<void>;
    deleteEmbeddedBundles?: (keys: string[]) => Promise<void>;
  } = {},
): Pick<
  ServerRuntime,
  | "appCreateHandler"
  | "appDeleteHandler"
  | "appDeploymentsListHandler"
  | "appReadHandler"
  | "appTransferHandler"
  | "appUpdateHandler"
  | "deploymentClearHandler"
  | "deploymentCreateHandler"
  | "deploymentDeleteHandler"
  | "deploymentReadHandler"
  | "deploymentUpdateHandler"
  | "teamAppsListHandler"
  | "teamCreateHandler"
  | "teamListHandler"
  | "teamReadHandler"
> {
  const boundedRetryLimit = Math.max(1, retryLimit);

  return {
    async appCreateHandler(input) {
      const createdAt = new Date();

      for (let attempt = 1; attempt <= boundedRetryLimit; attempt += 1) {
        const stagingDeploymentId = idGenerator.createDeploymentId();
        const productionDeploymentId = idGenerator.createDeploymentId();
        const stagingDeploymentKey = idGenerator.createDeploymentKey();
        const productionDeploymentKey = idGenerator.createDeploymentKey();

        const result = await repository.createAppWithDefaultDeployments({
          appId: idGenerator.createAppId() as AppId,
          createdAt,
          deploymentIds: {
            production: productionDeploymentId as DeploymentId,
            staging: stagingDeploymentId as DeploymentId,
          },
          deploymentKeys: {
            production: productionDeploymentKey,
            staging: stagingDeploymentKey,
          },
          framework: input.framework,
          name: input.name,
          platform: input.platform,
          requireCodeSigning: input.requireCodeSigning,
          teamId: input.teamId as TeamId,
        });

        if (
          result.outcome === "conflict" &&
          result.reason === "app_name_exists"
        ) {
          return {
            outcome: "conflict",
            reason: result.reason,
          };
        }

        if (result.outcome === "conflict") {
          if (attempt < boundedRetryLimit) {
            continue;
          }

          return {
            outcome: "failed",
            reason: "deployment_key_generation_exhausted",
          };
        }

        return result;
      }

      return {
        outcome: "failed",
        reason: "deployment_key_generation_exhausted",
      };
    },

    async appDeploymentsListHandler(appId) {
      return repository.listDeploymentsForApp(appId as AppId);
    },

    async deploymentReadHandler(deploymentId) {
      return repository.getDeploymentById(deploymentId as DeploymentId);
    },

    async deploymentCreateHandler(input) {
      const createdAt = new Date();

      for (let attempt = 1; attempt <= boundedRetryLimit; attempt += 1) {
        const result = await repository.createDeployment({
          appId: input.appId as AppId,
          createdAt,
          deploymentId: idGenerator.createDeploymentId() as DeploymentId,
          deploymentKey: idGenerator.createDeploymentKey(),
          name: input.name,
          ...(input.protected === undefined
            ? {}
            : { protected: input.protected }),
          ...(input.requirePromotion === undefined
            ? {}
            : { requirePromotion: input.requirePromotion }),
          ...(input.requireServiceAccount === undefined
            ? {}
            : { requireServiceAccount: input.requireServiceAccount }),
        });

        if (
          result.outcome === "conflict" &&
          result.reason === "deployment_name_exists"
        ) {
          return {
            outcome: "conflict",
            reason: result.reason,
          };
        }

        if (result.outcome === "conflict") {
          if (attempt < boundedRetryLimit) {
            continue;
          }

          return {
            outcome: "failed",
            reason: "deployment_key_generation_exhausted",
          };
        }

        return result;
      }

      return {
        outcome: "failed",
        reason: "deployment_key_generation_exhausted",
      };
    },

    async appUpdateHandler(input) {
      return repository.updateApp(input.appId as AppId, {
        ...(input.framework === undefined ? {} : { framework: input.framework }),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.platform === undefined ? {} : { platform: input.platform }),
        ...(input.requireCodeSigning === undefined
          ? {}
          : { requireCodeSigning: input.requireCodeSigning }),
        updatedAt: new Date(),
      });
    },

    async appTransferHandler(input) {
      return repository.transferApp(input.appId as AppId, {
        destinationTeamId: input.destinationTeamId as TeamId,
        updatedAt: new Date(),
      });
    },

    async deploymentUpdateHandler(input) {
      return repository.updateDeployment(input.deploymentId as DeploymentId, {
        allowProtected: input.allowProtected,
        phasedRollout: input.phasedRollout,
        ...(input.autoDisable === undefined
          ? {}
          : { autoDisable: input.autoDisable }),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.protected === undefined
          ? {}
          : { protected: input.protected }),
        ...(input.requirePromotion === undefined
          ? {}
          : { requirePromotion: input.requirePromotion }),
        ...(input.requireServiceAccount === undefined
          ? {}
          : { requireServiceAccount: input.requireServiceAccount }),
        updatedAt: new Date(),
      });
    },

    ...(options.clearDeploymentStaticState
      ? {
          async deploymentClearHandler(deploymentId) {
            const result = await repository.clearDeployment(deploymentId as DeploymentId, {
              beforeDeleteStaticState: options.clearDeploymentStaticState,
            });
            if (result.outcome === "cleared") {
              await options.deleteEmbeddedBundles?.(
                result.staticState.embeddedBundleStorageKeys,
              );
            }
            return result;
          },
        }
      : {}),

    ...(options.deleteDeploymentStaticState
      ? {
          async deploymentDeleteHandler(deploymentId, { allowProtected }) {
            const result = await repository.deleteDeployment(deploymentId as DeploymentId, {
              allowProtected,
              beforeDeleteStaticState: options.deleteDeploymentStaticState,
            });
            if (result.outcome === "deleted") {
              await options.deleteEmbeddedBundles?.(
                result.staticState.embeddedBundleStorageKeys,
              );
            }
            return result;
          },
        }
      : {}),

    ...(options.deleteAppStaticState
      ? {
          async appDeleteHandler(appId) {
            const result = await repository.deleteApp(appId as AppId, {
              beforeDeleteStaticState: options.deleteAppStaticState,
            });
            if (result.outcome === "deleted") {
              await options.deleteEmbeddedBundles?.(
                result.staticState.deployments.flatMap(
                  (deployment) => deployment.embeddedBundleStorageKeys,
                ),
              );
            }
            return result;
          },
        }
      : {}),

    async appReadHandler(appId) {
      return repository.getAppById(appId as AppId);
    },

    async teamAppsListHandler(teamId, filter) {
      return repository.listAppsForTeam(teamId as TeamId, filter);
    },

    async teamCreateHandler(input) {
      if (input.owner) {
        const target = await resolveInvitationTarget(
          ownerInvitations.githubUserLookupService,
          input.owner.target,
        );
        if (target.outcome !== "resolved") {
          return { outcome: "owner_invitation_refused", ownerInvitation: target };
        }

        const createdAt = new Date();
        const teamId = idGenerator.createTeamId() as TeamId;
        const result =
          await ownerInvitations.repository.createTeamWithOwnerInvitation({
            invitation: {
              // An owner invitation is for the whole team.
              appId: null,
              createdAt,
              createdBy: input.owner.createdBy as UserId | null,
              expiresAt: addDays(createdAt, ownerInvitations.invitationTtlDays),
              id: createRandomPrefixedId("inv") as TeamInvitationId,
              membershipId: createRandomPrefixedId("mem") as MembershipId,
              roleBindingId: createRandomPrefixedId("rb") as RoleBindingId,
              target: target.target,
            },
            team: input.userId
              ? {
                  createdAt,
                  membershipId: createRandomPrefixedId("mem") as MembershipId,
                  name: input.name,
                  roleBindingId: createRandomPrefixedId("rb") as RoleBindingId,
                  teamId,
                  userId: input.userId as UserId,
                }
              : { createdAt, id: teamId, name: input.name },
          });

        switch (result.outcome) {
          case "created":
            return {
              outcome: "created",
              ownerInvitation: toIamInvitationCreateHandlerResult(
                result.invitation,
              ),
              team: result.team,
            };
          case "invitation_refused":
            return {
              outcome: "owner_invitation_refused",
              ownerInvitation: toIamInvitationCreateHandlerResult(
                result.invitation,
              ),
            };
          default:
            return result;
        }
      }

      if (input.userId && authRepository) {
        return authRepository.createTeamForUser({
          createdAt: new Date(),
          membershipId: createRandomPrefixedId("mem") as MembershipId,
          name: input.name,
          roleBindingId: createRandomPrefixedId("rb") as RoleBindingId,
          teamId: idGenerator.createTeamId() as TeamId,
          userId: input.userId as UserId,
        });
      }

      return repository.createTeam({
        createdAt: new Date(),
        id: idGenerator.createTeamId() as TeamId,
        name: input.name,
      });
    },

    async teamListHandler() {
      return {
        teams: await repository.listTeams(),
      };
    },

    async teamReadHandler(teamId) {
      return repository.getTeamById(teamId as TeamId);
    },
  };
}

function createIamHandlers(
  repository: ReturnType<typeof createPostgresIamRepository>,
): Pick<
  ServerRuntime,
  | "iamRoleBindingCreateHandler"
  | "iamRoleBindingDeleteHandler"
  | "iamRoleBindingListHandler"
  | "iamRoleBindingReadHandler"
  | "iamRoleBindingUpdateHandler"
  | "iamRoleListHandler"
> {
  return {
    async iamRoleBindingCreateHandler(input) {
      return repository.grantTeamRoleBinding({
        appId: input.appId as AppId | null,
        bindingId: createRandomPrefixedId("rb") as RoleBindingId,
        createdAt: new Date(),
        createdBy: input.createdBy as UserId,
        membershipId: createRandomPrefixedId("mem") as MembershipId,
        roleId: input.roleId as RoleDefinitionId,
        teamId: input.teamId as TeamId,
        userSelector:
          input.userSelector.type === "email"
            ? {
                email: input.userSelector.email,
                type: "email",
              }
            : {
                type: "userId",
                userId: input.userSelector.userId as UserId,
              },
      });
    },

    async iamRoleBindingDeleteHandler(bindingId) {
      return repository.deleteTeamRoleBinding(bindingId as RoleBindingId);
    },

    async iamRoleBindingListHandler(teamId) {
      return repository.listTeamRoleBindings(teamId as TeamId);
    },

    async iamRoleBindingReadHandler(bindingId) {
      return repository.getTeamRoleBinding(bindingId as RoleBindingId);
    },

    async iamRoleBindingUpdateHandler(input) {
      return repository.updateTeamRoleBinding({
        bindingId: input.bindingId as RoleBindingId,
        roleId: input.roleId as RoleDefinitionId,
      });
    },

    async iamRoleListHandler() {
      const roles = await repository.listSystemRoles();

      return {
        roles: roles.map(({ permissions, role }) => ({
          displayName: role.displayName,
          id: role.id,
          isSystem: role.isSystem,
          key: role.key,
          permissions,
        })),
      };
    },
  };
}

function createIamUserProvisionHandler(
  iamRepository: ReturnType<typeof createPostgresIamRepository>,
): Pick<
  ServerRuntime,
  "iamUserProvisionHandler" | "iamUserTokenRotateHandler"
> {
  return {
    async iamUserTokenRotateHandler(input) {
      const now = new Date();
      const generated = generateApiToken();
      const result = await iamRepository.rotateServiceAccountToken({
        createdAt: now,
        issuedBy: input.issuedBy as UserId,
        issuingSessionId: input.issuingSessionId as OAuthSessionId,
        teamId: input.teamId as TeamId,
        token: {
          displayName: input.tokenDisplayName,
          expiresAt:
            input.expiresInDays === undefined
              ? null
              : new Date(
                  now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000,
                ),
          id: createRandomPrefixedId("tok") as ApiTokenId,
          maskedPrefix: createApiTokenMaskedPrefix(generated.token),
          tokenHash: generated.tokenHash,
        },
        userId: input.userId as UserId,
      });
      if (result.outcome !== "rotated") {
        return result;
      }

      return {
        apiToken: result.apiToken,
        outcome: "rotated",
        plaintextToken: generated.token,
        revokedApiTokenCount: result.revokedApiTokenCount,
        user: {
          email: result.user.email,
          id: result.user.id,
          ownerTeamId: result.user.ownerTeamId,
        },
      };
    },


    async iamUserProvisionHandler(input) {
      const now = new Date();
      const generated = generateApiToken();
      const result = await iamRepository.provisionUser({
        appId: input.appId as AppId | null,
        bindingId: createRandomPrefixedId("rb") as RoleBindingId,
        createdAt: now,
        createdBy: input.createdBy as UserId,
        displayName: input.displayName,
        email: input.email,
        issuingSessionId: input.issuingSessionId as OAuthSessionId,
        membershipId: createRandomPrefixedId("mem") as MembershipId,
        roleId: input.roleId as RoleDefinitionId,
        teamId: input.teamId as TeamId,
        token: {
          displayName: input.tokenDisplayName,
          expiresAt:
            input.expiresInDays === undefined
              ? null
              : new Date(
                  now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000,
                ),
          id: createRandomPrefixedId("tok") as ApiTokenId,
          maskedPrefix: createApiTokenMaskedPrefix(generated.token),
          tokenHash: generated.tokenHash,
        },
        userId: createRandomPrefixedId("usr") as UserId,
      });
      if (result.outcome !== "provisioned") {
        return result;
      }

      return {
        apiToken: result.apiToken,
        membershipCreated: result.membershipCreated,
        outcome: "provisioned",
        plaintextToken: generated.token,
        roleBinding: result.roleBinding,
        roleBindingCreated: true,
        user: {
          created: true,
          email: result.user.email,
          id: result.user.id,
        },
      };
    },
  };
}

function createIamInvitationHandlers(
  repository: ReturnType<typeof createPostgresIamInvitationRepository>,
  invitationTtlDays: number,
  githubUserLookupService: GitHubUserLookupService | undefined,
): Pick<
  ServerRuntime,
  | "iamInvitationCreateHandler"
  | "iamInvitationListHandler"
  | "iamInvitationReadHandler"
  | "iamInvitationRevokeHandler"
> {
  return {
    async iamInvitationCreateHandler(input) {
      const target = await resolveInvitationTarget(
        githubUserLookupService,
        input.target,
      );
      if (target.outcome !== "resolved") {
        return target;
      }

      const createdAt = new Date();
      const expiresInDays = input.expiresInDays ?? invitationTtlDays;
      const expiresAt = addDays(createdAt, expiresInDays);
      const result = await repository.createTeamInvitation({
        appId: input.appId as AppId | null,
        createdAt,
        createdBy: input.createdBy as UserId,
        expiresAt,
        id: createRandomPrefixedId("inv") as TeamInvitationId,
        membershipId: createRandomPrefixedId("mem") as MembershipId,
        roleBindingId: createRandomPrefixedId("rb") as RoleBindingId,
        roleId: input.roleId as RoleDefinitionId,
        target: target.target,
        teamId: input.teamId as TeamId,
      });

      return toIamInvitationCreateHandlerResult(result);
    },

    async iamInvitationListHandler(teamId, status) {
      const result = await repository.listTeamInvitations({
        now: new Date(),
        status,
        teamId: teamId as TeamId,
      });

      if (result.outcome === "found") {
        return {
          invitations: result.invitations.map(toIamInvitationRouteModel),
          outcome: "found",
        };
      }

      return result;
    },

    async iamInvitationReadHandler(invitationId) {
      const result = await repository.resolveTeamInvitation({
        invitationId: invitationId as TeamInvitationId,
        now: new Date(),
      });

      if (result.outcome === "found") {
        return {
          invitation: toIamInvitationRouteModel(result.invitation),
          outcome: "found",
        };
      }

      return result;
    },

    async iamInvitationRevokeHandler(invitationId, revokedBy) {
      const result = await repository.revokeTeamInvitation({
        invitationId: invitationId as TeamInvitationId,
        revokedAt: new Date(),
        revokedBy: revokedBy as UserId,
      });

      if (result.outcome === "revoked") {
        return {
          invitation: toIamInvitationRouteModel(result.invitation),
          outcome: result.outcome,
        };
      }

      if (result.outcome === "conflict") {
        return {
          invitation: toIamInvitationRouteModel(result.invitation),
          outcome: result.outcome,
          reason: result.reason,
        };
      }

      return result;
    },
  };
}

function createIamInvitationFulfillmentService(
  repository: ReturnType<typeof createPostgresIamInvitationRepository>,
  auditRepository: AuditRepository,
): OAuthInvitationFulfillmentService {
  return {
    async acceptPendingTeamInvitationsForUser(input) {
      const result = await repository.acceptPendingTeamInvitationsForUser({
        acceptedAt: input.acceptedAt,
        membershipId: () => createRandomPrefixedId("mem") as MembershipId,
        oauthProvider: input.oauthProvider,
        oauthSubject: input.oauthSubject,
        roleBindingId: () => createRandomPrefixedId("rb") as RoleBindingId,
        userEmail: input.userEmail,
        userId: input.userId,
        verifiedEmails: input.verifiedEmails,
      });

      for (const accepted of result.accepted) {
        const invitation = accepted.invitation.invitation;
        await auditRepository.persistAuditEvent({
          action: "iam.invitation.accepted",
          actorId: input.userId,
          actorType: "user",
          afterState: {
            invitation: toIamInvitationRouteModel(accepted.invitation),
            membershipCreated: accepted.membershipCreated,
            roleBindingCreated: accepted.roleBindingCreated,
          },
          beforeState: null,
          id: createRandomPrefixedId("ae"),
          ip: input.auditContext?.ip ?? null,
          requestId: input.auditContext?.requestId ?? null,
          resourceId: invitation.id,
          resourceType: "team_invitation",
          result: "success",
          teamId: invitation.teamId,
          timestamp: input.acceptedAt,
          userAgent: input.auditContext?.userAgent ?? null,
        });

        if (accepted.roleBindingCreated) {
          await auditRepository.persistAuditEvent({
            action: "iam.role_binding.created",
            actorId: input.userId,
            actorType: "user",
            afterState: {
              ...accepted.roleBinding,
              membershipCreated: accepted.membershipCreated,
            } as unknown as Record<string, unknown>,
            beforeState: null,
            id: createRandomPrefixedId("ae"),
            ip: input.auditContext?.ip ?? null,
            requestId: input.auditContext?.requestId ?? null,
            resourceId: accepted.roleBinding.id,
            resourceType: "role_binding",
            result: "success",
            teamId: invitation.teamId,
            timestamp: input.acceptedAt,
            userAgent: input.auditContext?.userAgent ?? null,
          });
        }
      }
    },
  };
}

// Handle invites hit the GitHub directory BEFORE the repository transaction
// opens: never hold a DB transaction across a network call.
async function resolveInvitationTarget(
  githubUserLookupService: GitHubUserLookupService | undefined,
  target: IamInvitationCreateHandlerInput["target"],
): Promise<
  | { outcome: "handle_lookup_failed" | "handle_not_found" }
  | { outcome: "resolved"; target: TeamInvitationTarget }
> {
  if (target.type === "email") {
    return {
      outcome: "resolved",
      target: { email: target.email, type: "email" },
    };
  }

  if (!githubUserLookupService) {
    return { outcome: "handle_lookup_failed" };
  }
  const resolved = await githubUserLookupService.resolveHandle(
    target.githubHandle,
  );
  if (resolved.outcome === "not_found") {
    return { outcome: "handle_not_found" };
  }
  if (resolved.outcome !== "success") {
    return { outcome: "handle_lookup_failed" };
  }

  return {
    outcome: "resolved",
    target: {
      handle: target.githubHandle,
      provider: resolved.provider,
      subject: resolved.subject,
      type: "oauth",
    },
  };
}

function toIamInvitationCreateHandlerResult(
  result: CreateTeamInvitationResult,
): IamInvitationCreateHandlerResult {
  switch (result.outcome) {
    case "created":
      return {
        created: true,
        invitation: toIamInvitationRouteModel(result.invitation),
        outcome: "pending",
      };
    case "already_exists":
      return {
        created: false,
        invitation: toIamInvitationRouteModel(result.invitation),
        outcome: "pending",
      };
    case "accepted_existing_user":
      return {
        invitation: toIamInvitationRouteModel(result.invitation),
        membershipCreated: result.membershipCreated,
        outcome: result.outcome,
        roleBinding: result.roleBinding,
        roleBindingCreated: result.roleBindingCreated,
      };
    case "conflict":
      return {
        invitation: toIamInvitationRouteModel(result.invitation),
        outcome: result.outcome,
        reason: result.reason,
      };
    case "already_granted":
    case "account_disabled":
    case "not_found":
    case "role_not_supported":
    case "app_scope_role_not_supported":
    case "service_account_other_team":
      return result;
  }
}

function toIamInvitationRouteModel(input: {
  app: { id: string; name: string } | null;
  invitation: {
    acceptedAt: Date | null;
    acceptedBy: UserId | null;
    createdAt: Date;
    createdBy: UserId | null;
    email: string | null;
    expiresAt: Date;
    githubHandle: string | null;
    id: TeamInvitationId;
    revokedAt: Date | null;
    revokedBy: UserId | null;
    roleBindingId: RoleBindingId | null;
    status: IamInvitationRouteModel["status"];
    teamId: TeamId;
  };
  role: {
    displayName: string;
    id: RoleDefinitionId;
    key: string;
  };
}): IamInvitationRouteModel {
  return {
    acceptedAt: input.invitation.acceptedAt,
    app: input.app,
    acceptedBy: input.invitation.acceptedBy,
    createdAt: input.invitation.createdAt,
    createdBy: input.invitation.createdBy,
    email: input.invitation.email,
    expiresAt: input.invitation.expiresAt,
    githubHandle: input.invitation.githubHandle,
    id: input.invitation.id,
    revokedAt: input.invitation.revokedAt,
    revokedBy: input.invitation.revokedBy,
    role: {
      displayName: input.role.displayName,
      id: input.role.id,
      key: input.role.key,
    },
    roleBindingId: input.invitation.roleBindingId,
    status: input.invitation.status,
    teamId: input.invitation.teamId,
  };
}

/**
 * Idempotently ensure the self-host bootstrap team exists and return its id.
 * A team whose name already matches is reused (no-op); a unique-name conflict
 * from a concurrent boot is resolved by re-reading the team list.
 */
/**
 * Refuse single-team bootstrap on a managed database to prevent silently bypassing its
 * access controls.
 */
async function assertSingleTeamScopeModel(pool: DatabasePool): Promise<void> {
  let rows: Array<{ scope_type: string }>;
  try {
    const result = await pool.query<{ scope_type: string }>(
      "SELECT scope_type FROM role_binding WHERE scope_type NOT IN ('team', 'app') LIMIT 1",
    );
    rows = result.rows;
  } catch (error) {
    // Before the auth migrations there is no role_binding table and nothing
    // to conflict with (undefined_table).
    if ((error as { code?: string }).code === "42P01") {
      return;
    }
    throw error;
  }

  if (rows.length > 0) {
    throw new Error(
      `database contains role bindings outside the single-team scope model (scope_type "${rows[0].scope_type}") — it belongs to a multi-tenant server assembly. Refusing to auto-create the bootstrap team: check that the deployment runs its intended entrypoint (e.g. the compose override that sets the server command), or pass bootstrapTeam: "none" when embedding.`,
    );
  }
}

async function ensureBootstrapTeam(
  repository: ReturnType<typeof createPostgresManagementRepository>,
  name: string,
  logger: RuntimeLogger,
): Promise<TeamId> {
  const existing = (await repository.listTeams()).find(
    (team) => team.name === name,
  );
  if (existing) {
    logger.info(
      { event: "bootstrap_team.exists", teamId: existing.id, teamName: name },
      "bootstrap team already present",
    );
    return existing.id as TeamId;
  }

  // Generate the id here (not via the injected ManagementIdGenerator) so the
  // boot-time team never consumes id sequences that tests inject for explicit
  // team/app/deployment creation through the handlers.
  const result = await repository.createTeam({
    createdAt: new Date(),
    id: createRandomPrefixedId("team") as TeamId,
    name,
  });
  if (result.outcome === "created") {
    logger.info(
      { event: "bootstrap_team.created", teamId: result.team.id, teamName: name },
      "bootstrap team created",
    );
    return result.team.id as TeamId;
  }

  // Lost a creation race with a concurrent boot — the team now exists by name.
  const raced = (await repository.listTeams()).find(
    (team) => team.name === name,
  );
  if (raced) {
    return raced.id as TeamId;
  }

  throw new Error(`failed to ensure bootstrap team "${name}"`);
}

/**
 * Grants the configured initial admin(s) ownership of the bootstrap team on
 * sign-in. Idempotent (grantTeamOwnerByEmail upserts membership + owner role);
 * a no-op for non-admin emails or before the bootstrap team id resolves.
 */
function createInitialAdminTeamMembershipService(
  repository: ReturnType<typeof createPostgresAuthRepository>,
  adminEmails: Set<string>,
  getBootstrapTeamId: () => TeamId | null,
): OAuthInitialAdminTeamMembershipService {
  return {
    async ensureOwnershipForUser(input) {
      const teamId = getBootstrapTeamId();
      if (
        teamId === null ||
        !adminEmails.has(canonicalizeEmail(input.userEmail))
      ) {
        return;
      }

      await repository.grantTeamOwnerByEmail({
        createdAt: input.now,
        email: input.userEmail,
        membershipId: createRandomPrefixedId("mem") as MembershipId,
        roleBindingId: createRandomPrefixedId("rb") as RoleBindingId,
        teamId,
      });
    },
  };
}

function createDefaultManagementIdGenerator(): ManagementIdGenerator {
  return {
    createAppId() {
      return createRandomPrefixedId("app");
    },
    createDeploymentId() {
      return createRandomPrefixedId("dpl");
    },
    createDeploymentKey() {
      return createRandomPrefixedId("dep");
    },
    createTeamId() {
      return createRandomPrefixedId("team");
    },
  };
}

function createRandomPrefixedId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

function createReleaseCreationHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  queue: JobQueueAdapter | null,
): ReleaseCreationRouteHandler {
  return async (input) => {
    const result = await repository.createRelease({
      bundleStorageKey: input.bundleStorageKey,
      createdAt: new Date(),
      createdBy: input.createdBy as UserId | null,
      deploymentId: input.deploymentId as DeploymentId,
      fingerprint: input.fingerprint,
      fingerprintEngine: input.fingerprintEngine ?? null,
      isMandatory: input.isMandatory,
      jobId: input.jobId as ReleaseJobId,
      noDuplicateReleaseError: input.noDuplicateReleaseError,
      platform: input.platform ?? null,
      releaseId: input.releaseId as ReleaseId,
      releaseNotes: input.releaseNotes,
      rolloutPercentage: input.rolloutPercentage,
      safetyPolicy: input.safetyPolicy,
      signature: input.signature,
      signatureHashAlgorithm: input.signatureHashAlgorithm,
      sourceMapStorageKey: input.sourceMapStorageKey,
      status: input.disabled ? "disabled" : "uploaded",
      targetBinaryVersion: input.targetBinaryVersion,
      targetPackageHash: input.targetPackageHash,
    });

    if (result.outcome !== "created") {
      if (result.outcome === "not_created") {
        return {
          outcome: "not_found",
          reason: result.reason,
        };
      }

      return result;
    }

    await queue?.enqueue(result.job.id);
    return result;
  };
}

function createReleaseCreationPreflightHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
): ReleaseCreationPreflightRouteHandler {
  return async (input) => {
    const result = await repository.preflightCreateRelease({
      deploymentId: input.deploymentId as DeploymentId,
      fingerprint: input.fingerprint,
      fingerprintEngine: input.fingerprintEngine ?? null,
      platform: input.platform ?? null,
      safetyPolicy: input.safetyPolicy,
      signature: input.signature,
      targetBinaryVersion: input.targetBinaryVersion,
    });

    if (result.outcome === "not_created") {
      return {
        outcome: "not_found",
        reason: result.reason,
      };
    }

    return result;
  };
}

function createIdempotencyHandler(
  repository: ReturnType<typeof createPostgresIdempotencyRepository>,
): IdempotencyHandler {
  return {
    async complete(input) {
      await repository.completeRequest(input);
    },

    async start(input) {
      return repository.startRequest({
        bodyHash: input.bodyHash,
        key: input.key,
        method: input.method,
        path: input.path,
        startedAt: new Date(),
      });
    },
  };
}

function createAuditEventWriteHandler(
  repository: ReturnType<typeof createPostgresAuditRepository>,
): AuditEventWriteRouteHandler {
  return async (input) => {
    await repository.persistAuditEvent({
      action: input.action,
      actorId: input.actorId,
      actorType: input.actorType,
      afterState: input.afterState,
      beforeState: input.beforeState,
      id: createRandomPrefixedId("ae"),
      ip: input.ip,
      requestId: input.requestId,
      resourceId: input.resourceId,
      resourceType: input.resourceType,
      result: input.result,
      teamId: input.teamId as TeamId,
      timestamp: new Date(),
      userAgent: input.userAgent,
    });
  };
}

function createReleaseReadHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
): ReleaseReadRouteHandler {
  return async (releaseId) => {
    const result = await repository.getReleaseById(releaseId as ReleaseId);

    if (result.outcome === "not_found") {
      return result;
    }

    return result;
  };
}

function createReleaseListHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  metricsRepository: ReturnType<typeof createPostgresMetricsRepository>,
): ReleaseListRouteHandler {
  return async (input) => {
    const result = await repository.listReleasesForDeployment({
      binaryVersion: input.binaryVersion,
      deploymentId: input.deploymentId as DeploymentId,
      limit: input.limit,
      offset: input.offset,
    });

    if (result.outcome === "found" && input.includeMetrics) {
      const metricsByHash =
        await metricsRepository.listReleaseMetricsForDeployment(
          input.deploymentId as DeploymentId,
          result.releases.map((entry) => entry.release.targetPackageHash),
        );

      return {
        ...result,
        releases: result.releases.map((entry) => ({
          ...entry,
          metrics: entry.release.targetPackageHash
            ? (metricsByHash.get(entry.release.targetPackageHash) ??
              ZERO_RELEASE_METRICS)
            : ZERO_RELEASE_METRICS,
        })),
      };
    }

    return result;
  };
}

function createDeploymentMetricsHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  metricsRepository: ReturnType<typeof createPostgresMetricsRepository>,
): DeploymentMetricsRouteHandler {
  return async (input) => {
    const result = await repository.listReleasesForDeployment({
      deploymentId: input.deploymentId as DeploymentId,
      limit: input.limit,
      offset: input.offset,
    });

    if (result.outcome !== "found") {
      return {
        outcome: "not_found",
        reason: "deployment_not_found",
      };
    }

    const metricsByHash =
      await metricsRepository.listReleaseMetricsForDeployment(
        input.deploymentId as DeploymentId,
        result.releases.map((entry) => entry.release.targetPackageHash),
      );

    return {
      outcome: "found",
      pagination: result.pagination,
      releases: result.releases.map((entry) => ({
        releaseId: entry.release.id,
        releaseLabel: entry.release.releaseLabel,
        targetBinaryVersion: entry.release.targetBinaryVersion,
        targetPackageHash: entry.release.targetPackageHash,
        metrics: entry.release.targetPackageHash
          ? (metricsByHash.get(entry.release.targetPackageHash) ??
            ZERO_RELEASE_METRICS)
          : ZERO_RELEASE_METRICS,
      })),
    };
  };
}

function createDeploymentTimeseriesHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  metricsRepository: ReturnType<typeof createPostgresMetricsRepository>,
): DeploymentTimeseriesRouteHandler {
  return async (input) => {
    const identities = await repository.listReleaseIdentitiesForDeployment(
      input.deploymentId as DeploymentId,
    );

    if (identities.outcome !== "found") {
      return {
        outcome: "not_found",
        reason: "deployment_not_found",
      };
    }

    const buckets = await metricsRepository.listDeploymentTimeseries(
      input.deploymentId as DeploymentId,
      {
        binaryVersion: input.binaryVersion,
        from: input.from,
        seriesLimit: input.seriesLimit,
        to: input.to,
      },
    );

    return {
      binaryVersions: sortBinaryVersionsDescending(buckets.binaryVersions),
      outcome: "found",
      refreshedAt: buckets.refreshedAt,
      ...assembleDeploymentTimeseries({
        releases: identities.releases,
        series: buckets.series,
        seriesTruncated: buckets.seriesTruncated,
        totals: buckets.totals,
      }),
    };
  };
}

/** Position in newest-first order; rows without a binary version sort last. */
function binaryVersionRank(order: string[], binaryVersion: string | null): number {
  return binaryVersion === null ? order.length : order.indexOf(binaryVersion);
}

function createReleaseMetricsReadHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  metricsRepository: ReturnType<typeof createPostgresMetricsRepository>,
): ReleaseMetricsReadRouteHandler {
  return async (releaseId) => {
    const release = await repository.findReleaseById(releaseId as ReleaseId);

    if (!release) {
      return {
        outcome: "not_found",
        reason: "release_not_found",
      };
    }

    const [metricsByHash, byBinaryVersion, delivery] = await Promise.all([
      metricsRepository.listReleaseMetricsForDeployment(release.deploymentId, [
        release.targetPackageHash,
      ]),
      release.targetPackageHash
        ? metricsRepository.listReleaseMetricsByBinaryVersion(
            release.deploymentId,
            release.targetPackageHash,
          )
        : Promise.resolve([]),
      metricsRepository.getReleaseDeliveryBreakdown({
        createdAt: release.createdAt,
        deploymentId: release.deploymentId,
        releaseId: release.id,
        targetBinaryVersion: release.targetBinaryVersion,
        targetPackageHash: release.targetPackageHash,
      }),
    ]);
    const versionOrder = sortBinaryVersionsDescending(
      byBinaryVersion.flatMap((row) =>
        row.binaryVersion === null ? [] : [row.binaryVersion],
      ),
    );

    return {
      binaryVersions: [...byBinaryVersion].sort(
        (left, right) =>
          binaryVersionRank(versionOrder, left.binaryVersion) -
          binaryVersionRank(versionOrder, right.binaryVersion),
      ),
      outcome: "found",
      release: {
        delivery,
        releaseId: release.id,
        releaseLabel: release.releaseLabel,
        targetBinaryVersion: release.targetBinaryVersion,
        targetPackageHash: release.targetPackageHash,
        metrics: release.targetPackageHash
          ? (metricsByHash.get(release.targetPackageHash) ??
            ZERO_RELEASE_METRICS)
          : ZERO_RELEASE_METRICS,
      },
    };
  };
}

/**
 * An unfinished release without a hash has no attributable events. Never expand it to
 * deployment scope.
 */
type FailureScopeResolution =
  | {
      outcome: "found";
      deploymentId: DeploymentId;
      targetPackageHash: string | null;
      targetPackageHashes: string[] | null;
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found" | "release_not_found";
    };

function createReleaseGateCheckHandler(
  managementRepository: ManagementRepository,
  authRepository: AuthRepository,
): ReleaseGateCheckRouteHandler {
  return async (input) => {
    const deploymentResult = await managementRepository.getDeploymentById(
      input.deploymentId as DeploymentId,
    );
    if (deploymentResult.outcome === "not_found") {
      return {
        outcome: "not_found",
        reason: "deployment_not_found",
      };
    }

    const user = await authRepository.getUserById(input.userId as UserId);
    if (!user) {
      return {
        outcome: "not_found",
        reason: "user_not_found",
      };
    }

    const problem = evaluateDeploymentReleaseGates({
      actor: user,
      deployment: deploymentResult.deployment,
      mutation: input.mutation,
    });
    if (problem) {
      return { outcome: "denied", problem };
    }

    return { outcome: "allowed" };
  };
}

function resolveDeploymentFailureScope(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
) {
  return async (deploymentId: string): Promise<FailureScopeResolution> => {
    const identities = await repository.listReleaseIdentitiesForDeployment(
      deploymentId as DeploymentId,
    );

    return identities.outcome === "found"
      ? {
          outcome: "found",
          deploymentId: deploymentId as DeploymentId,
          targetPackageHash: null,
          targetPackageHashes: null,
        }
      : { outcome: "not_found", reason: "deployment_not_found" };
  };
}

function resolveReleaseFailureScope(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
) {
  return async (releaseId: string): Promise<FailureScopeResolution> => {
    const release = await repository.findReleaseById(releaseId as ReleaseId);

    if (!release) {
      return { outcome: "not_found", reason: "release_not_found" };
    }

    return {
      outcome: "found",
      deploymentId: release.deploymentId,
      targetPackageHash: release.targetPackageHash,
      targetPackageHashes:
        release.targetPackageHash === null ? [] : [release.targetPackageHash],
    };
  };
}

function createDeploymentFailureCodesHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  metricsRepository: ReturnType<typeof createPostgresMetricsRepository>,
): DeploymentFailureCodesRouteHandler {
  const resolveScope = resolveDeploymentFailureScope(repository);

  return async (deploymentId, input) => {
    const scope = await resolveScope(deploymentId);
    if (scope.outcome === "not_found") {
      return { outcome: "not_found", reason: "deployment_not_found" };
    }

    const list = await metricsRepository.listFailureCodes(scope.deploymentId, {
      reason: input.reason,
      targetPackageHashes: scope.targetPackageHashes,
    });

    return { outcome: "found", codes: list.codes };
  };
}

function createReleaseFailureCodesHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  metricsRepository: ReturnType<typeof createPostgresMetricsRepository>,
): ReleaseFailureCodesRouteHandler {
  const resolveScope = resolveReleaseFailureScope(repository);

  return async (releaseId, input) => {
    const scope = await resolveScope(releaseId);
    if (scope.outcome === "not_found") {
      return { outcome: "not_found", reason: "release_not_found" };
    }

    if (scope.targetPackageHash === null) {
      return { outcome: "found", codes: [], targetPackageHash: null };
    }

    const list = await metricsRepository.listFailureCodes(scope.deploymentId, {
      reason: input.reason,
      targetPackageHashes: scope.targetPackageHashes,
    });

    return {
      outcome: "found",
      codes: list.codes,
      targetPackageHash: scope.targetPackageHash,
    };
  };
}

function createFailureDistributionHandler(
  resolveScope: (resourceId: string) => Promise<FailureScopeResolution>,
  metricsRepository: ReturnType<typeof createPostgresMetricsRepository>,
): FailureDistributionRouteHandler {
  return async (resourceId, input) => {
    const scope = await resolveScope(resourceId);
    if (scope.outcome === "not_found") {
      return { outcome: "not_found", reason: scope.reason };
    }

    const distribution = await metricsRepository.listFailureDistribution(
      scope.deploymentId,
      {
        code: input.code,
        limit: METRICS_FAILURE_DISTRIBUTION_LIMIT,
        reason: input.reason,
        targetPackageHashes: scope.targetPackageHashes,
      },
    );

    return { outcome: "found", ...distribution };
  };
}

function createFailureEventsHandler(
  resolveScope: (resourceId: string) => Promise<FailureScopeResolution>,
  metricsRepository: ReturnType<typeof createPostgresMetricsRepository>,
): FailureEventsRouteHandler {
  return async (resourceId, input) => {
    const scope = await resolveScope(resourceId);
    if (scope.outcome === "not_found") {
      return { outcome: "not_found", reason: scope.reason };
    }

    const page = await metricsRepository.listFailureEvents(scope.deploymentId, {
      code: input.code,
      cursor: input.cursor,
      limit: input.limit,
      reason: input.reason,
      targetPackageHashes: scope.targetPackageHashes,
    });

    return { outcome: "found", ...page };
  };
}

function createMetricEventIngestHandler(
  repository: ReturnType<typeof createPostgresMetricsRepository>,
): MetricEventIngestRouteHandler {
  return async (inputs) => {
    const receivedAt = new Date();
    return repository.persistMetricEvents(
      inputs.map((input) => ({ ...input, receivedAt })),
    );
  };
}

function createBinaryVersionHandlers(
  repository: ReturnType<typeof createPostgresBinaryVersionRepository>,
  queue: JobQueueAdapter | null,
): BinaryVersionRouteHandlers {
  return {
    async get(deploymentId, binaryVersion) {
      return repository.getBinaryVersion(deploymentId as DeploymentId, binaryVersion);
    },

    async list(deploymentId) {
      return repository.listBinaryVersions(deploymentId as DeploymentId);
    },

    async register(input) {
      const result = await repository.registerBinaryVersion({
        artifactSha256: input.artifactSha256,
        binaryVersion: input.binaryVersion,
        platform: input.platform,
        buildNumber: input.buildNumber,
        buildTime: input.buildTime,
        checkoutCommit: input.checkoutCommit,
        checkoutDirty: input.checkoutDirty,
        deploymentId: input.deploymentId as DeploymentId,
        dryRun: input.dryRun,
        embeddedBundle: input.embeddedBundle,
        engine: input.engine,
        fingerprint: input.fingerprint,
        fingerprintSource: input.fingerprintSource,
        force: input.force,
        jobId: input.jobId as ReleaseJobId,
        now: new Date(),
        ...(input.previewToken !== undefined
          ? { previewToken: input.previewToken }
          : {}),
        registeredBy: input.registeredBy as UserId | null,
        storedBundleCheck: input.storedBundleCheck,
        versionSource: input.versionSource,
      });

      if (
        (result.outcome === "created" ||
          result.outcome === "replaced" ||
          result.outcome === "unchanged") &&
        result.job
      ) {
        await queue?.enqueue(result.job.id);
      }

      return result;
    },

    async remove(input) {
      const result = await repository.removeBinaryVersion({
        binaryVersion: input.binaryVersion,
        deploymentId: input.deploymentId as DeploymentId,
        dryRun: input.dryRun,
        jobId: input.jobId as ReleaseJobId,
        now: new Date(),
        ...(input.previewToken !== undefined
          ? { previewToken: input.previewToken }
          : {}),
        requestedBy: input.requestedBy as UserId | null,
      });

      if (result.outcome === "removed" && result.job) {
        await queue?.enqueue(result.job.id);
      }

      return result;
    },
  };
}

function createReleasePatchHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  queue: JobQueueAdapter | null,
): ReleasePatchRouteHandler {
  return async (input) => {
    const result = await repository.patchRelease({
      createdAt: new Date(),
      createdBy: input.createdBy as UserId | null,
      isMandatory: input.isMandatory,
      jobId: input.jobId as ReleaseJobId,
      releaseId: input.releaseId as ReleaseId,
      releaseNotes: input.releaseNotes,
      rolloutPercentage: input.rolloutPercentage,
      status: input.status,
      targetBinaryVersion: input.targetBinaryVersion,
    });

    if (result.outcome === "updated") {
      await queue?.enqueue(result.job.id);
    }

    return result;
  };
}

function createReleasePromoteHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  queue: JobQueueAdapter | null,
): ReleasePromoteRouteHandler {
  return async (input) => {
    const result = await repository.promoteRelease({
      createdAt: new Date(),
      createdBy: input.createdBy as UserId | null,
      destinationDeploymentId: input.destinationDeploymentId as DeploymentId,
      disabled: input.disabled,
      isMandatory: input.isMandatory,
      jobId: input.jobId as ReleaseJobId,
      noDuplicateReleaseError: input.noDuplicateReleaseError,
      releaseId: input.releaseId as ReleaseId,
      releaseNotes: input.releaseNotes,
      rolloutPercentage: input.rolloutPercentage,
      sourceReleaseId: input.sourceReleaseId as ReleaseId,
      targetBinaryVersion: input.targetBinaryVersion,
    });

    if (result.outcome === "created") {
      await queue?.enqueue(result.job.id);
    }

    return result;
  };
}

function createDeploymentRollbackHandler(
  repository: ReturnType<typeof createPostgresReleaseRepository>,
  queue: JobQueueAdapter | null,
): DeploymentRollbackRouteHandler {
  return async (input) => {
    const result = await repository.rollbackDeployment({
      createdAt: new Date(),
      createdBy: input.createdBy as UserId | null,
      deploymentId: input.deploymentId as DeploymentId,
      jobId: input.jobId as ReleaseJobId,
      releaseId: input.releaseId as ReleaseId,
      expectedTargetReleaseId: input.expectedTargetReleaseId,
      targetReleaseLabel: input.targetReleaseLabel,
    });

    if (result.outcome === "created") {
      await queue?.enqueue(result.job.id);
    }

    return result;
  };
}

const RETRY_BACKOFF_BASE_MS = 1_000;
const RETRY_BACKOFF_MAX_MS = 60_000;
const RETRY_JITTER_RATIO = 0.2;

const READINESS_DB_CHECK_TIMEOUT_MS = 2_000;

async function checkDatabaseReady(
  pool: DatabasePool,
  logger: RuntimeLogger,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("readiness database check timed out")),
      READINESS_DB_CHECK_TIMEOUT_MS,
    );
  });

  try {
    const query = pool.query(queryWithTimeout("SELECT 1", READINESS_DB_CHECK_TIMEOUT_MS));
    // Keep a rejection handler on the query so a failure after the timeout
    // wins the race does not surface as an unhandled rejection.
    query.catch(() => undefined);
    await Promise.race([query, timeout]);
    return true;
  } catch (error) {
    logger.warn(
      { err: error, event: "readiness_check.failed" },
      "readiness database check failed",
    );
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function computeRetryDelay(attemptCount: number): number {
  const normalizedAttempt = Math.max(1, attemptCount);
  const baseDelay = Math.min(
    RETRY_BACKOFF_BASE_MS * 2 ** (normalizedAttempt - 1),
    RETRY_BACKOFF_MAX_MS,
  );
  const jitterWindow = Math.floor(baseDelay * RETRY_JITTER_RATIO);
  const jitter =
    jitterWindow > 0 ? Math.floor(Math.random() * (jitterWindow + 1)) : 0;

  return baseDelay + jitter;
}
