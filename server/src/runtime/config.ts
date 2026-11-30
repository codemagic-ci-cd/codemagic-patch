import path from "node:path";

import { DEFAULT_GITHUB_API_BASE_URL } from "../app/githubApi";
import { DEFAULT_TELEMETRY_ENDPOINT } from "../app/telemetryReport";
import type { ServerMode } from "../app/types";
import { DEFAULT_MAX_UPLOAD_SIZE_BYTES } from "../app/upload-size";
import {
  WEB_OAUTH_PROVIDERS,
  type WebOAuthProviderConfig,
  type WebOAuthProviderDescriptor,
} from "../app/webOAuthProviders";
import {
  CDN_MANIFEST_CACHE_CONTROL,
  DIRECT_MANIFEST_CACHE_CONTROL,
} from "../worker/cachePolicy";
import { resolveDatabaseSearchPath } from "./databaseSearchPath";

const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_PORT = 3000;
const DEFAULT_MODE: ServerMode = "all";
const DEFAULT_OAUTH_ACCESS_TOKEN_TTL_SECONDS = 900;
const DEFAULT_OAUTH_REFRESH_TOKEN_TTL_DAYS = 30;
const DEFAULT_OAUTH_SESSION_MAX_AGE_DAYS = 90;
const DEFAULT_IAM_INVITATION_TTL_DAYS = 14;
const MAX_OAUTH_ACCESS_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const MAX_OAUTH_REFRESH_TOKEN_TTL_DAYS = 365;
const MAX_IAM_INVITATION_TTL_DAYS = 90;
const MIN_OAUTH_DEVICE_POLL_TOKEN_SECRET_LENGTH = 32;
const MIN_OAUTH_CLI_AUTH_SECRET_LENGTH = 32;
const MIN_WORKER_SHARED_SECRET_LENGTH = 32;

type RuntimeEnvironment = Record<string, string | undefined>;

export type {
  WebOAuthProviderConfig,
  WebOAuthProviderId,
} from "../app/webOAuthProviders";

export interface S3StorageConfig {
  internalBucket?: string;
  accessKeyId?: string;
  bucket: string;
  endpoint?: string;
  forcePathStyle: boolean;
  region: string;
  secretAccessKey?: string;
}

export interface GcsStorageConfig {
  internalBucket: string;
  publicBucket: string;
}

export interface CloudflareDeliveryConfig {
  /** Cloudflare API base URL override; the adapter applies the default when unset. */
  apiBaseUrl?: string;
  /** API token scoped to Zone > Cache Purge. */
  apiToken: string;
  /** Zone id that contains the storage domain. */
  zoneId: string;
}

export interface CloudFrontDeliveryConfig {
  accessKeyId?: string;
  distributionId: string;
  secretAccessKey?: string;
}

export type StagedBundleRetention = "delete" | "keep";

export type RegistrationMode = "invite_only" | "open";

/**
 * Outbound "is a newer server release published?" lookup behind the
 * dashboard Status page. Absent when SERVER_UPDATE_CHECK=false — installs
 * without egress, and deployments where upgrades are not the operator's
 * concern, must never call out to GitHub.
 */
export interface UpdateCheckConfig {
  githubApiBaseUrl: string;
}

export interface RuntimeConfig {
  cloudfront?: CloudFrontDeliveryConfig;
  cloudflare?: CloudflareDeliveryConfig;
  /**
   * Absolute path of a built dashboard SPA to serve from the app: static
   * assets, `/` and unknown non-API paths fall back to `index.html`, and
   * dashboard security headers are added to responses. Unset serves no
   * dashboard (API-only, the historical behavior).
   */
  dashboardStaticDir?: string;
  databaseMaxConnections?: number;
  databaseSearchPath: string[];
  databaseUrl?: string;
  deliveryAdapter: "base-url" | "cloudflare" | "cloudfront";
  gcs?: GcsStorageConfig;
  host: string;
  /**
   * Serve HTTP/2 cleartext (h2c) instead of HTTP/1.1. An h2c server speaks
   * only HTTP/2, so this requires a fronting layer that converts client
   * traffic (e.g. Cloud Run with use-http2). Leave off for direct HTTP/1.1
   * clients: reverse proxies, browsers, curl without prior knowledge.
   */
  http2Cleartext: boolean;
  iamInvitationTtlDays: number;
  initialAdminEmails: string[];
  logger: boolean;
  manifestCacheControl: string;
  maxUploadSizeBytes: number;
  mode: ServerMode;
  oauthAccessTokenTtlSeconds: number;
  /**
   * Secret for signing CLI loopback authorization codes. Primary source is
   * OAUTH_CLI_AUTH_SECRET; when unset, OAUTH_DEVICE_POLL_TOKEN_SECRET is read
   * as a permanent fallback so existing installs (whose installer already
   * generates that secret) enable CLI browser login without a migration.
   */
  oauthCliAuthSecret?: string;
  /**
   * Legacy secret name kept as a PERMANENT fallback source for
   * `oauthCliAuthSecret`; it has no use of its own since the device flow was
   * removed. Embedders that assemble RuntimeConfig directly may still set only
   * this field.
   */
  oauthDevicePollTokenSecret?: string;
  oauthRefreshTokenTtlDays: number;
  /**
   * Absolute session lifetime in days from the provider sign-in; never below
   * `oauthRefreshTokenTtlDays`.
   */
  oauthSessionMaxAgeDays: number;
  patchWindow: number | null;
  port: number;
  /** `PUBLIC_API_URL`: where a CLI reaches this API, when that is not the dashboard's origin. */
  publicApiUrl: string | null;
  publicBaseUrl: string;
  registrationMode: RegistrationMode;
  runMigrations: boolean;
  s3?: S3StorageConfig;
  stagedBundleRetention: StagedBundleRetention;
  storageAdapter: "memory" | "s3" | "gcs";
  updateCheck?: UpdateCheckConfig;
  /**
   * Web (authorization-code) sign-in providers whose client id is set, in
   * WEB_OAUTH_PROVIDERS order (the dashboard login-button order). Empty when
   * none is configured.
   */
  webOAuthProviders: WebOAuthProviderConfig[];
  /**
   * `WEBHOOK_ALLOW_PRIVATE_TARGETS`: lets webhook endpoints target private,
   * loopback and link-local addresses and use http. For a self-host operator
   * whose receivers sit on a private network.
   */
  webhookAllowPrivateTargets: boolean;
  workerSharedSecret?: string;
}

export function resolveRuntimeConfig(
  env: RuntimeEnvironment = process.env,
): RuntimeConfig {
  const storageAdapter = resolveStorageAdapter(env.STORAGE_ADAPTER);
  const mode = resolveMode(env.MODE);
  const deliveryAdapter = resolveDeliveryAdapter(env.DELIVERY_ADAPTER);
  const webOAuthProviders = WEB_OAUTH_PROVIDERS.flatMap(
    (descriptor) => resolveWebOAuthProviderConfig(env, descriptor) ?? [],
  );
  const oauthDevicePollTokenSecret = resolveOAuthDevicePollTokenSecret(
    env.OAUTH_DEVICE_POLL_TOKEN_SECRET,
  );
  const oauthCliAuthSecret = resolveOAuthCliAuthSecret(
    env.OAUTH_CLI_AUTH_SECRET,
    env.OAUTH_DEVICE_POLL_TOKEN_SECRET,
  );
  const oauthRefreshTokenTtlDays = resolvePositiveIntegerWithDefaultAndMax(
    env.OAUTH_REFRESH_TOKEN_TTL_DAYS,
    "OAUTH_REFRESH_TOKEN_TTL_DAYS",
    DEFAULT_OAUTH_REFRESH_TOKEN_TTL_DAYS,
    MAX_OAUTH_REFRESH_TOKEN_TTL_DAYS,
  );

  if (webOAuthProviders.length > 0 && !oauthCliAuthSecret) {
    // Booting without it would serve a dashboard whose /cli/authorize approve
    // step answers 501 AFTER the user completed the browser sign-in, leaving
    // `cmpatch login` hanging until its timeout — fail fast instead.
    throw new Error(
      "OAUTH_CLI_AUTH_SECRET (or its fallback OAUTH_DEVICE_POLL_TOKEN_SECRET) is required when a web OAuth provider is configured — CLI browser login signs its authorization codes with it",
    );
  }

  return {
    cloudfront:
      deliveryAdapter === "cloudfront"
        ? resolveCloudFrontConfig(env)
        : undefined,
    cloudflare:
      deliveryAdapter === "cloudflare"
        ? resolveCloudflareConfig(env)
        : undefined,
    databaseMaxConnections: resolveOptionalPositiveInteger(
      env.DATABASE_MAX_CONNECTIONS,
      "DATABASE_MAX_CONNECTIONS",
    ),
    dashboardStaticDir: resolveDashboardStaticDir(env.DASHBOARD_STATIC_DIR),
    databaseSearchPath: resolveDatabaseSearchPath(env.DATABASE_SEARCH_PATH),
    databaseUrl: resolveDatabaseUrl(env.DATABASE_URL, mode),
    deliveryAdapter,
    host: resolveHost(env.HOST),
    http2Cleartext: resolveBoolean(env.HTTP2_CLEARTEXT, false),
    iamInvitationTtlDays: resolvePositiveIntegerWithDefaultAndMax(
      env.IAM_INVITATION_TTL_DAYS,
      "IAM_INVITATION_TTL_DAYS",
      DEFAULT_IAM_INVITATION_TTL_DAYS,
      MAX_IAM_INVITATION_TTL_DAYS,
    ),
    initialAdminEmails: resolveInitialAdminEmails(env.INITIAL_ADMIN_EMAILS),
    logger: resolveLogger(env.LOGGER),
    manifestCacheControl: resolveManifestCacheControl(
      env.MANIFEST_CACHE_CONTROL,
      deliveryAdapter,
    ),
    maxUploadSizeBytes: resolveMaxUploadSize(env.MAX_UPLOAD_SIZE),
    mode,
    oauthAccessTokenTtlSeconds: resolvePositiveIntegerWithDefaultAndMax(
      env.OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      "OAUTH_ACCESS_TOKEN_TTL_SECONDS",
      DEFAULT_OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      MAX_OAUTH_ACCESS_TOKEN_TTL_SECONDS,
    ),
    oauthCliAuthSecret,
    oauthDevicePollTokenSecret,
    oauthRefreshTokenTtlDays,
    oauthSessionMaxAgeDays: resolveOAuthSessionMaxAgeDays(
      env.OAUTH_SESSION_MAX_AGE_DAYS,
      oauthRefreshTokenTtlDays,
    ),
    patchWindow:
      resolveOptionalPositiveInteger(env.PATCH_WINDOW, "PATCH_WINDOW") ?? null,
    port: resolvePort(env.PORT),
    publicApiUrl: resolvePublicApiUrl(env.PUBLIC_API_URL),
    publicBaseUrl: resolvePublicBaseUrl(
      env.PUBLIC_BASE_URL,
      env.HOST,
      env.PORT,
      storageAdapter,
    ),
    registrationMode: resolveRegistrationMode(env.REGISTRATION_MODE),
    runMigrations: resolveRunMigrations(env.RUN_MIGRATIONS),
    gcs: storageAdapter === "gcs" ? resolveGcsConfig(env) : undefined,
    s3: storageAdapter === "s3" ? resolveS3Config(env) : undefined,
    stagedBundleRetention: resolveStagedBundleRetention(env.UPLOAD_RETENTION),
    storageAdapter,
    updateCheck: resolveUpdateCheckConfig(env),
    webOAuthProviders,
    webhookAllowPrivateTargets: resolveBoolean(env.WEBHOOK_ALLOW_PRIVATE_TARGETS, false),
    workerSharedSecret: resolveWorkerSharedSecret(env.WORKER_SHARED_SECRET, mode),
  };
}

function resolveDatabaseUrl(
  value: string | undefined,
  mode: ServerMode,
): string | undefined {
  const databaseUrl = resolveOptionalString(value);

  if ((mode === "all" || mode === "api") && !databaseUrl) {
    throw new Error(`DATABASE_URL is required when MODE=${mode}`);
  }

  return databaseUrl;
}

function resolveWorkerSharedSecret(
  workerSharedSecret: string | undefined,
  mode: ServerMode,
): string | undefined {
  const secret = resolveOptionalString(workerSharedSecret);

  if (mode === "api" || !secret) {
    return secret;
  }

  if (secret.length < MIN_WORKER_SHARED_SECRET_LENGTH) {
    throw new Error(
      `WORKER_SHARED_SECRET must be at least ${MIN_WORKER_SHARED_SECRET_LENGTH} characters when worker capabilities are enabled`,
    );
  }

  return secret;
}

function resolveHost(host: string | undefined): string {
  if (host === undefined) {
    return DEFAULT_HOST;
  }

  const trimmedHost = host.trim();

  if (trimmedHost.length === 0) {
    throw new Error("HOST must not be empty");
  }

  return trimmedHost;
}

function resolveLogger(logger: string | undefined): boolean {
  return logger !== "false";
}

function resolveMode(mode: string | undefined): ServerMode {
  if (mode === undefined) {
    return DEFAULT_MODE;
  }

  if (mode === "all" || mode === "api" || mode === "worker") {
    return mode;
  }

  throw new Error(
    `MODE must be one of: all, api, worker. Received: ${JSON.stringify(mode)}`,
  );
}

function resolvePort(port: string | undefined): number {
  if (port === undefined) {
    return DEFAULT_PORT;
  }

  if (!/^\d+$/.test(port)) {
    throw new Error(
      `PORT must be a decimal integer between 0 and 65535. Received: ${port}`,
    );
  }

  const parsedPort = Number.parseInt(port, 10);

  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    throw new Error(
      `PORT must be a decimal integer between 0 and 65535. Received: ${port}`,
    );
  }

  return parsedPort;
}

function resolveDashboardStaticDir(
  value: string | undefined,
): string | undefined {
  const dir = resolveOptionalString(value);

  if (dir === undefined) {
    return undefined;
  }

  // Resolve relative to the working directory so the value is stable no
  // matter where the serving code later joins paths from.
  return path.resolve(dir);
}

function resolveOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const trimmedValue = value.trim();

  return trimmedValue.length > 0 ? trimmedValue : undefined;
}

function resolveOptionalPositiveInteger(
  value: string | undefined,
  name: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!/^\d+$/.test(value)) {
    throw new Error(
      `${name} must be a positive decimal integer. Received: ${value}`,
    );
  }

  const parsed = Number.parseInt(value, 10);

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(
      `${name} must be a positive decimal integer. Received: ${value}`,
    );
  }

  return parsed;
}

function resolveWebOAuthProviderConfig(
  env: RuntimeEnvironment,
  descriptor: WebOAuthProviderDescriptor,
): WebOAuthProviderConfig | undefined {
  const { envPrefix } = descriptor;
  const clientId = resolveOptionalString(env[`${envPrefix}_OAUTH_CLIENT_ID`]);
  if (!clientId) {
    return undefined;
  }

  const clientSecret = resolveOptionalString(
    env[`${envPrefix}_OAUTH_CLIENT_SECRET`],
  );
  if (!clientSecret) {
    // Every provider is web-flow only: the dashboard's code exchange needs
    // the secret, so a secret-less config would silently serve a dashboard
    // whose sign-in answers 501. Failing fast beats a missing login button.
    throw new Error(
      `${envPrefix}_OAUTH_CLIENT_SECRET is required when ${envPrefix}_OAUTH_CLIENT_ID is set`,
    );
  }

  const oauthBaseUrl = trimTrailingSlash(
    resolveOptionalString(env[`${envPrefix}_OAUTH_BASE_URL`]) ??
      descriptor.defaultOAuthBaseUrl,
  );

  return {
    allowedRedirectUris: resolveAllowedRedirectUris(
      env[`${envPrefix}_OAUTH_ALLOWED_REDIRECT_URIS`],
    ),
    apiBaseUrl: trimTrailingSlash(
      resolveOptionalString(env[`${envPrefix}_API_BASE_URL`]) ??
        descriptor.defaultApiBaseUrl(oauthBaseUrl),
    ),
    clientId,
    clientSecret,
    oauthBaseUrl,
    provider: descriptor.provider,
    scopes:
      descriptor.defaultScopes === undefined
        ? ""
        : (resolveOptionalString(env[`${envPrefix}_OAUTH_SCOPES`]) ??
          descriptor.defaultScopes),
  };
}

/**
 * OAUTH_CLI_AUTH_SECRET with a PERMANENT fallback to
 * OAUTH_DEVICE_POLL_TOKEN_SECRET: existing installs already generate the old
 * secret, so CLI browser login works without any env migration. The fallback
 * value's length is validated by the device-secret resolver; only an explicitly
 * set new variable is length-checked here.
 */
function resolveOAuthCliAuthSecret(
  value: string | undefined,
  devicePollTokenSecret: string | undefined,
): string | undefined {
  const cliAuthSecret = resolveOptionalString(value);

  if (!cliAuthSecret) {
    return resolveOptionalString(devicePollTokenSecret);
  }

  if (cliAuthSecret.length < MIN_OAUTH_CLI_AUTH_SECRET_LENGTH) {
    throw new Error(
      `OAUTH_CLI_AUTH_SECRET must be at least ${MIN_OAUTH_CLI_AUTH_SECRET_LENGTH} characters`,
    );
  }

  return cliAuthSecret;
}

function resolveOAuthDevicePollTokenSecret(
  value: string | undefined,
): string | undefined {
  const pollTokenSecret = resolveOptionalString(value);

  if (!pollTokenSecret) {
    return undefined;
  }

  if (pollTokenSecret.length < MIN_OAUTH_DEVICE_POLL_TOKEN_SECRET_LENGTH) {
    throw new Error(
      `OAUTH_DEVICE_POLL_TOKEN_SECRET must be at least ${MIN_OAUTH_DEVICE_POLL_TOKEN_SECRET_LENGTH} characters`,
    );
  }

  return pollTokenSecret;
}

/**
 * Comma-separated allowlist of exact `redirectUri` values accepted by the web
 * OAuth callback. Unset (or blank) disables the allowlist check entirely, so
 * an empty parse result resolves to `undefined` rather than an empty list
 * that would reject every redirect.
 */
function resolveAllowedRedirectUris(
  value: string | undefined,
): string[] | undefined {
  const entries = parseCsvList(value);

  return entries.length > 0 ? entries : undefined;
}

function resolveOAuthSessionMaxAgeDays(
  value: string | undefined,
  refreshTokenTtlDays: number,
): number {
  // An empty value counts as unset: the self-host compose file hands the
  // variable through as "" when .env.selfhost does not set it, and the default
  // below depends on the refresh token TTL, so compose cannot carry it.
  const explicit = resolveOptionalPositiveInteger(
    resolveOptionalString(value),
    "OAUTH_SESSION_MAX_AGE_DAYS",
  );
  if (explicit === undefined) {
    return Math.max(DEFAULT_OAUTH_SESSION_MAX_AGE_DAYS, refreshTokenTtlDays);
  }

  if (explicit < refreshTokenTtlDays) {
    throw new Error(
      `OAUTH_SESSION_MAX_AGE_DAYS must be at least OAUTH_REFRESH_TOKEN_TTL_DAYS (${refreshTokenTtlDays}). Received: ${explicit}`,
    );
  }

  return explicit;
}

function resolvePositiveIntegerWithDefaultAndMax(
  value: string | undefined,
  name: string,
  defaultValue: number,
  max: number,
): number {
  const parsed = resolveOptionalPositiveInteger(value, name) ?? defaultValue;

  if (parsed > max) {
    throw new Error(
      `${name} must be less than or equal to ${max}. Received: ${parsed}`,
    );
  }

  return parsed;
}

function resolveMaxUploadSize(value: string | undefined): number {
  if (value === undefined) {
    return DEFAULT_MAX_UPLOAD_SIZE_BYTES;
  }

  const trimmedValue = value.trim().toLowerCase();
  const match = /^(\d+)(b|kb|mb|gb)?$/.exec(trimmedValue);

  if (!match) {
    throw new Error(
      `MAX_UPLOAD_SIZE must be a positive size like 209715200 or 200mb. Received: ${value}`,
    );
  }

  const amount = Number.parseInt(match[1], 10);
  const unit = match[2] ?? "b";
  const multiplier =
    unit === "gb"
      ? 1024 * 1024 * 1024
      : unit === "mb"
        ? 1024 * 1024
        : unit === "kb"
          ? 1024
          : 1;
  const resolved = amount * multiplier;

  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new Error(
      `MAX_UPLOAD_SIZE must be a positive size like 209715200 or 200mb. Received: ${value}`,
    );
  }

  return resolved;
}

function parseCsvList(value: string | undefined): string[] {
  if (value === undefined) {
    return [];
  }

  return value
    .split(",")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

/**
 * Comma-separated allowlist of emails permitted to create the first admin
 * account via GitHub OAuth even under invite-only registration. Email
 * canonicalization/matching happens later in `resolveOAuthIdentity`; here we
 * only split and trim the raw entries.
 */
function resolveInitialAdminEmails(value: string | undefined): string[] {
  return parseCsvList(value);
}

function resolveRunMigrations(runMigrations: string | undefined): boolean {
  return runMigrations !== "false";
}

// The default follows the delivery topology rather than being one global
// value: only a purging adapter can cut a shared-cache TTL short after a
// publish or rollback, so `base-url` keeps the revalidate-always policy.
function resolveManifestCacheControl(
  value: string | undefined,
  deliveryAdapter: RuntimeConfig["deliveryAdapter"],
): string {
  const configured = resolveOptionalString(value);
  if (configured !== undefined) {
    return configured;
  }

  return deliveryAdapter === "base-url"
    ? DIRECT_MANIFEST_CACHE_CONTROL
    : CDN_MANIFEST_CACHE_CONTROL;
}

function resolveRegistrationMode(value: string | undefined): RegistrationMode {
  const normalized = resolveOptionalString(value);

  if (normalized === undefined || normalized === "invite_only") {
    return "invite_only";
  }

  if (normalized === "open") {
    return "open";
  }

  throw new Error(
    `REGISTRATION_MODE must be one of: invite_only, open. Received: ${JSON.stringify(value)}`,
  );
}

function resolveStagedBundleRetention(
  value: string | undefined,
): StagedBundleRetention {
  if (value === undefined || value === "delete") {
    return "delete";
  }

  if (value === "keep") {
    return "keep";
  }

  throw new Error(
    `UPLOAD_RETENTION must be one of: delete, keep. Received: ${JSON.stringify(value)}`,
  );
}

function resolveStorageAdapter(
  storageAdapter: string | undefined,
): "memory" | "s3" | "gcs" {
  if (storageAdapter === undefined || storageAdapter === "memory") {
    return "memory";
  }

  if (storageAdapter === "s3") {
    return "s3";
  }

  if (storageAdapter === "gcs") {
    return "gcs";
  }

  throw new Error(
    `STORAGE_ADAPTER must be one of: memory, s3, gcs. Received: ${JSON.stringify(storageAdapter)}`,
  );
}

function resolveS3Config(env: RuntimeEnvironment): S3StorageConfig {
  const bucket = resolveOptionalString(env.S3_BUCKET);
  if (!bucket) {
    throw new Error("S3_BUCKET is required when STORAGE_ADAPTER=s3");
  }

  const internalBucket = resolveOptionalString(env.S3_INTERNAL_BUCKET);
  if (internalBucket === bucket) {
    throw new Error("S3_BUCKET and S3_INTERNAL_BUCKET must be different");
  }

  const accessKeyId = resolveOptionalString(env.S3_ACCESS_KEY_ID);
  const secretAccessKey = resolveOptionalString(env.S3_SECRET_ACCESS_KEY);

  if ((accessKeyId === undefined) !== (secretAccessKey === undefined)) {
    throw new Error(
      "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together, or both omitted to use the default credential chain",
    );
  }

  return {
    accessKeyId,
    bucket,
    internalBucket,
    endpoint: resolveOptionalString(env.S3_ENDPOINT),
    forcePathStyle: resolveBoolean(env.S3_FORCE_PATH_STYLE, false),
    region: resolveOptionalString(env.S3_REGION) ?? "us-east-1",
    secretAccessKey,
  };
}

function resolveGcsConfig(env: RuntimeEnvironment): GcsStorageConfig {
  const publicBucket = resolveOptionalString(env.GCS_PUBLIC_BUCKET);
  if (!publicBucket) {
    throw new Error("GCS_PUBLIC_BUCKET is required when STORAGE_ADAPTER=gcs");
  }

  const internalBucket = resolveOptionalString(env.GCS_INTERNAL_BUCKET);
  if (!internalBucket) {
    throw new Error("GCS_INTERNAL_BUCKET is required when STORAGE_ADAPTER=gcs");
  }

  if (publicBucket === internalBucket) {
    throw new Error(
      "GCS_PUBLIC_BUCKET and GCS_INTERNAL_BUCKET must be different when STORAGE_ADAPTER=gcs",
    );
  }

  return {
    internalBucket,
    publicBucket,
  };
}

function resolveUpdateCheckConfig(
  env: RuntimeEnvironment,
): UpdateCheckConfig | undefined {
  if (!resolveBoolean(env.SERVER_UPDATE_CHECK, true)) {
    return undefined;
  }

  return {
    githubApiBaseUrl: trimTrailingSlash(
      resolveOptionalString(env.GITHUB_API_BASE_URL) ??
        DEFAULT_GITHUB_API_BASE_URL,
    ),
  };
}

/**
 * The daily usage report (`app/telemetryReport.ts`), resolved apart from
 * `RuntimeConfig`: embedders assembling a `RuntimeConfig` never report, the
 * entrypoints pass this to `startServer` themselves, and the managed one
 * adds its token first. `undefined` when the operator opted out.
 */
export interface TelemetryRuntimeConfig {
  endpoint: string;
  /**
   * `SERVER_TELEMETRY_ENDPOINT` replaced the public collector. A dev/test
   * knob: the entrypoints log a warning so a production log never hides
   * where reports went.
   */
  endpointOverridden: boolean;
}

export function resolveTelemetryConfig(
  env: RuntimeEnvironment = process.env,
): TelemetryRuntimeConfig | undefined {
  if (
    !resolveBoolean(env.SERVER_TELEMETRY, true) ||
    resolveDoNotTrack(env.DO_NOT_TRACK)
  ) {
    return undefined;
  }

  const endpoint = resolveTelemetryEndpoint(env.SERVER_TELEMETRY_ENDPOINT);
  return endpoint === undefined
    ? { endpoint: DEFAULT_TELEMETRY_ENDPOINT, endpointOverridden: false }
    : { endpoint, endpointOverridden: true };
}

/**
 * The cross-tool opt-out convention (consoledonottrack.com): `1` or `true`
 * turns the report off. Anything else leaves the default in place, in
 * particular the empty string Compose substitutes for an unset variable.
 */
function resolveDoNotTrack(value: string | undefined): boolean {
  const normalized = resolveOptionalString(value)?.toLowerCase();
  return normalized === "1" || normalized === "true";
}

function resolveTelemetryEndpoint(
  value: string | undefined,
): string | undefined {
  const endpoint = resolveOptionalString(value);
  if (endpoint === undefined) {
    return undefined;
  }

  let url: URL | undefined;
  try {
    url = new URL(endpoint);
  } catch {
    url = undefined;
  }
  if (url === undefined || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new Error(
      `SERVER_TELEMETRY_ENDPOINT must be an absolute http(s) URL. Received: ${value}`,
    );
  }

  return endpoint;
}

function resolveBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();

  if (normalized === "true" || normalized === "1") {
    return true;
  }

  if (normalized === "false" || normalized === "0") {
    return false;
  }

  throw new Error(
    `Boolean environment variable must be one of: true, false, 1, 0. Received: ${value}`,
  );
}

function resolveDeliveryAdapter(
  deliveryAdapter: string | undefined,
): "base-url" | "cloudflare" | "cloudfront" {
  if (deliveryAdapter === undefined || deliveryAdapter === "base-url") {
    return "base-url";
  }

  if (deliveryAdapter === "cloudflare") {
    return "cloudflare";
  }

  if (deliveryAdapter === "cloudfront") {
    return "cloudfront";
  }

  throw new Error(
    `DELIVERY_ADAPTER must be one of: base-url, cloudflare, cloudfront. Received: ${JSON.stringify(deliveryAdapter)}`,
  );
}

function resolveCloudFrontConfig(
  env: RuntimeEnvironment,
): CloudFrontDeliveryConfig {
  const distributionId = resolveOptionalString(env.CLOUDFRONT_DISTRIBUTION_ID);
  if (!distributionId) {
    throw new Error(
      "CLOUDFRONT_DISTRIBUTION_ID is required when DELIVERY_ADAPTER=cloudfront",
    );
  }

  const accessKeyId = resolveOptionalString(env.CLOUDFRONT_ACCESS_KEY_ID);
  const secretAccessKey = resolveOptionalString(
    env.CLOUDFRONT_SECRET_ACCESS_KEY,
  );
  if ((accessKeyId === undefined) !== (secretAccessKey === undefined)) {
    throw new Error(
      "CLOUDFRONT_ACCESS_KEY_ID and CLOUDFRONT_SECRET_ACCESS_KEY must be set together, or both omitted to use the default credential chain",
    );
  }

  return {
    accessKeyId,
    distributionId,
    secretAccessKey,
  };
}

function resolveCloudflareConfig(
  env: RuntimeEnvironment,
): CloudflareDeliveryConfig {
  const apiToken = resolveOptionalString(env.CLOUDFLARE_API_TOKEN);
  if (!apiToken) {
    throw new Error(
      "CLOUDFLARE_API_TOKEN is required when DELIVERY_ADAPTER=cloudflare",
    );
  }

  const zoneId = resolveOptionalString(env.CLOUDFLARE_ZONE_ID);
  if (!zoneId) {
    throw new Error(
      "CLOUDFLARE_ZONE_ID is required when DELIVERY_ADAPTER=cloudflare",
    );
  }

  return {
    apiBaseUrl: resolveOptionalString(env.CLOUDFLARE_API_BASE_URL),
    apiToken,
    zoneId,
  };
}

function resolvePublicApiUrl(publicApiUrl: string | undefined): string | null {
  const resolved = resolveOptionalString(publicApiUrl);
  if (!resolved) {
    return null;
  }
  // Every signed-in user reads this value, and it is also what an app takes as
  // CodemagicPatchApiUrl, which PROTOCOL.md defines as a bare origin: the SDK
  // appends /v1/... to it. The URL parser drops tabs and line breaks silently
  // and would let credentials through, so the parts are checked one by one.
  const url = /^https?:\/\/\S+$/i.test(resolved) && URL.canParse(resolved) ? new URL(resolved) : null;
  if (
    url === null ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      "PUBLIC_API_URL must be an http or https origin, without credentials, a path, a query or a fragment",
    );
  }
  return url.origin;
}

function resolvePublicBaseUrl(
  publicBaseUrl: string | undefined,
  host: string | undefined,
  port: string | undefined,
  storageAdapter: "memory" | "s3" | "gcs",
): string {
  const resolved = resolveOptionalString(publicBaseUrl);
  if (resolved) {
    return trimTrailingSlash(resolved);
  }

  if (storageAdapter === "s3") {
    throw new Error(
      "PUBLIC_BASE_URL is required when STORAGE_ADAPTER=s3 because the API server does not serve OTA artifacts",
    );
  }

  if (storageAdapter === "gcs") {
    throw new Error(
      "PUBLIC_BASE_URL is required when STORAGE_ADAPTER=gcs because the API server does not serve OTA artifacts",
    );
  }

  return loopbackOrigin(host, port);
}

function loopbackOrigin(
  host: string | undefined,
  port: string | undefined,
): string {
  const fallbackHost =
    resolveHost(host) === "0.0.0.0" ? "127.0.0.1" : resolveHost(host);
  const fallbackPort = resolvePort(port);

  return `http://${fallbackHost}:${fallbackPort}`;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}
