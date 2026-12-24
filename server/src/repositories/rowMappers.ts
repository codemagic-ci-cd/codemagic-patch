import { parseStoredPhasedRollout } from "../app/phasedRolloutPolicy";
import type {
  App,
  AppId,
  AppPlatform,
  ApiTokenMetadata,
  AuditEvent,
  BinaryVersionFingerprint,
  BinaryVersionFingerprintSource,
  BinaryVersionRegistrationValueSource,
  Deployment,
  MetricEvent,
  OAuthAccessTokenMetadata,
  OAuthSession,
  RefreshTokenMetadata,
  Release,
  ReleaseJob,
  ReleaseTarget,
  RoleBinding,
  RoleDefinition,
  SlackConnection,
  Team,
  TeamInvitation,
  UserAccount,
  WebhookDelivery,
  WebhookEndpoint,
} from "../domain";
import {
  parseStoredAutoDisablePolicy,
  type StoredAutoDisablePolicy,
} from "../app/autoDisablePolicy";

export interface UserAccountRow {
  id: string;
  email: string;
  display_name: string | null;
  status: UserAccount["status"];
  oauth_provider: string | null;
  oauth_subject: string | null;
  owner_team_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ApiTokenRow {
  id: string;
  user_id: string;
  display_name: string;
  token_hash: string;
  masked_prefix: string;
  expires_at: Date | null;
  last_used_at: Date | null;
  created_at: Date;
}

export interface OAuthSessionRow {
  id: string;
  user_id: string;
  provider: string;
  subject: string;
  created_at: Date;
  revoked_at: Date | null;
}

export interface OAuthAccessTokenRow {
  id: string;
  session_id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  last_used_at: Date | null;
  created_at: Date;
}

export interface RefreshTokenRow {
  id: string;
  session_id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
}

export interface ReleaseRow {
  id: string;
  team_id: string;
  app_id: string;
  deployment_id: string;
  release_label: string;
  target_binary_version: string;
  fingerprint: string | null;
  fingerprint_engine?: string | null;
  target_package_hash: string | null;
  rollout_percentage: number;
  is_mandatory: boolean;
  release_notes: string | null;
  status: Release["status"];
  rollback_of: string | null;
  /** The release a promote or rollback took its bundle from. */
  source_bundle_release_id?: string | null;
  signature: string | null;
  signature_hash_algorithm: string | null;
  processing_started_at: Date | null;
  processing_finished_at: Date | null;
  processing_attempt_count: number;
  failure_stage: string | null;
  failure_reason: string | null;
  phased_rollout?: { paused_at?: string | null };
  phased_rollout_step_at?: Date | null;
  auto_disabled_at?: Date | null;
  auto_disabled_rate?: number | null;
  auto_disabled_reports?: number | null;
  auto_disable_alerted_at?: Date | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ReleaseJobRow {
  id: string;
  release_id: string;
  deployment_id: string;
  trigger_type: ReleaseJob["triggerType"];
  status: ReleaseJob["status"];
  attempt_count: number;
  claim_generation: number;
  max_total_attempts: number;
  lease_expires_at: Date | null;
  last_heartbeat_at: Date | null;
  failure_stage: string | null;
  failure_reason: string | null;
  requested_by: string | null;
  /**
   * Before/after of the fields a PATCH changed, kept for the webhook payload.
   * Read straight from the row; it is not part of the `ReleaseJob` domain type.
   */
  automation?: { kind: "phased_rollout"; rate: number; reports: number } | null;
  patch_changes?: Record<string, { from: unknown; to: unknown }> | null;
  created_at: Date;
  updated_at: Date;
}

export interface TeamRow {
  id: string;
  name: string;
  status: Team["status"];
  created_at: Date;
  updated_at: Date;
}

export interface RoleDefinitionRow {
  id: string;
  team_id: string | null;
  key: string;
  display_name: string;
  is_system: boolean;
  created_at: Date;
}

export interface RoleBindingRow {
  id: string;
  principal_type: RoleBinding["principalType"];
  principal_id: string;
  role_definition_id: string;
  scope_type: RoleBinding["scopeType"];
  scope_id: string;
  created_at: Date;
  created_by: string | null;
}

export interface TeamInvitationRow {
  id: string;
  team_id: string;
  app_id: string | null;
  email: string | null;
  github_handle: string | null;
  oauth_provider: string | null;
  oauth_subject: string | null;
  role_definition_id: string;
  status: TeamInvitation["status"];
  created_by: string | null;
  created_at: Date;
  expires_at: Date;
  accepted_by: string | null;
  accepted_at: Date | null;
  role_binding_id: string | null;
  revoked_by: string | null;
  revoked_at: Date | null;
}

export interface TeamInvitationWithRoleRow extends TeamInvitationRow {
  /** The invitation's app name; null when it has no app. */
  app_name: string | null;
  role_key: string;
  role_display_name: string;
}

export interface TeamInvitationWithRole {
  /** The app the invitation grants its role on; null: the whole team. */
  app: { id: AppId; name: string } | null;
  invitation: TeamInvitation;
  role: Pick<RoleDefinition, "displayName" | "id" | "key">;
}

export interface AppRow {
  id: string;
  team_id: string;
  name: string;
  require_code_signing: boolean;
  framework: string;
  platform: AppPlatform | null;
  created_at: Date;
  updated_at: Date;
}

export interface DeploymentRow {
  id: string;
  app_id: string;
  team_id: string;
  name: string;
  deployment_key: string;
  phased_rollout?: unknown;
  auto_disable?: StoredAutoDisablePolicy;
  require_promotion: boolean;
  require_service_account: boolean;
  protected: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface MetricEventRow {
  id: string;
  event_id: string;
  event_name: MetricEvent["eventName"];
  emitted_at: Date;
  team_id: string;
  app_id: string;
  deployment_id: string;
  deployment_key: string;
  binary_version: string | null;
  running_package_hash: string | null;
  target_package_hash: string | null;
  device_id: string;
  platform: string | null;
  attributes: Record<string, unknown> | null;
  failure_payload: Record<string, unknown> | null;
  created_at: Date;
}

export interface AuditEventRow {
  id: string;
  timestamp: Date;
  team_id: string;
  actor_type: string;
  actor_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  ip: string | null;
  user_agent: string | null;
  request_id: string | null;
  result: AuditEvent["result"];
}

export interface ReleaseTargetRow {
  id: string;
  release_id: string;
  binary_version: string;
  resolution_source: ReleaseTarget["resolutionSource"];
  fingerprint: string | null;
  reconcile_generation: number;
  status: ReleaseTarget["status"];
  job_id: string;
  created_at: Date;
}

export interface BinaryVersionFingerprintRow {
  id: string;
  deployment_id: string;
  binary_version: string;
  fingerprint: string | null;
  source: BinaryVersionFingerprintSource;
  engine: string | null;
  expansion_floor: Date | null;
  inferred_from_release_id: string | null;
  registered_by: string | null;
  fingerprint_source: BinaryVersionRegistrationValueSource | null;
  version_source: BinaryVersionRegistrationValueSource | null;
  artifact_sha256: string | null;
  platform: "android" | "ios" | null;
  build_number: string | null;
  build_time: Date | null;
  checkout_commit: string | null;
  checkout_dirty: boolean | null;
  embedded_package_hash: string | null;
  embedded_bundle_size: string | null;
  embedded_file_count: number | null;
  embedded_bundle_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export function mapUserAccountRow(row: UserAccountRow): UserAccount {
  return {
    createdAt: row.created_at,
    displayName: row.display_name,
    email: row.email,
    id: asBrand(row.id),
    oauthProvider: row.oauth_provider,
    oauthSubject: row.oauth_subject,
    ownerTeamId: nullableBrand(row.owner_team_id),
    status: row.status,
    updatedAt: row.updated_at,
  };
}

export function mapApiTokenRow(row: ApiTokenRow): ApiTokenMetadata {
  return {
    createdAt: row.created_at,
    displayName: row.display_name,
    expiresAt: row.expires_at,
    id: asBrand(row.id),
    lastUsedAt: row.last_used_at,
    maskedPrefix: row.masked_prefix,
    userId: asBrand(row.user_id),
  };
}

export function mapOAuthSessionRow(row: OAuthSessionRow): OAuthSession {
  return {
    createdAt: row.created_at,
    id: asBrand(row.id),
    provider: row.provider,
    revokedAt: row.revoked_at,
    subject: row.subject,
    userId: asBrand(row.user_id),
  };
}

export function mapOAuthAccessTokenRow(
  row: OAuthAccessTokenRow,
): OAuthAccessTokenMetadata {
  return {
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    id: asBrand(row.id),
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    sessionId: asBrand(row.session_id),
    userId: asBrand(row.user_id),
  };
}

export function mapRefreshTokenRow(row: RefreshTokenRow): RefreshTokenMetadata {
  return {
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    id: asBrand(row.id),
    revokedAt: row.revoked_at,
    sessionId: asBrand(row.session_id),
    userId: asBrand(row.user_id),
  };
}

export function mapTeamRow(row: TeamRow): Team {
  return {
    createdAt: row.created_at,
    id: asBrand(row.id),
    name: row.name,
    status: row.status,
    updatedAt: row.updated_at,
  };
}

export function mapRoleDefinitionRow(row: RoleDefinitionRow): RoleDefinition {
  return {
    createdAt: row.created_at,
    displayName: row.display_name,
    id: asBrand(row.id),
    isSystem: row.is_system,
    key: row.key,
    teamId: nullableBrand(row.team_id),
  };
}

export function mapRoleBindingRow(row: RoleBindingRow): RoleBinding {
  return {
    createdAt: row.created_at,
    createdBy: nullableBrand(row.created_by),
    id: asBrand(row.id),
    principalId: asBrand(row.principal_id),
    principalType: row.principal_type,
    roleDefinitionId: asBrand(row.role_definition_id),
    scopeId: row.scope_id,
    scopeType: row.scope_type,
  };
}

export function mapTeamInvitationRow(row: TeamInvitationRow): TeamInvitation {
  return {
    acceptedAt: row.accepted_at,
    acceptedBy: nullableBrand(row.accepted_by),
    appId: nullableBrand(row.app_id),
    createdAt: row.created_at,
    createdBy: nullableBrand(row.created_by),
    email: row.email,
    expiresAt: row.expires_at,
    githubHandle: row.github_handle,
    id: asBrand(row.id),
    oauthProvider: row.oauth_provider,
    oauthSubject: row.oauth_subject,
    revokedAt: row.revoked_at,
    revokedBy: nullableBrand(row.revoked_by),
    roleBindingId: nullableBrand(row.role_binding_id),
    roleDefinitionId: asBrand(row.role_definition_id),
    status: row.status,
    teamId: asBrand(row.team_id),
  };
}

export function mapTeamInvitationWithRoleRow(
  row: TeamInvitationWithRoleRow,
): TeamInvitationWithRole {
  const invitation = mapTeamInvitationRow(row);

  return {
    app:
      invitation.appId === null
        ? null
        : { id: invitation.appId, name: row.app_name ?? invitation.appId },
    invitation,
    role: {
      displayName: row.role_display_name,
      id: invitation.roleDefinitionId,
      key: row.role_key,
    },
  };
}

export function mapAppRow(row: AppRow): App {
  return {
    createdAt: row.created_at,
    framework: row.framework,
    id: asBrand(row.id),
    name: row.name,
    platform: row.platform,
    requireCodeSigning: row.require_code_signing,
    teamId: asBrand(row.team_id),
    updatedAt: row.updated_at,
  };
}

export function mapReleaseRow(row: ReleaseRow): Release {
  return {
    appId: asBrand(row.app_id),
    autoDisableAlertedAt: row.auto_disable_alerted_at ?? null,
    phasedRolloutPausedAt: row.phased_rollout?.paused_at ? new Date(row.phased_rollout.paused_at) : null,
    phasedRolloutStepAt: row.phased_rollout_step_at ?? null,
    autoDisabledAt: row.auto_disabled_at ?? null,
    autoDisabledReports: row.auto_disabled_reports ?? null,
    autoDisabledRate: row.auto_disabled_rate ?? null,
    createdAt: row.created_at,
    createdBy: nullableBrand(row.created_by),
    deploymentId: asBrand(row.deployment_id),
    failureReason: row.failure_reason,
    failureStage: row.failure_stage,
    fingerprint: row.fingerprint,
    fingerprintEngine: row.fingerprint_engine ?? null,
    id: asBrand(row.id),
    isMandatory: row.is_mandatory,
    processingAttemptCount: row.processing_attempt_count,
    processingFinishedAt: row.processing_finished_at,
    processingStartedAt: row.processing_started_at,
    releaseLabel: row.release_label,
    releaseNotes: row.release_notes,
    rollbackOf: nullableBrand(row.rollback_of),
    rolloutPercentage: row.rollout_percentage,
    signature: row.signature,
    signatureHashAlgorithm: row.signature_hash_algorithm,
    status: row.status,
    targetBinaryVersion: row.target_binary_version,
    targetPackageHash: row.target_package_hash,
    teamId: asBrand(row.team_id),
    updatedAt: row.updated_at,
  };
}

export function mapReleaseJobRow(row: ReleaseJobRow): ReleaseJob {
  return {
    attemptCount: row.attempt_count,
    claimGeneration: row.claim_generation,
    createdAt: row.created_at,
    deploymentId: asBrand(row.deployment_id),
    failureReason: row.failure_reason,
    failureStage: row.failure_stage,
    id: asBrand(row.id),
    lastHeartbeatAt: row.last_heartbeat_at,
    leaseExpiresAt: row.lease_expires_at,
    maxTotalAttempts: row.max_total_attempts,
    releaseId: asBrand(row.release_id),
    requestedBy: nullableBrand(row.requested_by),
    status: row.status,
    triggerType: row.trigger_type,
    updatedAt: row.updated_at,
  };
}

export function mapDeploymentRow(row: DeploymentRow): Deployment {
  return {
    appId: asBrand(row.app_id),
    phasedRollout: parseStoredPhasedRollout(row.phased_rollout),
    autoDisable: parseStoredAutoDisablePolicy(row.auto_disable),
    createdAt: row.created_at,
    deploymentKey: row.deployment_key,
    id: asBrand(row.id),
    name: row.name,
    protected: row.protected,
    requirePromotion: row.require_promotion,
    requireServiceAccount: row.require_service_account,
    teamId: asBrand(row.team_id),
    updatedAt: row.updated_at,
  };
}

export function mapAuditEventRow(row: AuditEventRow): AuditEvent {
  return {
    action: row.action,
    actorId: row.actor_id,
    actorType: row.actor_type,
    afterState: row.after_state,
    beforeState: row.before_state,
    id: row.id,
    ip: row.ip,
    requestId: row.request_id,
    resourceId: row.resource_id,
    resourceType: row.resource_type,
    result: row.result,
    teamId: asBrand(row.team_id),
    timestamp: row.timestamp,
    userAgent: row.user_agent,
  };
}

export function mapReleaseTargetRow(row: ReleaseTargetRow): ReleaseTarget {
  return {
    binaryVersion: row.binary_version,
    createdAt: row.created_at,
    fingerprint: row.fingerprint,
    id: asBrand(row.id),
    jobId: asBrand(row.job_id),
    reconcileGeneration: row.reconcile_generation,
    releaseId: asBrand(row.release_id),
    resolutionSource: row.resolution_source,
    status: row.status,
  };
}

export function mapBinaryVersionFingerprintRow(
  row: BinaryVersionFingerprintRow,
): BinaryVersionFingerprint {
  return {
    artifactSha256: row.artifact_sha256,
    platform: row.platform,
    binaryVersion: row.binary_version,
    buildNumber: row.build_number,
    buildTime: row.build_time,
    checkoutCommit: row.checkout_commit,
    checkoutDirty: row.checkout_dirty,
    createdAt: row.created_at,
    deploymentId: asBrand(row.deployment_id),
    embeddedBundleId: row.embedded_bundle_id,
    embeddedBundleSize:
      row.embedded_bundle_size === null ? null : Number(row.embedded_bundle_size),
    embeddedFileCount: row.embedded_file_count,
    embeddedPackageHash: row.embedded_package_hash,
    engine: row.engine,
    expansionFloor: row.expansion_floor,
    fingerprint: row.fingerprint,
    fingerprintSource: row.fingerprint_source,
    id: row.id,
    inferredFromReleaseId: nullableBrand(row.inferred_from_release_id),
    registeredBy: nullableBrand(row.registered_by),
    source: row.source,
    updatedAt: row.updated_at,
    versionSource: row.version_source,
  };
}

export interface WebhookEndpointRow {
  id: string;
  team_id: string;
  url: string;
  description: string | null;
  event_types: string[];
  status: WebhookEndpoint["status"];
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

/** A `webhook_delivery` row joined with its event's type. */
export interface WebhookDeliveryRow {
  id: string;
  event_id: string;
  endpoint_id: string;
  event_type: string;
  status: WebhookDelivery["status"];
  attempt_count: number;
  next_attempt_at: Date | null;
  last_attempt_at: Date | null;
  last_response_status: number | null;
  last_error: string | null;
  created_at: Date;
  completed_at: Date | null;
}

export function mapWebhookEndpointRow(row: WebhookEndpointRow): WebhookEndpoint {
  return {
    createdAt: row.created_at,
    createdBy: nullableBrand(row.created_by),
    description: row.description,
    eventTypes: row.event_types as WebhookEndpoint["eventTypes"],
    id: asBrand(row.id),
    status: row.status,
    teamId: asBrand(row.team_id),
    updatedAt: row.updated_at,
    url: row.url,
  };
}

export function mapWebhookDeliveryRow(row: WebhookDeliveryRow): WebhookDelivery {
  return {
    attemptCount: row.attempt_count,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    endpointId: asBrand(row.endpoint_id),
    eventId: asBrand(row.event_id),
    eventType: row.event_type as WebhookDelivery["eventType"],
    id: asBrand(row.id),
    lastAttemptAt: row.last_attempt_at,
    lastError: row.last_error as WebhookDelivery["lastError"],
    lastResponseStatus: row.last_response_status,
    nextAttemptAt: row.next_attempt_at,
    status: row.status,
  };
}

export interface SlackConnectionRow {
  id: string;
  team_id: string;
  slack_app_id: string;
  slack_team_id: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

export function mapSlackConnectionRow(row: SlackConnectionRow): SlackConnection {
  return {
    createdAt: row.created_at,
    createdBy: nullableBrand(row.created_by),
    id: asBrand(row.id),
    slackAppId: row.slack_app_id,
    slackTeamId: row.slack_team_id,
    teamId: asBrand(row.team_id),
    updatedAt: row.updated_at,
  };
}

function asBrand<T extends string>(value: string): T {
  return value as T;
}

function nullableBrand<T extends string>(value: string | null): T | null {
  return value === null ? null : (value as T);
}
