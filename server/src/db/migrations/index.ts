import { workerMvpMigration } from "./0001_workerMvp";
import { controlPlaneAuthMigration } from "./0002_controlPlaneAuth";
import { nullableReleaseFingerprintMigration } from "./0003_nullableReleaseFingerprint";
import { releaseBundleSourceMigration } from "./0004_releaseBundleSource";
import { phase4FoundationsMigration } from "./0005_phase4Foundations";
import { releaseRolloutRangeMigration } from "./0006_releaseRolloutRange";
import { phase6ManagementCrudPermissionsMigration } from "./0007_phase6ManagementCrudPermissions";
import { oauthSessionAuthMigration } from "./0008_oauthSessionAuth";
import { teamInvitationMigration } from "./0009_teamInvitation";
import { metricEventClientSpecAlignmentMigration } from "./0010_metricEventClientSpecAlignment";
import { teamInvitationGithubHandleMigration } from "./0011_teamInvitationGithubHandle";
import { teamInvitationStatusFieldsMigration } from "./0012_teamInvitationStatusFields";
import { metricEventFailurePayloadMigration } from "./0013_metricEventFailurePayload";
import { metricEventFailureFeedMigration } from "./0014_metricEventFailureFeed";
import { metricEventDeviceOutcomeMigration } from "./0015_metricEventDeviceOutcome";
import { metricEventLifecycleNamesMigration } from "./0016_metricEventLifecycleNames";
import { appFrameworkMigration } from "./0017_appFramework";
import { dropMetricEventSdkVersionMigration } from "./0018_dropMetricEventSdkVersion";
import { metricEventDailyAggregatesMigration } from "./0019_metricEventDailyAggregates";
import { serverInstanceMigration } from "./0020_serverInstance";
import { credentialGenerationMigration } from "./0021_credentialGeneration";
import { serviceAccountOwnerTeamMigration } from "./0022_serviceAccountOwnerTeam";
import { webhooksMigration } from "./0023_webhooks";
import { metricProvisionalDailyAggregatesMigration } from "./0024_metricProvisionalDailyAggregates";
import { binaryVersionRegistrationMigration } from "./0025_binaryVersionRegistration";
import { embeddedBundleRegistrationMigration } from "./0026_embeddedBundleRegistration";
import { slackConnectionMigration } from "./0027_slackConnection";
import { appPlatformMigration } from "./0028_appPlatform";
import { metricPatchBaseMigration } from "./0029_metricPatchBase";
import { binaryVersionPlatformMigration } from "./0030_binaryVersionPlatform";
import { systemCreatedInvitationsMigration } from "./0031_systemCreatedInvitations";
import { metricFailureSubtypeMigration } from "./0032_metricFailureSubtype";
import { autoDisableMigration } from "./0033_autoDisable";
import { deploymentReleaseGatesMigration } from "./0034_deploymentReleaseGates";
import { deploymentManagePermissionMigration } from "./0035_deploymentManagePermission";
import { appScopedAccessMigration } from "./0036_appScopedAccess";
import { phasedRolloutMigration } from "./0037_phasedRollout";
import { metricFailureBinaryVersionMigration } from "./0038_metricFailureBinaryVersion";

export interface SqlMigration {
  name: string;
  sql: string;
}

export const dbMigrations: readonly SqlMigration[] = [
  workerMvpMigration,
  controlPlaneAuthMigration,
  nullableReleaseFingerprintMigration,
  releaseBundleSourceMigration,
  phase4FoundationsMigration,
  releaseRolloutRangeMigration,
  phase6ManagementCrudPermissionsMigration,
  oauthSessionAuthMigration,
  teamInvitationMigration,
  metricEventClientSpecAlignmentMigration,
  teamInvitationGithubHandleMigration,
  teamInvitationStatusFieldsMigration,
  metricEventFailurePayloadMigration,
  metricEventFailureFeedMigration,
  metricEventDeviceOutcomeMigration,
  metricEventLifecycleNamesMigration,
  appFrameworkMigration,
  dropMetricEventSdkVersionMigration,
  metricEventDailyAggregatesMigration,
  serverInstanceMigration,
  credentialGenerationMigration,
  serviceAccountOwnerTeamMigration,
  webhooksMigration,
  metricProvisionalDailyAggregatesMigration,
  binaryVersionRegistrationMigration,
  embeddedBundleRegistrationMigration,
  slackConnectionMigration,
  appPlatformMigration,
  metricPatchBaseMigration,
  binaryVersionPlatformMigration,
  systemCreatedInvitationsMigration,
  metricFailureSubtypeMigration,
  autoDisableMigration,
  deploymentReleaseGatesMigration,
  deploymentManagePermissionMigration,
  appScopedAccessMigration,
  phasedRolloutMigration,
  metricFailureBinaryVersionMigration,
];
