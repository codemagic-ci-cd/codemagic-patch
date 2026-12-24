import type { UploadPolicy } from "@codemagic/patch-shared";

import type {
  ApiTokenSelector,
  AppSelector,
  BinaryVersionFilterFlags,
  CommandDefaultFlagValues,
  ConnectionOnlyCommand,
  DeploymentSelector,
  FailureBucketFlags,
  FailureEventsFlags,
  MemberAppSelector,
  MemberInviteTarget,
  MemberUserSelector,
  OutputFormat,
  ParseCliError,
  ParseCliResult,
  PromptableFlag,
  ReleasePatchCommand,
  ReleaseSelector,
  TeamSelector,
  TimeseriesRange,
} from "./commandTypes";
import { WEBHOOK_EVENT_TYPES } from "./commandTypes";

type CommandParser = (
  args: string[],
  defaults?: CommandDefaultFlagValues,
) => ParseCliResult;
import { promptableFlagForLabel } from "./promptableFlags";

/** Build-identity flags that a `.cmpatch` artifact supplies from its descriptor. */
const ARTIFACT_FORBIDDEN_FLAGS: ReadonlyArray<
  [internal: string, publicName: string]
> = [
    ["targetBinaryVersion", "target-binary-version"],
    ["fingerprint", "fingerprint"],
    ["privateKeyPath", "private-key-path"],
    ["sourcemap", "sourcemap"],
  ];

type BooleanFlagSchema = {
  kind: "boolean";
};

type IntegerFlagSchema = {
  kind: "integer";
};

type StringFlagSchema = {
  kind: "string";
};

type StringListFlagSchema = {
  kind: "stringList";
};

type FlagSchema =
  | BooleanFlagSchema
  | IntegerFlagSchema
  | StringFlagSchema
  | StringListFlagSchema;

type FlagValue = boolean | number | string | string[];

type FlagDescriptor = {
  descriptor: FlagSchema;
  key: string;
};

type FlagSchemaDefinition = {
  byInternalKey: Record<string, FlagSchema>;
  byPublicName: Map<string, FlagDescriptor>;
};

const flagSchemaDefinitions = new WeakMap<
  Record<string, FlagSchema>,
  FlagSchemaDefinition
>();

const BOOLEAN_FLAG: BooleanFlagSchema = { kind: "boolean" };
const INTEGER_FLAG: IntegerFlagSchema = { kind: "integer" };
const STRING_FLAG: StringFlagSchema = { kind: "string" };
const STRING_LIST_FLAG: StringListFlagSchema = { kind: "stringList" };
const globalFlagSchema: Record<string, FlagSchema> = {
  format: STRING_FLAG,
  // Accepted everywhere so any invocation — including read-only commands like
  // `whoami` — can opt out of prompts (the 401 sign-in offer, execution-stage
  // pickers) without resorting to CI=1 or stream redirection. The interactivity
  // gates read it off raw argv; commands that declare their own nonInteractive
  // flag keep their schema entry and typed field.
  nonInteractive: BOOLEAN_FLAG,
};

const contextSchema: Record<string, FlagSchema> = {
  projectRoot: STRING_FLAG,
  remote: BOOLEAN_FLAG,
  token: STRING_FLAG,
};

const releaseCreateSchema: Record<string, FlagSchema> = {
  allowFingerprintMismatch: BOOLEAN_FLAG,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  bundlePath: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  disabled: BOOLEAN_FLAG,
  dryRun: BOOLEAN_FLAG,
  fingerprint: STRING_FLAG,
  mandatory: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  noDuplicateReleaseError: BOOLEAN_FLAG,
  privateKeyPath: STRING_FLAG,
  releaseNotes: STRING_FLAG,
  rolloutPercentage: INTEGER_FLAG,
  platform: STRING_FLAG,
  projectRoot: STRING_FLAG,
  serverUrl: STRING_FLAG,
  sourcemap: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const releaseReactSchema: Record<string, FlagSchema> = {
  allowFingerprintMismatch: BOOLEAN_FLAG,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  baseBytecode: STRING_FLAG,
  buildConfigurationName: STRING_FLAG,
  bundler: STRING_FLAG,
  bundlerArgs: STRING_LIST_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  disabled: BOOLEAN_FLAG,
  dryRun: BOOLEAN_FLAG,
  entryFile: STRING_FLAG,
  extraHermesFlag: STRING_LIST_FLAG,
  hermes: STRING_FLAG,
  mandatory: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  noDuplicateReleaseError: BOOLEAN_FLAG,
  platform: STRING_FLAG,
  plistFile: STRING_FLAG,
  plistFilePrefix: STRING_FLAG,
  privateKeyPath: STRING_FLAG,
  projectRoot: STRING_FLAG,
  releaseNotes: STRING_FLAG,
  rolloutPercentage: INTEGER_FLAG,
  gradleFile: STRING_FLAG,
  serverUrl: STRING_FLAG,
  sourcemapOutput: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  xcodeProjectFile: STRING_FLAG,
  xcodeTargetName: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const bundleSchema: Record<string, FlagSchema> = {
  baseBytecode: STRING_FLAG,
  buildConfigurationName: STRING_FLAG,
  bundler: STRING_FLAG,
  bundlerArgs: STRING_LIST_FLAG,
  disabled: BOOLEAN_FLAG,
  entryFile: STRING_FLAG,
  extraHermesFlag: STRING_LIST_FLAG,
  gradleFile: STRING_FLAG,
  hermes: STRING_FLAG,
  mandatory: BOOLEAN_FLAG,
  noDuplicateReleaseError: BOOLEAN_FLAG,
  output: STRING_FLAG,
  platform: STRING_FLAG,
  plistFile: STRING_FLAG,
  plistFilePrefix: STRING_FLAG,
  privateKeyPath: STRING_FLAG,
  projectRoot: STRING_FLAG,
  releaseNotes: STRING_FLAG,
  rolloutPercentage: INTEGER_FLAG,
  sourcemapOutput: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  xcodeProjectFile: STRING_FLAG,
  xcodeTargetName: STRING_FLAG,
};

const releaseShowSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  label: STRING_FLAG,
  releaseId: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const releaseMetricsSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  format: STRING_FLAG,
  label: STRING_FLAG,
  releaseId: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const releaseInspectSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  format: STRING_FLAG,
  label: STRING_FLAG,
  releaseId: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  timeout: INTEGER_FLAG,
  timeoutSeconds: INTEGER_FLAG,
  token: STRING_FLAG,
  wait: BOOLEAN_FLAG,
};

// `--binary-version` / `--binary-version-prefix`; spread into the schema of
// every command that takes the filter, and read with parseBinaryVersionFilter.
const binaryVersionFilterSchema = {
  binaryVersion: STRING_FLAG,
  binaryVersionPrefix: STRING_FLAG,
} as const satisfies Record<string, FlagSchema>;

const releaseListSchema: Record<string, FlagSchema> = {
  ...binaryVersionFilterSchema,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  format: STRING_FLAG,
  include: STRING_FLAG,
  limit: INTEGER_FLAG,
  offset: INTEGER_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const releasePatchSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  label: STRING_FLAG,
  mandatory: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  notMandatory: BOOLEAN_FLAG,
  releaseId: STRING_FLAG,
  releaseNotes: STRING_FLAG,
  rolloutPercentage: INTEGER_FLAG,
  serverUrl: STRING_FLAG,
  status: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const releaseStatusSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  label: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  releaseId: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const releasePromoteSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  destDeployment: STRING_FLAG,
  destDeploymentId: STRING_FLAG,
  disabled: BOOLEAN_FLAG,
  label: STRING_FLAG,
  mandatory: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  noDuplicateReleaseError: BOOLEAN_FLAG,
  notMandatory: BOOLEAN_FLAG,
  releaseId: STRING_FLAG,
  releaseNotes: STRING_FLAG,
  rolloutPercentage: INTEGER_FLAG,
  serverUrl: STRING_FLAG,
  sourceDeployment: STRING_FLAG,
  sourceDeploymentId: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const releaseCheckSchema: Record<string, FlagSchema> = {
  allowFingerprintMismatch: BOOLEAN_FLAG,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  buildConfigurationName: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  gradleFile: STRING_FLAG,
  nativeOnly: BOOLEAN_FLAG,
  platform: STRING_FLAG,
  plistFile: STRING_FLAG,
  plistFilePrefix: STRING_FLAG,
  privateKeyPath: STRING_FLAG,
  projectRoot: STRING_FLAG,
  serverUrl: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  xcodeProjectFile: STRING_FLAG,
  xcodeTargetName: STRING_FLAG,
};

const releaseRollbackSchema: Record<string, FlagSchema> = {
  expectedTargetReleaseId: STRING_FLAG,
  dryRun: BOOLEAN_FLAG,
  limit: INTEGER_FLAG,
  offset: INTEGER_FLAG,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  label: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const appCreateSchema: Record<string, FlagSchema> = {
  name: STRING_FLAG,
  platform: STRING_FLAG,
  requireCodeSigning: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

// A command that takes nothing but where to connect: the server, and the token
// for an authenticated route.
const connectionOnlySchema: Record<string, FlagSchema> = {
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
};

// The same, for a public route, which takes no token.
const publicConnectionSchema: Record<string, FlagSchema> = {
  serverUrl: STRING_FLAG,
};

const teamShowSchema: Record<string, FlagSchema> = {
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const tokenCreateSchema: Record<string, FlagSchema> = {
  expiresInDays: INTEGER_FLAG,
  name: STRING_FLAG,
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
};

const tokenListSchema: Record<string, FlagSchema> = {
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
};

const tokenRevokeSchema: Record<string, FlagSchema> = {
  name: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
  tokenId: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const loginSchema: Record<string, FlagSchema> = {
  noBrowser: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  timeoutSeconds: INTEGER_FLAG,
  token: STRING_FLAG,
};

const logoutSchema: Record<string, FlagSchema> = {
  all: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const memberListSchema: Record<string, FlagSchema> = {
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const memberAddSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  email: STRING_FLAG,
  role: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  userId: STRING_FLAG,
};

const memberInviteSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  email: STRING_FLAG,
  expiresInDays: INTEGER_FLAG,
  githubHandle: STRING_FLAG,
  role: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const memberProvisionSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  displayName: STRING_FLAG,
  email: STRING_FLAG,
  expiresInDays: INTEGER_FLAG,
  role: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  tokenDisplayName: STRING_FLAG,
};

const memberRotateTokenSchema: Record<string, FlagSchema> = {
  email: STRING_FLAG,
  expiresInDays: INTEGER_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  tokenDisplayName: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const memberInviteListSchema: Record<string, FlagSchema> = {
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  status: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const memberInviteRevokeSchema: Record<string, FlagSchema> = {
  invitationId: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const memberRemoveSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  bindingId: STRING_FLAG,
  email: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  role: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  userId: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const memberUpdateSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  bindingId: STRING_FLAG,
  email: STRING_FLAG,
  fromRole: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  role: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  userId: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const appListSchema: Record<string, FlagSchema> = {
  allFrameworks: BOOLEAN_FLAG,
  format: STRING_FLAG,
  platform: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const appShowSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const appRenameSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  newName: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const appSettingSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  platform: STRING_FLAG,
  requireCodeSigning: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const deploymentSettingSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  phasedRollout: BOOLEAN_FLAG,
  phasedRolloutSteps: STRING_FLAG,
  phasedRolloutSoak: INTEGER_FLAG,
  phasedRolloutMinReports: INTEGER_FLAG,
  phasedRolloutMaxCrashRollbackRate: STRING_FLAG,
  autoDisable: BOOLEAN_FLAG,
  autoDisableDisableThreshold: STRING_FLAG,
  autoDisableMinAge: INTEGER_FLAG,
  autoDisableMinReports: INTEGER_FLAG,
  autoDisableWarningThreshold: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  protected: BOOLEAN_FLAG,
  requirePromotion: BOOLEAN_FLAG,
  requireServiceAccount: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const appRemoveSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const appTransferSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  destTeam: STRING_FLAG,
  destTeamId: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const MAX_TOKEN_EXPIRATION_DAYS = 3650;

const deploymentListSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const deploymentCreateSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  name: STRING_FLAG,
  protected: BOOLEAN_FLAG,
  requirePromotion: BOOLEAN_FLAG,
  requireServiceAccount: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const deploymentRenameSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  newName: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const deploymentRemoveSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const deploymentClearSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const deploymentHistorySchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  limit: INTEGER_FLAG,
  offset: INTEGER_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const deploymentMetricsSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  format: STRING_FLAG,
  limit: INTEGER_FLAG,
  offset: INTEGER_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const deploymentMonthlyActiveDevicesSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const deploymentTimeseriesSchema: Record<string, FlagSchema> = {
  ...binaryVersionFilterSchema,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  format: STRING_FLAG,
  from: STRING_FLAG,
  range: STRING_FLAG,
  serverUrl: STRING_FLAG,
  seriesLimit: INTEGER_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  to: STRING_FLAG,
  token: STRING_FLAG,
};

// `--reason` / `--code` / `--no-code`; spread into the schema of the four
// failure drill-down commands and read with parseFailureBucketFlags.
const failureBucketSchema = {
  code: STRING_FLAG,
  noCode: BOOLEAN_FLAG,
  reason: STRING_FLAG,
} as const satisfies Record<string, FlagSchema>;

// `--cursor` / `--limit`, the page of the `failure-events` commands; read with
// parseFailureEventsFlags.
const failureEventsPageSchema = {
  cursor: STRING_FLAG,
  limit: INTEGER_FLAG,
} as const satisfies Record<string, FlagSchema>;

const deploymentFailuresSchema: Record<string, FlagSchema> = {
  ...failureBucketSchema,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const deploymentFailureEventsSchema: Record<string, FlagSchema> = {
  ...deploymentFailuresSchema,
  ...failureEventsPageSchema,
};

const releaseFailuresSchema: Record<string, FlagSchema> = {
  ...releaseMetricsSchema,
  ...failureBucketSchema,
};

const releaseFailureEventsSchema: Record<string, FlagSchema> = {
  ...releaseFailuresSchema,
  ...failureEventsPageSchema,
};

const TIMESERIES_RANGES = [
  "7d",
  "30d",
  "90d",
  "1y",
] as const satisfies readonly TimeseriesRange[];

const fingerprintSchema: Record<string, FlagSchema> = {
  artifact: STRING_FLAG,
  format: STRING_FLAG,
  platform: STRING_FLAG,
  projectRoot: STRING_FLAG,
  verbose: BOOLEAN_FLAG,
};

const binaryRegisterSchema: Record<string, FlagSchema> = {
  allowDirty: BOOLEAN_FLAG,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  artifact: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  dryRun: BOOLEAN_FLAG,
  embeddedBundle: STRING_FLAG,
  fingerprint: STRING_FLAG,
  force: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  platform: STRING_FLAG,
  projectRoot: STRING_FLAG,
  serverUrl: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const binaryListSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  format: STRING_FLAG,
  platform: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const binaryRemoveSchema: Record<string, FlagSchema> = {
  app: STRING_FLAG,
  appId: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  dryRun: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  platform: STRING_FLAG,
  previewToken: STRING_FLAG,
  serverUrl: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const debugSchema: Record<string, FlagSchema> = {};

const doctorSchema: Record<string, FlagSchema> = {
  fix: BOOLEAN_FLAG,
  yes: BOOLEAN_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  verifyDelivery: BOOLEAN_FLAG,
  plistFile: STRING_FLAG,
  xcodeProjectFile: STRING_FLAG,
  xcodeTargetName: STRING_FLAG,
  buildConfigurationName: STRING_FLAG,
  androidStringsFile: STRING_FLAG,
  gradleFile: STRING_FLAG,
  app: STRING_FLAG,
  appId: STRING_FLAG,
  bundler: STRING_FLAG,
  downloadBaseUrl: STRING_FLAG,
  currentPackageHash: STRING_FLAG,
  deployment: STRING_FLAG,
  deploymentId: STRING_FLAG,
  deploymentKey: STRING_FLAG,
  format: STRING_FLAG,
  platform: STRING_FLAG,
  projectRoot: STRING_FLAG,
  serverUrl: STRING_FLAG,
  targetBinaryVersion: STRING_FLAG,
  token: STRING_FLAG,
  verbose: BOOLEAN_FLAG,
};

function toKebabCase(flagName: string): string {
  return flagName.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function flagSchemaDefinition(
  schema: Record<string, FlagSchema>,
): FlagSchemaDefinition {
  const cached = flagSchemaDefinitions.get(schema);
  if (cached) {
    return cached;
  }

  const byPublicName = new Map<string, FlagDescriptor>();
  for (const [key, descriptor] of Object.entries(schema)) {
    const publicName = toKebabCase(key);
    if (byPublicName.has(publicName)) {
      throw new Error(`Duplicate flag name --${publicName}`);
    }
    byPublicName.set(publicName, { descriptor, key });
  }

  const definition = {
    byInternalKey: schema,
    byPublicName,
  };
  flagSchemaDefinitions.set(schema, definition);
  return definition;
}

/**
 * Lets a missing required flag name itself for the interactive resolution stage,
 * so nobody has to parse the English message. Only flags the CLI can also take
 * from stored configuration are named; `--app-id` and friends are deliberately
 * absent because a prompt yields a name, never an id.
 */
function missingPromptable(label: string): PromptableFlag[] | undefined {
  const flag = promptableFlagForLabel(label);

  return flag === undefined ? undefined : [flag];
}

function ensureString(
  flags: Record<string, FlagValue>,
  key: string,
  label: string,
): string | ParseCliError {
  const value = flags[key];

  if (typeof value !== "string" || value.length === 0) {
    return {
      error: `Missing required flag --${label}`,
      missing: missingPromptable(label),
      ok: false,
      showHelp: true,
    };
  }

  return value;
}

function ensureNonBlankString(
  flags: Record<string, FlagValue>,
  key: string,
  label: string,
): string | ParseCliError {
  const value = ensureString(flags, key, label);

  if (isParseError(value)) {
    return value;
  }

  if (value.trim().length === 0) {
    return {
      error: `Missing required flag --${label}`,
      missing: missingPromptable(label),
      ok: false,
      showHelp: true,
    };
  }

  return value;
}

function isParseError(value: unknown): value is ParseCliError {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    value.ok === false
  );
}

/**
 * Prefers a non-promptable validation error over any promptable `missing`
 * error so an invalid invocation (conflicting flags, bad format/status/limit)
 * fails fast instead of triggering interactive prompts or network lookups.
 */
function firstParseError(
  ...results: readonly unknown[]
): ParseCliError | undefined {
  let firstMissing: ParseCliError | undefined;
  for (const result of results) {
    if (!isParseError(result)) {
      continue;
    }
    if (result.missing === undefined || result.missing.length === 0) {
      return result;
    }
    firstMissing ??= result;
  }
  return firstMissing;
}

function parseOutputFormat(
  flags: Record<string, FlagValue>,
): OutputFormat | undefined | ParseCliError {
  const format = typeof flags.format === "string" ? flags.format : undefined;

  if (format === undefined) {
    return undefined;
  }

  if (format !== "json" && format !== "table") {
    return {
      error: "--format must be either json or table",
      ok: false,
      showHelp: true,
    };
  }

  return format;
}

function parsePagination(
  flags: Record<string, FlagValue>,
  defaults: { limit?: number } = {},
): { limit?: number; offset?: number } | ParseCliError {
  const limit =
    typeof flags.limit === "number" ? flags.limit : defaults.limit;

  if (limit !== undefined && (limit < 1 || limit > 100)) {
    return {
      error: "--limit must be an integer between 1 and 100",
      ok: false,
      showHelp: true,
    };
  }

  const offset = typeof flags.offset === "number" ? flags.offset : undefined;

  if (offset !== undefined && offset < 0) {
    return {
      error: "--offset must be an integer greater than or equal to 0",
      ok: false,
      showHelp: true,
    };
  }

  return {
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset }),
  };
}

function parseRolloutPercentage(
  flags: Record<string, FlagValue>,
): number | undefined | ParseCliError {
  const rolloutPercentageValue = flags.rolloutPercentage;

  const value =
    typeof rolloutPercentageValue === "number"
      ? rolloutPercentageValue
      : undefined;

  if (value !== undefined && (value < 1 || value > 100)) {
    return {
      error: "--rollout-percentage must be an integer between 1 and 100",
      ok: false,
      showHelp: true,
    };
  }

  return value;
}

/**
 * Reads the flags of binaryVersionFilterSchema. The two are mutually exclusive
 * and neither may be blank; whether a value is a valid version stays a server
 * decision.
 */
function parseBinaryVersionFilter(
  flags: Record<string, FlagValue>,
): BinaryVersionFilterFlags | ParseCliError {
  const binaryVersion = readStringFlag(flags, "binaryVersion");
  const binaryVersionPrefix = readStringFlag(flags, "binaryVersionPrefix");

  for (const [value, label] of [
    [binaryVersion, "binary-version"],
    [binaryVersionPrefix, "binary-version-prefix"],
  ] as const) {
    if (value !== undefined && value.trim().length === 0) {
      return {
        error: `--${label} must not be empty`,
        ok: false,
        showHelp: true,
      };
    }
  }

  if (binaryVersion !== undefined && binaryVersionPrefix !== undefined) {
    return {
      error: "--binary-version cannot be combined with --binary-version-prefix",
      ok: false,
      showHelp: true,
    };
  }

  return {
    ...(binaryVersion !== undefined ? { binaryVersion } : {}),
    ...(binaryVersionPrefix !== undefined ? { binaryVersionPrefix } : {}),
  };
}

function hasFlag(flags: Record<string, FlagValue>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(flags, key);
}

function readStringFlag(
  flags: Record<string, FlagValue>,
  key: string,
): string | undefined {
  return typeof flags[key] === "string" ? flags[key] : undefined;
}

function parseBundlePath(
  flags: Record<string, FlagValue>,
): string | ParseCliError {
  const bundlePath =
    typeof flags.bundlePath === "string" ? flags.bundlePath : undefined;

  if (bundlePath !== undefined && bundlePath.length > 0) {
    return bundlePath;
  }

  return {
    error: "Missing required flag --bundle-path",
    missing: ["bundlePath"],
    ok: false,
    showHelp: true,
  };
}

function parseFlags(
  args: string[],
  schema: Record<string, FlagSchema>,
  defaults: CommandDefaultFlagValues = {},
):
  | { flags: Record<string, FlagValue>; ok: true }
  | { error: string; ok: false } {
  const commandSchema = flagSchemaDefinition(schema);
  const globalSchema = flagSchemaDefinition(globalFlagSchema);
  const flags: Record<string, FlagValue> = Object.fromEntries(
    Object.entries(defaults)
      .filter(
        ([key]) =>
          commandSchema.byInternalKey[key] !== undefined ||
          globalSchema.byInternalKey[key] !== undefined,
      )
      // Defaults arrive as strings — from config files, and from prompts. A
      // boolean flag compares against `true`, so a "true" left as text would
      // read as unset and the flag would be silently ignored.
      .map(([key, value]) => {
        const descriptor =
          commandSchema.byInternalKey[key] ?? globalSchema.byInternalKey[key];

        return descriptor?.kind === "boolean"
          ? [key, value === "true"]
          : [key, value];
      }),
  );

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];

    if (!token.startsWith("--")) {
      return {
        error: `Unexpected positional argument: ${token}`,
        ok: false,
      };
    }

    const withoutPrefix = token.slice(2);
    const equalsIndex = withoutPrefix.indexOf("=");
    const rawName =
      equalsIndex === -1 ? withoutPrefix : withoutPrefix.slice(0, equalsIndex);
    const flag =
      commandSchema.byPublicName.get(rawName) ??
      globalSchema.byPublicName.get(rawName);

    if (!flag) {
      return {
        error: `Unknown flag --${rawName}`,
        ok: false,
      };
    }

    const { descriptor, key: schemaKey } = flag;

    if (descriptor.kind === "boolean") {
      if (equalsIndex !== -1) {
        const explicitValue = withoutPrefix.slice(equalsIndex + 1);

        if (explicitValue === "true") {
          flags[schemaKey] = true;
          continue;
        }

        if (explicitValue === "false") {
          flags[schemaKey] = false;
          continue;
        }

        return {
          error: `Boolean flag --${rawName} only accepts true or false`,
          ok: false,
        };
      }

      flags[schemaKey] = true;
      continue;
    }

    const rawValue =
      equalsIndex === -1
        ? args[index + 1]
        : withoutPrefix.slice(equalsIndex + 1);

    if (
      rawValue === undefined ||
      (equalsIndex === -1 && rawValue.startsWith("--"))
    ) {
      return {
        error: `Flag --${rawName} requires a value`,
        ok: false,
      };
    }

    if (equalsIndex === -1) {
      index += 1;
    }

    if (descriptor.kind === "integer") {
      if (!/^-?\d+$/.test(rawValue)) {
        return {
          error: `Flag --${rawName} requires an integer value`,
          ok: false,
        };
      }

      const parsed = Number.parseInt(rawValue, 10);

      if (!Number.isInteger(parsed)) {
        return {
          error: `Flag --${rawName} requires an integer value`,
          ok: false,
        };
      }

      flags[schemaKey] = parsed;
      continue;
    }

    if (descriptor.kind === "stringList") {
      const previous = flags[schemaKey];
      flags[schemaKey] = [
        ...(Array.isArray(previous) ? previous : []),
        rawValue,
      ];
      continue;
    }

    flags[schemaKey] = rawValue;
  }

  return {
    flags,
    ok: true,
  };
}

function parseDeploymentSelector(
  flags: Record<string, FlagValue>,
): DeploymentSelector | ParseCliError {
  const appId = typeof flags.appId === "string" ? flags.appId : undefined;
  const deploymentId =
    typeof flags.deploymentId === "string" ? flags.deploymentId : undefined;
  const teamId = typeof flags.teamId === "string" ? flags.teamId : undefined;
  const teamName = typeof flags.team === "string" ? flags.team : undefined;
  const appName = typeof flags.app === "string" ? flags.app : undefined;
  const deploymentName =
    typeof flags.deployment === "string" ? flags.deployment : undefined;
  const blankSelectorError =
    emptyStringFlagError(appId, "app-id") ??
    emptyStringFlagError(deploymentId, "deployment-id") ??
    emptyStringFlagError(teamId, "team-id") ??
    emptyStringFlagError(teamName, "team") ??
    emptyStringFlagError(appName, "app") ??
    emptyStringFlagError(deploymentName, "deployment");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  const nameFlagCount = [teamId, teamName, appName, deploymentName].filter(
    (value) => value !== undefined,
  ).length;

  if (
    deploymentId !== undefined &&
    (appId !== undefined || nameFlagCount > 0)
  ) {
    return {
      error:
        appId !== undefined
          ? "--deployment-id cannot be combined with --app-id, --app, or --deployment"
          : "--deployment-id cannot be combined with --app or --deployment",
      ok: false,
      showHelp: true,
    };
  }

  if (
    appId !== undefined &&
    (teamId !== undefined || teamName !== undefined || appName !== undefined)
  ) {
    return {
      error: "--app-id cannot be combined with --app, --team-id, or --team",
      ok: false,
      showHelp: true,
    };
  }

  if (teamId !== undefined && teamName !== undefined) {
    return {
      error: "--team-id cannot be combined with --team",
      ok: false,
      showHelp: true,
    };
  }

  if (deploymentId !== undefined) {
    return { deploymentId };
  }

  if (appId !== undefined && deploymentName !== undefined) {
    return { appId, deploymentName };
  }

  if (appId !== undefined) {
    return {
      error: "--deployment must be provided with --app-id",
      missing: ["deployment"],
      ok: false,
      showHelp: true,
    };
  }

  if (
    teamId !== undefined &&
    appName !== undefined &&
    deploymentName !== undefined
  ) {
    return { appName, deploymentName, teamId };
  }

  if (
    teamId === undefined &&
    teamName === undefined &&
    appName !== undefined &&
    deploymentName !== undefined
  ) {
    return { appName, deploymentName };
  }

  if (
    teamName !== undefined &&
    appName !== undefined &&
    deploymentName !== undefined
  ) {
    return { appName, deploymentName, teamName };
  }

  if (nameFlagCount > 0) {
    // Name what is absent, not just that the pair is incomplete: with
    // "--deployment Staging" given, the app is a question the CLI can ask.
    const absent: PromptableFlag[] = [
      ...(appName === undefined ? (["app"] as const) : []),
      ...(deploymentName === undefined ? (["deployment"] as const) : []),
    ];

    return {
      error:
        appName === undefined
          ? "Missing --app: pass --app <name> with --deployment, or --deployment-id <id>. A project set up with one app per platform has no default app for this command."
          : "Missing --deployment: pass --deployment <name> with --app, or --deployment-id <id>.",
      ...(absent.length === 0 ? {} : { missing: absent }),
      ok: false,
      showHelp: true,
    };
  }

  return {
    error: "Missing required flag --deployment-id or --app/--deployment",
    missing: ["app", "deployment"],
    ok: false,
    showHelp: true,
  };
}

function addParseErrorHelp(
  error: ParseCliError,
  details: {
    examples?: string[];
    helpTopic: string;
    suggestion?: string;
  },
): ParseCliError {
  return {
    ...error,
    ...details,
  };
}

function describeDeploymentHistorySelectorError(
  flags: Record<string, FlagValue>,
  error: ParseCliError,
): ParseCliError {
  const deploymentId =
    typeof flags.deploymentId === "string" ? flags.deploymentId : undefined;
  const appId = typeof flags.appId === "string" ? flags.appId : undefined;
  const appName = typeof flags.app === "string" ? flags.app : undefined;
  const deploymentName =
    typeof flags.deployment === "string" ? flags.deployment : undefined;
  const hasNameSelectorFlag =
    flags.teamId !== undefined ||
    flags.team !== undefined ||
    appName !== undefined ||
    deploymentName !== undefined;
  const missingFlags = [
    appName === undefined && appId === undefined ? "--app or --app-id" : null,
    deploymentName === undefined ? "--deployment" : null,
  ].filter((flag): flag is string => flag !== null);
  const examples = deploymentHistorySelectorExamples(flags);

  if (deploymentId === undefined && hasNameSelectorFlag && missingFlags.length > 0) {
    return addParseErrorHelp(
      {
        ...error,
        error:
          missingFlags.length === 1
            ? `Missing required flag ${missingFlags[0]}`
            : `Missing required flags ${missingFlags.join(" and ")}`,
      },
      {
        examples,
        helpTopic: "deployment history",
      },
    );
  }

  return addParseErrorHelp(error, {
    examples,
    helpTopic: "deployment history",
  });
}

function deploymentHistorySelectorExamples(
  flags: Record<string, FlagValue>,
): string[] {
  const nameSelectorParts = ["cmpatch deployment history"];
  const idSelectorParts = ["cmpatch deployment history"];
  const serverUrl =
    typeof flags.serverUrl === "string" ? flags.serverUrl : undefined;
  const teamId = typeof flags.teamId === "string" ? flags.teamId : undefined;
  const teamName = typeof flags.team === "string" ? flags.team : undefined;
  const appName = typeof flags.app === "string" ? flags.app : "<app>";
  const deploymentName =
    typeof flags.deployment === "string" ? flags.deployment : "Staging";

  if (serverUrl !== undefined) {
    nameSelectorParts.push("--server-url", serverUrl);
    idSelectorParts.push("--server-url", serverUrl);
  }

  if (teamId !== undefined) {
    nameSelectorParts.push("--team-id", teamId);
  } else if (teamName !== undefined) {
    nameSelectorParts.push("--team", teamName);
  }

  nameSelectorParts.push("--app", appName, "--deployment", deploymentName);
  idSelectorParts.push("--deployment-id", "<id>");

  return [nameSelectorParts.join(" "), idSelectorParts.join(" ")];
}

function parseReleaseSelector(
  flags: Record<string, FlagValue>,
): ReleaseSelector | ParseCliError {
  const releaseId =
    typeof flags.releaseId === "string" ? flags.releaseId : undefined;
  const releaseLabel =
    typeof flags.label === "string" ? flags.label : undefined;
  const hasDeploymentSelectorFlag =
    flags.appId !== undefined ||
    flags.deploymentId !== undefined ||
    flags.teamId !== undefined ||
    flags.team !== undefined ||
    flags.app !== undefined ||
    flags.deployment !== undefined;
  const blankSelectorError =
    emptyStringFlagError(releaseId, "release-id") ??
    emptyStringFlagError(releaseLabel, "label");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (
    releaseId !== undefined &&
    (releaseLabel !== undefined || hasDeploymentSelectorFlag)
  ) {
    return {
      error:
        flags.appId !== undefined
          ? "--release-id cannot be combined with --deployment-id, --app-id, --app, --deployment, or --label"
          : "--release-id cannot be combined with --deployment-id, --app, --deployment, or --label",
      ok: false,
      showHelp: true,
    };
  }

  if (releaseId !== undefined) {
    return { releaseId };
  }

  if (hasDeploymentSelectorFlag) {
    const deployment = parseDeploymentSelector(flags);

    if (isParseError(deployment)) {
      return deployment;
    }

    if (releaseLabel === undefined) {
      return {
        error: "Missing required flag --label",
        missing: ["label"],
        ok: false,
        showHelp: true,
      };
    }

    return {
      deployment,
      releaseLabel,
    };
  }

  if (releaseLabel !== undefined) {
    return {
      error: "Missing required flag --deployment-id or --app/--deployment",
      missing: ["app", "deployment"],
      ok: false,
      showHelp: true,
    };
  }

  return {
    error:
      "Missing required flag --release-id or --deployment-id/--label or --app/--deployment/--label",
    // Every part of the name-shaped alternative can be asked for, so the whole
    // selector is answerable: app, then its deployment, then a release in it.
    missing: ["app", "deployment", "label"],
    ok: false,
    showHelp: true,
  };
}

function emptyStringFlagError(
  value: string | undefined,
  label: string,
): ParseCliError | null {
  if (value !== undefined && value.trim().length === 0) {
    return {
      error: `Missing required flag --${label}`,
      missing: missingPromptable(label),
      ok: false,
      showHelp: true,
    };
  }

  return null;
}

function parseTeamSelector(
  flags: Record<string, FlagValue>,
): TeamSelector | ParseCliError {
  const teamId = typeof flags.teamId === "string" ? flags.teamId : undefined;
  const teamName = typeof flags.team === "string" ? flags.team : undefined;
  const blankSelectorError =
    emptyStringFlagError(teamId, "team-id") ??
    emptyStringFlagError(teamName, "team");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (teamId !== undefined && teamName !== undefined) {
    return {
      error: "--team-id cannot be combined with --team",
      ok: false,
      showHelp: true,
    };
  }

  if (teamId !== undefined) {
    return { teamId };
  }

  if (teamName !== undefined) {
    return { teamName };
  }

  return {};
}

function parseMemberUserSelector(
  flags: Record<string, FlagValue>,
): MemberUserSelector | ParseCliError {
  const userId = typeof flags.userId === "string" ? flags.userId : undefined;
  const email = typeof flags.email === "string" ? flags.email : undefined;
  const blankSelectorError =
    emptyStringFlagError(userId, "user-id") ??
    emptyStringFlagError(email, "email");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (userId !== undefined && email !== undefined) {
    return {
      error: "--user-id cannot be combined with --email",
      ok: false,
      showHelp: true,
    };
  }

  if (userId !== undefined) {
    return { userId };
  }

  if (email !== undefined) {
    return { email };
  }

  return {
    error: "Missing required flag --user-id or --email",
    missing: ["email"],
    ok: false,
    showHelp: true,
  };
}

/** `--app` (name) or `--app-id`; neither grants or selects team-wide. */
function parseMemberAppSelector(
  flags: Record<string, FlagValue>,
): MemberAppSelector | undefined | ParseCliError {
  const appId = typeof flags.appId === "string" ? flags.appId : undefined;
  const appName = typeof flags.app === "string" ? flags.app : undefined;
  const blankSelectorError =
    emptyStringFlagError(appId, "app-id") ?? emptyStringFlagError(appName, "app");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (appId !== undefined && appName !== undefined) {
    return {
      error: "--app-id cannot be combined with --app",
      ok: false,
      showHelp: true,
    };
  }

  if (appId !== undefined) {
    return { appId };
  }

  return appName !== undefined ? { appName } : undefined;
}

function parseMemberInviteTarget(
  flags: Record<string, FlagValue>,
): MemberInviteTarget | ParseCliError {
  const email = typeof flags.email === "string" ? flags.email : undefined;
  const githubHandle =
    typeof flags.githubHandle === "string" ? flags.githubHandle : undefined;
  const blankSelectorError =
    emptyStringFlagError(email, "email") ??
    emptyStringFlagError(githubHandle, "github-handle");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (email !== undefined && githubHandle !== undefined) {
    return {
      error: "--email cannot be combined with --github-handle",
      ok: false,
      showHelp: true,
    };
  }

  if (email !== undefined) {
    return { email };
  }

  if (githubHandle !== undefined) {
    return { githubHandle };
  }

  return {
    error: "Missing required flag --email or --github-handle",
    missing: ["email"],
    ok: false,
    showHelp: true,
  };
}

function parseInvitationStatus(
  value: FlagValue | undefined,
):
  | "pending"
  | "accepted"
  | "revoked"
  | "expired"
  | "all"
  | undefined
  | ParseCliError {
  if (value === undefined) {
    return undefined;
  }

  if (
    value === "pending" ||
    value === "accepted" ||
    value === "revoked" ||
    value === "expired" ||
    value === "all"
  ) {
    return value;
  }

  return {
    error: "--status must be one of: pending, accepted, revoked, expired, all",
    ok: false,
    showHelp: true,
  };
}

function parseAppSelector(
  flags: Record<string, FlagValue>,
): AppSelector | ParseCliError {
  const appId = typeof flags.appId === "string" ? flags.appId : undefined;
  const teamId = typeof flags.teamId === "string" ? flags.teamId : undefined;
  const teamName = typeof flags.team === "string" ? flags.team : undefined;
  const appName = typeof flags.app === "string" ? flags.app : undefined;
  const blankSelectorError =
    emptyStringFlagError(appId, "app-id") ??
    emptyStringFlagError(teamId, "team-id") ??
    emptyStringFlagError(teamName, "team") ??
    emptyStringFlagError(appName, "app");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  const nameFlagCount = [teamId, teamName, appName].filter(
    (value) => value !== undefined,
  ).length;

  if (appId !== undefined && nameFlagCount > 0) {
    return {
      error: "--app-id cannot be combined with --app",
      ok: false,
      showHelp: true,
    };
  }

  if (teamId !== undefined && teamName !== undefined) {
    return {
      error: "--team-id cannot be combined with --team",
      ok: false,
      showHelp: true,
    };
  }

  if (appId !== undefined) {
    return { appId };
  }

  if (teamId !== undefined && appName !== undefined) {
    return { appName, teamId };
  }

  if (teamId === undefined && teamName === undefined && appName !== undefined) {
    return { appName };
  }

  if (teamName !== undefined && appName !== undefined) {
    return { appName, teamName };
  }

  if (nameFlagCount > 0) {
    return {
      error: "--app must be provided with exactly one of --team-id or --team",
      // The team WAS supplied on this branch — the flag that is absent, and
      // the one the resolver can usefully ask for, is the app.
      missing: ["app"],
      ok: false,
      showHelp: true,
    };
  }

  return {
    error: "Missing required flag --app-id or --app",
    missing: ["app"],
    ok: false,
    showHelp: true,
  };
}

export function parseReleaseCreate(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseCreateSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const bundlePath = parseBundlePath(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  if (isParseError(bundlePath)) {
    return bundlePath;
  }

  // A `.cmpatch` artifact already carries its build identity; flags supply only the
  // deployment target and upload policy. Detection is by extension (no I/O here);
  // the executor validates the descriptor.
  const isArtifactUpload = bundlePath.toLowerCase().endsWith(".cmpatch");

  if (isArtifactUpload) {
    for (const [internalKey, publicName] of ARTIFACT_FORBIDDEN_FLAGS) {
      if (hasFlag(parsedFlags.flags, internalKey)) {
        return {
          error: `--${publicName} cannot be combined with a .cmpatch artifact; it is read from the artifact`,
          ok: false,
          showHelp: true,
        };
      }
    }
  }

  // `--platform` may be injected from project config, so it is ignored (not
  // rejected) on the artifact path, where the descriptor is authoritative.
  const platform =
    !isArtifactUpload && typeof parsedFlags.flags.platform === "string"
      ? ensureNonBlankString(parsedFlags.flags, "platform", "platform")
      : undefined;
  if (isParseError(platform)) {
    return platform;
  }

  if (
    platform !== undefined &&
    platform !== "ios" &&
    platform !== "android"
  ) {
    return {
      error: "--platform must be either ios or android",
      ok: false,
      showHelp: true,
    };
  }

  const targetBinaryVersion = isArtifactUpload
    ? undefined
    : ensureString(
        parsedFlags.flags,
        "targetBinaryVersion",
        "target-binary-version",
      );
  if (isParseError(targetBinaryVersion)) {
    return targetBinaryVersion;
  }

  const projectRoot =
    typeof parsedFlags.flags.projectRoot === "string"
      ? ensureNonBlankString(parsedFlags.flags, "projectRoot", "project-root")
      : ".";
  if (isParseError(projectRoot)) {
    return projectRoot;
  }

  const fingerprint =
    !isArtifactUpload && typeof parsedFlags.flags.fingerprint === "string"
      ? ensureNonBlankString(parsedFlags.flags, "fingerprint", "fingerprint")
      : undefined;
  if (isParseError(fingerprint)) {
    return fingerprint;
  }

  if (
    !isArtifactUpload &&
    fingerprint === undefined &&
    platform === undefined &&
    deployment.deploymentId !== undefined
  ) {
    return missingDeploymentIdPlatformError();
  }

  const rolloutPercentage = parseRolloutPercentage(parsedFlags.flags);
  if (isParseError(rolloutPercentage)) {
    return rolloutPercentage;
  }

  const privateKeyPath =
    !isArtifactUpload && typeof parsedFlags.flags.privateKeyPath === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "privateKeyPath",
          "private-key-path",
        )
      : undefined;
  if (isParseError(privateKeyPath)) {
    return privateKeyPath;
  }

  const policyOverrides = isArtifactUpload
    ? collectArtifactPolicyOverrides(parsedFlags.flags, rolloutPercentage)
    : undefined;

  return {
    command: {
      ...(parsedFlags.flags.allowFingerprintMismatch === true
        ? { allowFingerprintMismatch: true }
        : {}),
      ...(isArtifactUpload ? { artifactUpload: true } : {}),
      bundlePath,
      deployment,
      disabled: parsedFlags.flags.disabled === true,
      dryRun: parsedFlags.flags.dryRun === true,
      isMandatory: parsedFlags.flags.mandatory === true,
      kind: "release-create",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      noDuplicateReleaseError:
        parsedFlags.flags.noDuplicateReleaseError === true,
      ...(fingerprint !== undefined ? { fingerprint } : {}),
      ...(platform !== undefined
        ? { platform, platformSource: platformSourceOf(args) }
        : {}),
      ...(policyOverrides !== undefined &&
      Object.keys(policyOverrides).length > 0
        ? { policyOverrides }
        : {}),
      projectRoot,
      releaseNotes:
        readReleaseNotes(parsedFlags.flags),
      rolloutPercentage,
      serverUrl,
      ...(privateKeyPath !== undefined ? { privateKeyPath } : {}),
      sourcemapPath:
        !isArtifactUpload && typeof parsedFlags.flags.sourcemap === "string"
          ? parsedFlags.flags.sourcemap
          : undefined,
      ...(targetBinaryVersion !== undefined ? { targetBinaryVersion } : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

/**
 * Collect the policy flags the caller set explicitly. On the artifact path these
 * override the artifact's baked-in defaults; everything left out falls back to
 * those defaults. Booleans honor an explicit `--flag=false` (these flags are never
 * config-injected for `release create`, so presence means the caller set them).
 */
function collectArtifactPolicyOverrides(
  flags: Record<string, FlagValue>,
  rolloutPercentage: number | undefined,
): Partial<UploadPolicy> {
  const overrides: Partial<UploadPolicy> = {};
  if (hasFlag(flags, "rolloutPercentage") && rolloutPercentage !== undefined) {
    overrides.rolloutPercentage = rolloutPercentage;
  }
  if (hasFlag(flags, "mandatory")) {
    overrides.isMandatory = flags.mandatory === true;
  }
  if (hasFlag(flags, "disabled")) {
    overrides.disabled = flags.disabled === true;
  }
  if (hasFlag(flags, "noDuplicateReleaseError")) {
    overrides.noDuplicateReleaseError = flags.noDuplicateReleaseError === true;
  }
  const releaseNotes = readReleaseNotes(flags);
  if (releaseNotes !== undefined) {
    overrides.releaseNotes = releaseNotes;
  }
  return overrides;
}

/**
 * `--release-notes`: a value that is empty or only whitespace clears the notes
 * (`null`), as an emptied notes field does in the dashboard. Absent leaves them
 * to whatever applies otherwise: the artifact's default, the source release's
 * notes on promote, the current notes on patch.
 */
function readReleaseNotes(
  flags: Record<string, FlagValue>,
): string | null | undefined {
  const value = flags.releaseNotes;
  if (typeof value !== "string") {
    return undefined;
  }
  return value.trim().length === 0 ? null : value;
}

export function parseFingerprint(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  if (args.some((arg) => arg === "--artifact" || arg.startsWith("--artifact="))) {
    return parseFingerprintArtifact(args);
  }

  const parsedFlags = parseFlags(args, fingerprintSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const platform = ensureString(parsedFlags.flags, "platform", "platform");

  if (isParseError(platform)) {
    return platform;
  }

  if (platform !== "ios" && platform !== "android") {
    return {
      error: "--platform must be either ios or android",
      ok: false,
      showHelp: true,
    };
  }

  const projectRoot =
    typeof parsedFlags.flags.projectRoot === "string"
      ? ensureNonBlankString(parsedFlags.flags, "projectRoot", "project-root")
      : ".";
  if (isParseError(projectRoot)) {
    return projectRoot;
  }

  const format =
    typeof parsedFlags.flags.format === "string"
      ? parsedFlags.flags.format
      : "text";
  if (format !== "text" && format !== "json" && format !== "table") {
    return {
      error: "--format must be either text, json, or table",
      ok: false,
      showHelp: true,
    };
  }

  return {
    command: {
      format,
      kind: "fingerprint",
      platform,
      projectRoot,
      verbose: parsedFlags.flags.verbose === true,
    },
    ok: true,
  };
}

/**
 * Artifact mode reads everything from the artifact, so it is parsed without
 * configured defaults: a stored platform or project root neither selects
 * project mode nor overrides what the artifact records.
 */
function parseFingerprintArtifact(args: string[]): ParseCliResult {
  const parsedFlags = parseFlags(args, fingerprintSchema);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  for (const [key, flag] of [
    ["platform", "--platform"],
    ["projectRoot", "--project-root"],
    ["verbose", "--verbose"],
  ] as const) {
    if (parsedFlags.flags[key] !== undefined) {
      return {
        error: `--artifact cannot be combined with ${flag}; the artifact supplies the platform and the recorded fingerprint`,
        ok: false,
        showHelp: true,
      };
    }
  }

  const artifact = ensureNonBlankString(parsedFlags.flags, "artifact", "artifact");
  if (isParseError(artifact)) {
    return artifact;
  }

  const format = parsedFlags.flags.format;
  if (format !== undefined && format !== "text" && format !== "json" && format !== "table") {
    return {
      error: "--format must be either text, json, or table",
      ok: false,
      showHelp: true,
    };
  }

  return {
    command: {
      artifact,
      ...(format !== undefined ? { format } : {}),
      kind: "fingerprint",
    },
    ok: true,
  };
}

export function parseDebug(args: string[]): ParseCliResult {
  const [first, ...rest] = args;

  if (first === undefined || first.startsWith("-")) {
    if (args.length > 0) {
      const parsedFlags = parseFlags(args, debugSchema);
      if (!parsedFlags.ok) {
        return {
          error: parsedFlags.error,
          ok: false,
          showHelp: true,
        };
      }
    }

    return {
      error: "Usage: cmpatch debug <ios|android>",
      missing: ["platform"],
      ok: false,
      showHelp: true,
    };
  }

  if (first !== "ios" && first !== "android") {
    return {
      error: "Usage: cmpatch debug <ios|android>",
      ok: false,
      showHelp: true,
    };
  }

  if (rest.length > 0) {
    const parsedFlags = parseFlags(rest, debugSchema);
    if (!parsedFlags.ok) {
      return {
        error: parsedFlags.error,
        ok: false,
        showHelp: true,
      };
    }
  }

  return {
    command: {
      kind: "debug",
      platform: first,
    },
    ok: true,
  };
}

export function parseDoctor(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, doctorSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  if (parsedFlags.flags.currentPackageHash !== undefined && parsedFlags.flags.verifyDelivery !== true) {
    return { ok: false, error: "--current-package-hash requires --verify-delivery", showHelp: true };
  }
  const plistFile = readStringFlag(parsedFlags.flags, "plistFile");
  const xcodeProjectFile = readStringFlag(parsedFlags.flags, "xcodeProjectFile");
  const xcodeTargetName = readStringFlag(parsedFlags.flags, "xcodeTargetName");
  const buildConfigurationName = readStringFlag(parsedFlags.flags, "buildConfigurationName");
  const androidStringsFile = readStringFlag(parsedFlags.flags, "androidStringsFile");
  const gradleFile = readStringFlag(parsedFlags.flags, "gradleFile");
  const app = readStringFlag(parsedFlags.flags, "app");
  const appId = readStringFlag(parsedFlags.flags, "appId");
  const bundler = readStringFlag(parsedFlags.flags, "bundler");
  const downloadBaseUrl = readStringFlag(parsedFlags.flags, "downloadBaseUrl");
  const currentPackageHash = readStringFlag(
    parsedFlags.flags,
    "currentPackageHash",
  );
  const deployment = readStringFlag(parsedFlags.flags, "deployment");
  const deploymentId = readStringFlag(parsedFlags.flags, "deploymentId");
  const deploymentKey = readStringFlag(parsedFlags.flags, "deploymentKey");
  const projectRoot = readStringFlag(parsedFlags.flags, "projectRoot") ?? ".";
  const serverUrl = readStringFlag(parsedFlags.flags, "serverUrl");
  const targetBinaryVersion = readStringFlag(
    parsedFlags.flags,
    "targetBinaryVersion",
  );
  const team = readStringFlag(parsedFlags.flags, "team");
  const teamId = readStringFlag(parsedFlags.flags, "teamId");
  const token = readStringFlag(parsedFlags.flags, "token");

  const blankSelectorError =
    emptyStringFlagError(plistFile, "plist-file") ??
    emptyStringFlagError(xcodeProjectFile, "xcode-project-file") ??
    emptyStringFlagError(xcodeTargetName, "xcode-target-name") ??
    emptyStringFlagError(buildConfigurationName, "build-configuration-name") ??
    emptyStringFlagError(androidStringsFile, "android-strings-file") ??
    emptyStringFlagError(gradleFile, "gradle-file") ??
    emptyStringFlagError(serverUrl, "server-url") ??
    emptyStringFlagError(team, "team") ??
    emptyStringFlagError(teamId, "team-id") ??
    emptyStringFlagError(app, "app") ??
    emptyStringFlagError(appId, "app-id") ??
    emptyStringFlagError(deployment, "deployment") ??
    emptyStringFlagError(deploymentId, "deployment-id") ??
    emptyStringFlagError(deploymentKey, "deployment-key") ??
    emptyStringFlagError(targetBinaryVersion, "target-binary-version") ??
    emptyStringFlagError(downloadBaseUrl, "download-base-url") ??
    emptyStringFlagError(currentPackageHash, "current-package-hash") ??
    emptyStringFlagError(projectRoot, "project-root") ??
    emptyStringFlagError(bundler, "bundler") ??
    emptyStringFlagError(token, "token");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (team !== undefined && teamId !== undefined) {
    return {
      error: "--team-id cannot be combined with --team",
      ok: false,
      showHelp: true,
    };
  }

  if (app !== undefined && appId !== undefined) {
    return {
      error: "--app-id cannot be combined with --app",
      ok: false,
      showHelp: true,
    };
  }

  if (
    deployment !== undefined &&
    deploymentId !== undefined
  ) {
    return {
      error: "--deployment-id cannot be combined with --deployment",
      ok: false,
      showHelp: true,
    };
  }

  const platform = readStringFlag(parsedFlags.flags, "platform");
  if (
    platform !== undefined &&
    platform !== "ios" &&
    platform !== "android"
  ) {
    return {
      error: "--platform must be either ios or android",
      ok: false,
      showHelp: true,
    };
  }

  if (
    ([plistFile, xcodeProjectFile, xcodeTargetName, buildConfigurationName].some((flag) => flag !== undefined) && platform !== "ios") ||
    ((androidStringsFile !== undefined || gradleFile !== undefined) && platform !== "android")
  ) {
    return {
      ok: false,
      error: "Native file selectors require the matching --platform ios or --platform android",
      showHelp: true,
    };
  }

  const format = parseOutputFormat(parsedFlags.flags);
  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      kind: "doctor",
      ...(parsedFlags.flags.fix === true ? { fix: true } : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
      ...(parsedFlags.flags.nonInteractive === true ? { nonInteractive: true } : {}),
      ...(parsedFlags.flags.fix === true && args.some((arg) => arg === "--server-url" || arg.startsWith("--server-url=")) && serverUrl ? { fixServerUrl: serverUrl } : {}),
      ...(parsedFlags.flags.verifyDelivery === true ? { verifyDelivery: true } : {}),
      ...(plistFile !== undefined ? { plistFile } : {}),
      ...(xcodeProjectFile !== undefined ? { xcodeProjectFile } : {}),
      ...(xcodeTargetName !== undefined ? { xcodeTargetName } : {}),
      ...(buildConfigurationName !== undefined ? { buildConfigurationName } : {}),
      ...(androidStringsFile !== undefined ? { androidStringsFile } : {}),
      ...(gradleFile !== undefined ? { gradleFile } : {}),
      ...(app !== undefined ? { app } : {}),
      ...(appId !== undefined ? { appId } : {}),
      ...(bundler !== undefined ? { bundler } : {}),
      ...(downloadBaseUrl !== undefined ? { downloadBaseUrl } : {}),
      ...(currentPackageHash !== undefined ? { currentPackageHash } : {}),
      ...(deployment !== undefined ? { deployment } : {}),
      ...(deploymentId !== undefined ? { deploymentId } : {}),
      ...(deploymentKey !== undefined ? { deploymentKey } : {}),
      ...(format !== undefined ? { format } : {}),
      ...(platform !== undefined ? { platform } : {}),
      projectRoot,
      ...(serverUrl !== undefined ? { serverUrl } : {}),
      ...(targetBinaryVersion !== undefined ? { targetBinaryVersion } : {}),
      ...(team !== undefined ? { team } : {}),
      ...(teamId !== undefined ? { teamId } : {}),
      ...(token !== undefined ? { token } : {}),
      verbose: parsedFlags.flags.verbose === true,
    },
    ok: true,
  };
}

function parseBaseBytecode(
  flags: Record<string, FlagValue>,
): "auto" | "off" | ParseCliError {
  const value =
    typeof flags.baseBytecode === "string" ? flags.baseBytecode : "auto";
  if (value !== "auto" && value !== "off") {
    return {
      error: "--base-bytecode must be one of auto or off",
      ok: false,
      showHelp: true,
    };
  }

  return value;
}

/**
 * The platform of a release command. Required only when nothing else can
 * supply it: a deployment reached through its app takes the app's platform at
 * execution, where a bare `--deployment-id` has no app to ask.
 */
function parseReleasePlatform(
  flags: Record<string, FlagValue>,
  appCanSupply: boolean,
): "android" | "ios" | undefined | ParseCliError {
  if (flags.platform === undefined) {
    return appCanSupply ? undefined : missingDeploymentIdPlatformError();
  }

  const platform = ensureString(flags, "platform", "platform");
  if (isParseError(platform)) {
    return platform;
  }

  if (platform !== "ios" && platform !== "android") {
    return {
      error: "--platform must be either ios or android",
      ok: false,
      showHelp: true,
    };
  }

  return platform;
}

/**
 * A bare `--deployment-id` leads to no app, so the platform has to be named,
 * or the app has to be, for its recorded platform to be used.
 */
function missingDeploymentIdPlatformError(): ParseCliError {
  return {
    error:
      "Missing required flag --platform: with --deployment-id, pass --platform ios|android, or name the app with --app or --app-id (and --deployment) to use the platform it records",
    missing: ["platform"],
    ok: false,
    showHelp: true,
  };
}

/** `--platform` on the command line, rather than from project config. */
function platformSourceOf(args: string[]): "config" | "flag" {
  return args.some((arg) => arg === "--platform" || arg.startsWith("--platform="))
    ? "flag"
    : "config";
}

export function parseReleaseReact(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseReactSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const baseBytecode = parseBaseBytecode(parsedFlags.flags);
  if (isParseError(baseBytecode)) {
    return baseBytecode;
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  const platform = parseReleasePlatform(
    parsedFlags.flags,
    deployment.deploymentId === undefined,
  );
  if (isParseError(platform)) {
    return platform;
  }

  const bundler =
    typeof parsedFlags.flags.bundler === "string"
      ? parsedFlags.flags.bundler
      : "auto";
  if (bundler.trim().length === 0) {
    return {
      error: "Missing required flag --bundler",
      missing: ["bundler"],
      ok: false,
      showHelp: true,
    };
  }

  if (bundler !== "auto" && bundler !== "metro" && bundler !== "expo") {
    return {
      error: "--bundler must be one of auto, metro, or expo",
      ok: false,
      showHelp: true,
    };
  }

  const entryFile =
    typeof parsedFlags.flags.entryFile === "string"
      ? ensureNonBlankString(parsedFlags.flags, "entryFile", "entry-file")
      : undefined;
  if (isParseError(entryFile)) {
    return entryFile;
  }

  const hermes =
    typeof parsedFlags.flags.hermes === "string"
      ? parsedFlags.flags.hermes
      : "auto";
  if (hermes !== "auto" && hermes !== "true" && hermes !== "false") {
    return {
      error: "--hermes must be one of auto, true, or false",
      ok: false,
      showHelp: true,
    };
  }
  if (
    bundler === "expo" &&
    typeof parsedFlags.flags.hermes === "string" &&
    hermes !== "auto"
  ) {
    return {
      error:
        "--hermes true|false is only supported with --bundler metro; Expo uses Expo config jsEngine",
      ok: false,
      showHelp: true,
    };
  }

  const extraHermesFlags = Array.isArray(parsedFlags.flags.extraHermesFlag)
    ? parsedFlags.flags.extraHermesFlag
    : [];
  if (bundler === "expo" && extraHermesFlags.length > 0) {
    return {
      error: "--extra-hermes-flag is only supported with --bundler metro",
      ok: false,
      showHelp: true,
    };
  }

  const bundlerArgs = Array.isArray(parsedFlags.flags.bundlerArgs)
    ? parsedFlags.flags.bundlerArgs
    : [];

  const projectRoot =
    typeof parsedFlags.flags.projectRoot === "string"
      ? ensureNonBlankString(parsedFlags.flags, "projectRoot", "project-root")
      : ".";
  if (isParseError(projectRoot)) {
    return projectRoot;
  }

  const targetBinaryVersion =
    typeof parsedFlags.flags.targetBinaryVersion === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "targetBinaryVersion",
          "target-binary-version",
        )
      : undefined;
  if (isParseError(targetBinaryVersion)) {
    return targetBinaryVersion;
  }

  const plistFile =
    typeof parsedFlags.flags.plistFile === "string"
      ? ensureNonBlankString(parsedFlags.flags, "plistFile", "plist-file")
      : undefined;
  if (isParseError(plistFile)) {
    return plistFile;
  }

  const plistFilePrefix =
    typeof parsedFlags.flags.plistFilePrefix === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "plistFilePrefix",
          "plist-file-prefix",
        )
      : undefined;
  if (isParseError(plistFilePrefix)) {
    return plistFilePrefix;
  }

  const gradleFile =
    typeof parsedFlags.flags.gradleFile === "string"
      ? ensureNonBlankString(parsedFlags.flags, "gradleFile", "gradle-file")
      : undefined;
  if (isParseError(gradleFile)) {
    return gradleFile;
  }

  const xcodeProjectFile =
    typeof parsedFlags.flags.xcodeProjectFile === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "xcodeProjectFile",
          "xcode-project-file",
        )
      : undefined;
  if (isParseError(xcodeProjectFile)) {
    return xcodeProjectFile;
  }

  const xcodeTargetName =
    typeof parsedFlags.flags.xcodeTargetName === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "xcodeTargetName",
          "xcode-target-name",
        )
      : undefined;
  if (isParseError(xcodeTargetName)) {
    return xcodeTargetName;
  }

  const buildConfigurationName =
    typeof parsedFlags.flags.buildConfigurationName === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "buildConfigurationName",
          "build-configuration-name",
        )
      : undefined;
  if (isParseError(buildConfigurationName)) {
    return buildConfigurationName;
  }

  const sourcemapOutputPath =
    typeof parsedFlags.flags.sourcemapOutput === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "sourcemapOutput",
          "sourcemap-output",
        )
      : undefined;
  if (isParseError(sourcemapOutputPath)) {
    return sourcemapOutputPath;
  }

  const rolloutPercentage = parseRolloutPercentage(parsedFlags.flags);
  if (isParseError(rolloutPercentage)) {
    return rolloutPercentage;
  }

  const privateKeyPath =
    typeof parsedFlags.flags.privateKeyPath === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "privateKeyPath",
          "private-key-path",
        )
      : undefined;
  if (isParseError(privateKeyPath)) {
    return privateKeyPath;
  }

  return {
    command: {
      ...(parsedFlags.flags.allowFingerprintMismatch === true
        ? { allowFingerprintMismatch: true }
        : {}),
      ...(bundlerArgs.length > 0 ? { bundlerArgs } : {}),
      ...(buildConfigurationName !== undefined
        ? { buildConfigurationName }
        : {}),
      baseBytecode,
      bundler,
      deployment,
      disabled: parsedFlags.flags.disabled === true,
      dryRun: parsedFlags.flags.dryRun === true,
      ...(entryFile !== undefined ? { entryFile } : {}),
      extraHermesFlags,
      ...(gradleFile !== undefined ? { gradleFile } : {}),
      hermes,
      isMandatory: parsedFlags.flags.mandatory === true,
      kind: "release-react",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      noDuplicateReleaseError:
        parsedFlags.flags.noDuplicateReleaseError === true,
      ...(platform !== undefined
        ? { platform, platformSource: platformSourceOf(args) }
        : {}),
      ...(plistFile !== undefined ? { plistFile } : {}),
      ...(plistFilePrefix !== undefined ? { plistFilePrefix } : {}),
      projectRoot,
      releaseNotes:
        readReleaseNotes(parsedFlags.flags),
      rolloutPercentage,
      serverUrl,
      ...(privateKeyPath !== undefined ? { privateKeyPath } : {}),
      sourcemapOutputPath,
      ...(targetBinaryVersion !== undefined ? { targetBinaryVersion } : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(xcodeProjectFile !== undefined ? { xcodeProjectFile } : {}),
      ...(xcodeTargetName !== undefined ? { xcodeTargetName } : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseBundle(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, bundleSchema, defaults);

  if (!parsedFlags.ok) {
    return { error: parsedFlags.error, ok: false, showHelp: true };
  }

  const baseBytecode = parseBaseBytecode(parsedFlags.flags);
  if (isParseError(baseBytecode)) {
    return baseBytecode;
  }

  const platform = ensureString(parsedFlags.flags, "platform", "platform");
  if (isParseError(platform)) {
    return platform;
  }
  if (platform !== "ios" && platform !== "android") {
    return {
      error: "--platform must be either ios or android",
      ok: false,
      showHelp: true,
    };
  }

  const bundler =
    typeof parsedFlags.flags.bundler === "string"
      ? parsedFlags.flags.bundler
      : "auto";
  if (bundler !== "auto" && bundler !== "metro" && bundler !== "expo") {
    return {
      error: "--bundler must be one of auto, metro, or expo",
      ok: false,
      showHelp: true,
    };
  }

  const entryFile =
    typeof parsedFlags.flags.entryFile === "string"
      ? ensureNonBlankString(parsedFlags.flags, "entryFile", "entry-file")
      : undefined;
  if (isParseError(entryFile)) {
    return entryFile;
  }

  const hermes =
    typeof parsedFlags.flags.hermes === "string"
      ? parsedFlags.flags.hermes
      : "auto";
  if (hermes !== "auto" && hermes !== "true" && hermes !== "false") {
    return {
      error: "--hermes must be one of auto, true, or false",
      ok: false,
      showHelp: true,
    };
  }
  if (
    bundler === "expo" &&
    typeof parsedFlags.flags.hermes === "string" &&
    hermes !== "auto"
  ) {
    return {
      error:
        "--hermes true|false is only supported with --bundler metro; Expo uses Expo config jsEngine",
      ok: false,
      showHelp: true,
    };
  }

  const extraHermesFlags = Array.isArray(parsedFlags.flags.extraHermesFlag)
    ? parsedFlags.flags.extraHermesFlag
    : [];
  if (bundler === "expo" && extraHermesFlags.length > 0) {
    return {
      error: "--extra-hermes-flag is only supported with --bundler metro",
      ok: false,
      showHelp: true,
    };
  }

  const bundlerArgs = Array.isArray(parsedFlags.flags.bundlerArgs)
    ? parsedFlags.flags.bundlerArgs
    : [];

  const projectRoot =
    typeof parsedFlags.flags.projectRoot === "string"
      ? ensureNonBlankString(parsedFlags.flags, "projectRoot", "project-root")
      : ".";
  if (isParseError(projectRoot)) {
    return projectRoot;
  }

  const targetBinaryVersion =
    typeof parsedFlags.flags.targetBinaryVersion === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "targetBinaryVersion",
          "target-binary-version",
        )
      : undefined;
  if (isParseError(targetBinaryVersion)) {
    return targetBinaryVersion;
  }

  const plistFile =
    typeof parsedFlags.flags.plistFile === "string"
      ? ensureNonBlankString(parsedFlags.flags, "plistFile", "plist-file")
      : undefined;
  if (isParseError(plistFile)) {
    return plistFile;
  }

  const plistFilePrefix =
    typeof parsedFlags.flags.plistFilePrefix === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "plistFilePrefix",
          "plist-file-prefix",
        )
      : undefined;
  if (isParseError(plistFilePrefix)) {
    return plistFilePrefix;
  }

  const gradleFile =
    typeof parsedFlags.flags.gradleFile === "string"
      ? ensureNonBlankString(parsedFlags.flags, "gradleFile", "gradle-file")
      : undefined;
  if (isParseError(gradleFile)) {
    return gradleFile;
  }

  const xcodeProjectFile =
    typeof parsedFlags.flags.xcodeProjectFile === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "xcodeProjectFile",
          "xcode-project-file",
        )
      : undefined;
  if (isParseError(xcodeProjectFile)) {
    return xcodeProjectFile;
  }

  const xcodeTargetName =
    typeof parsedFlags.flags.xcodeTargetName === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "xcodeTargetName",
          "xcode-target-name",
        )
      : undefined;
  if (isParseError(xcodeTargetName)) {
    return xcodeTargetName;
  }

  const buildConfigurationName =
    typeof parsedFlags.flags.buildConfigurationName === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "buildConfigurationName",
          "build-configuration-name",
        )
      : undefined;
  if (isParseError(buildConfigurationName)) {
    return buildConfigurationName;
  }

  const sourcemapOutputPath =
    typeof parsedFlags.flags.sourcemapOutput === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "sourcemapOutput",
          "sourcemap-output",
        )
      : undefined;
  if (isParseError(sourcemapOutputPath)) {
    return sourcemapOutputPath;
  }

  const outputPath =
    typeof parsedFlags.flags.output === "string"
      ? ensureNonBlankString(parsedFlags.flags, "output", "output")
      : undefined;
  if (isParseError(outputPath)) {
    return outputPath;
  }

  const rolloutPercentage = parseRolloutPercentage(parsedFlags.flags);
  if (isParseError(rolloutPercentage)) {
    return rolloutPercentage;
  }

  const privateKeyPath =
    typeof parsedFlags.flags.privateKeyPath === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "privateKeyPath",
          "private-key-path",
        )
      : undefined;
  if (isParseError(privateKeyPath)) {
    return privateKeyPath;
  }

  return {
    command: {
      ...(bundlerArgs.length > 0 ? { bundlerArgs } : {}),
      ...(buildConfigurationName !== undefined
        ? { buildConfigurationName }
        : {}),
      baseBytecode,
      bundler,
      disabled: parsedFlags.flags.disabled === true,
      ...(entryFile !== undefined ? { entryFile } : {}),
      extraHermesFlags,
      ...(gradleFile !== undefined ? { gradleFile } : {}),
      hermes,
      isMandatory: parsedFlags.flags.mandatory === true,
      kind: "bundle",
      noDuplicateReleaseError:
        parsedFlags.flags.noDuplicateReleaseError === true,
      ...(outputPath !== undefined ? { outputPath } : {}),
      platform,
      ...(plistFile !== undefined ? { plistFile } : {}),
      ...(plistFilePrefix !== undefined ? { plistFilePrefix } : {}),
      ...(privateKeyPath !== undefined ? { privateKeyPath } : {}),
      projectRoot,
      releaseNotes:
        readReleaseNotes(parsedFlags.flags),
      rolloutPercentage: rolloutPercentage ?? 100,
      ...(sourcemapOutputPath !== undefined ? { sourcemapOutputPath } : {}),
      ...(targetBinaryVersion !== undefined ? { targetBinaryVersion } : {}),
      ...(xcodeProjectFile !== undefined ? { xcodeProjectFile } : {}),
      ...(xcodeTargetName !== undefined ? { xcodeTargetName } : {}),
    },
    ok: true,
  };
}

export function parseReleaseShow(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseShowSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const release = parseReleaseSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(release)) {
    return release;
  }

  return {
    command: {
      kind: "release-show",
      release,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseReleaseInspect(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseInspectSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const release = parseReleaseSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(release)) {
    return release;
  }

  if (isParseError(format)) {
    return format;
  }

  const timeoutSeconds =
    typeof parsedFlags.flags.timeoutSeconds === "number"
      ? parsedFlags.flags.timeoutSeconds
      : typeof parsedFlags.flags.timeout === "number"
        ? parsedFlags.flags.timeout
        : 300;

  if (timeoutSeconds <= 0) {
    return {
      error: "--timeout must be a positive integer",
      ok: false,
      showHelp: true,
    };
  }

  return {
    command: {
      ...(format !== undefined ? { format } : {}),
      kind: "release-inspect",
      release,
      serverUrl,
      timeoutSeconds,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      wait: parsedFlags.flags.wait === true,
    },
    ok: true,
  };
}

export function parseReleaseList(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseListSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  if (isParseError(format)) {
    return format;
  }

  const pagination = parsePagination(parsedFlags.flags);

  if (isParseError(pagination)) {
    return pagination;
  }

  const include =
    typeof parsedFlags.flags.include === "string"
      ? parsedFlags.flags.include
      : undefined;

  if (include !== undefined && include !== "metrics") {
    return {
      error: "--include must be metrics when provided",
      ok: false,
      showHelp: true,
    };
  }

  const binaryVersionFilter = parseBinaryVersionFilter(parsedFlags.flags);

  if (isParseError(binaryVersionFilter)) {
    return binaryVersionFilter;
  }

  return {
    command: {
      ...binaryVersionFilter,
      deployment,
      ...(format !== undefined ? { format } : {}),
      ...(include === "metrics" ? { includeMetrics: true } : {}),
      kind: "release-list",
      ...pagination,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseDeploymentMetrics(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentMetricsSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  if (isParseError(format)) {
    return format;
  }

  const pagination = parsePagination(parsedFlags.flags);

  if (isParseError(pagination)) {
    return pagination;
  }

  return {
    command: {
      deployment,
      ...(format !== undefined ? { format } : {}),
      kind: "deployment-metrics",
      ...pagination,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseDeploymentMonthlyActiveDevices(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentMonthlyActiveDevicesSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      deployment,
      ...(format !== undefined ? { format } : {}),
      kind: "deployment-monthly-active-devices",
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseDeploymentTimeseries(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentTimeseriesSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  if (isParseError(format)) {
    return format;
  }

  const range = parseTimeseriesRange(parsedFlags.flags);

  if (isParseError(range)) {
    return range;
  }

  const binaryVersionFilter = parseBinaryVersionFilter(parsedFlags.flags);

  if (isParseError(binaryVersionFilter)) {
    return binaryVersionFilter;
  }

  const seriesLimit = parsedFlags.flags.seriesLimit;

  if (typeof seriesLimit === "number" && seriesLimit < 1) {
    return {
      error: "--series-limit must be an integer greater than or equal to 1",
      ok: false,
      showHelp: true,
    };
  }

  return {
    command: {
      ...binaryVersionFilter,
      deployment,
      ...(format !== undefined ? { format } : {}),
      kind: "deployment-timeseries",
      ...range,
      ...(typeof seriesLimit === "number" ? { seriesLimit } : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

/**
 * Reads `--range` or `--from`/`--to`, which are mutually exclusive. `--from`
 * and `--to` may each be given alone (the server defaults the other); neither
 * may be blank, and whether they parse as datetimes stays a server decision.
 */
function parseTimeseriesRange(
  flags: Record<string, FlagValue>,
): { from?: string; range?: TimeseriesRange; to?: string } | ParseCliError {
  const range = readStringFlag(flags, "range");
  const from = readStringFlag(flags, "from");
  const to = readStringFlag(flags, "to");

  for (const [value, label] of [
    [from, "from"],
    [to, "to"],
  ] as const) {
    if (value !== undefined && value.trim().length === 0) {
      return {
        error: `--${label} must not be empty`,
        ok: false,
        showHelp: true,
      };
    }
  }

  if (range === undefined) {
    return {
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
    };
  }

  if (from !== undefined || to !== undefined) {
    return {
      error: "--range cannot be combined with --from or --to",
      ok: false,
      showHelp: true,
    };
  }

  const preset = TIMESERIES_RANGES.find((candidate) => candidate === range);

  if (preset === undefined) {
    return {
      error: `--range must be one of ${TIMESERIES_RANGES.join(", ")}`,
      ok: false,
      showHelp: true,
    };
  }

  return { range: preset };
}

export function parseDeploymentFailures(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentFailuresSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);
  const bucket = parseFailureBucketFlags(parsedFlags.flags, "deployment");
  const error = firstParseError(serverUrl, deployment, format, bucket);
  if (error !== undefined) {
    return error;
  }

  return {
    command: {
      ...(bucket as FailureBucketFlags),
      deployment: deployment as DeploymentSelector,
      ...(format !== undefined ? { format: format as OutputFormat } : {}),
      kind: "deployment-failures",
      serverUrl: serverUrl as string,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseDeploymentFailureEvents(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentFailureEventsSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);
  const events = parseFailureEventsFlags(parsedFlags.flags, "deployment");
  const error = firstParseError(serverUrl, deployment, format, events);
  if (error !== undefined) {
    return error;
  }

  return {
    command: {
      ...(events as FailureEventsFlags),
      deployment: deployment as DeploymentSelector,
      ...(format !== undefined ? { format: format as OutputFormat } : {}),
      kind: "deployment-failure-events",
      serverUrl: serverUrl as string,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseReleaseFailures(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseFailuresSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const release = parseReleaseSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);
  const bucket = parseFailureBucketFlags(parsedFlags.flags, "release");
  const error = firstParseError(serverUrl, release, format, bucket);
  if (error !== undefined) {
    return error;
  }

  return {
    command: {
      ...(bucket as FailureBucketFlags),
      ...(format !== undefined ? { format: format as OutputFormat } : {}),
      kind: "release-failures",
      release: release as ReleaseSelector,
      serverUrl: serverUrl as string,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseReleaseFailureEvents(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseFailureEventsSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const release = parseReleaseSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);
  const events = parseFailureEventsFlags(parsedFlags.flags, "release");
  const error = firstParseError(serverUrl, release, format, events);
  if (error !== undefined) {
    return error;
  }

  return {
    command: {
      ...(events as FailureEventsFlags),
      ...(format !== undefined ? { format: format as OutputFormat } : {}),
      kind: "release-failure-events",
      release: release as ReleaseSelector,
      serverUrl: serverUrl as string,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

/**
 * Reads the flags of failureBucketSchema. `--reason` is required; the
 * reasons themselves are the `failure_reasons` keys of the scope's metrics
 * command, which the error names. `--code` and `--no-code` are mutually
 * exclusive, and no value may be blank: a blank `--code` must not quietly
 * become the no-code bucket.
 */
function parseFailureBucketFlags(
  flags: Record<string, FlagValue>,
  scope: "deployment" | "release",
): FailureBucketFlags | ParseCliError {
  const reason = readStringFlag(flags, "reason");
  const code = readStringFlag(flags, "code");
  const noCode = flags.noCode === true;

  for (const [value, label] of [
    [reason, "reason"],
    [code, "code"],
  ] as const) {
    if (value !== undefined && value.trim().length === 0) {
      return {
        error: `--${label} must not be empty`,
        ok: false,
        showHelp: true,
      };
    }
  }

  if (code !== undefined && noCode) {
    return {
      error: "--code cannot be combined with --no-code",
      ok: false,
      showHelp: true,
    };
  }

  if (reason === undefined) {
    return {
      error: `Missing required flag --reason. Take a reason from failure_reasons in \`cmpatch ${scope} metrics --format json\`.`,
      missing: ["reason"],
      ok: false,
      showHelp: true,
    };
  }

  return {
    ...(code !== undefined
      ? { codeBucket: { code, kind: "code" as const } }
      : noCode
        ? { codeBucket: { kind: "no-code" as const } }
        : {}),
    reason,
  };
}

/**
 * Reads failureBucketSchema plus failureEventsPageSchema. Events always
 * belong to one code bucket, so `--code` or `--no-code` is required. A blank
 * `--cursor` is rejected rather than sent, since the server would restart the
 * feed at the newest event; the cursor is otherwise opaque and passed as is.
 */
function parseFailureEventsFlags(
  flags: Record<string, FlagValue>,
  scope: "deployment" | "release",
): FailureEventsFlags | ParseCliError {
  const bucket = parseFailureBucketFlags(flags, scope);

  const cursor = readStringFlag(flags, "cursor");
  const cursorError: ParseCliError | undefined =
    cursor !== undefined && cursor.trim().length === 0
      ? {
          error: "--cursor must not be empty",
          ok: false,
          showHelp: true,
        }
      : undefined;

  const limit = flags.limit;
  const limitError: ParseCliError | undefined =
    typeof limit === "number" && limit < 1
      ? {
          error: "--limit must be an integer greater than or equal to 1",
          ok: false,
          showHelp: true,
        }
      : undefined;

  const missingCodeError: ParseCliError | undefined =
    !isParseError(bucket) && bucket.codeBucket === undefined
      ? {
          error: "Missing required flag --code or --no-code",
          missing: ["code"],
          ok: false,
          showHelp: true,
        }
      : undefined;

  const error = firstParseError(bucket, cursorError, limitError, missingCodeError);
  if (error !== undefined) {
    return error;
  }

  const resolvedBucket = bucket as FailureBucketFlags;
  return {
    codeBucket: resolvedBucket.codeBucket!,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(typeof limit === "number" ? { limit } : {}),
    reason: resolvedBucket.reason,
  };
}

export function parseReleaseMetrics(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseMetricsSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const release = parseReleaseSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(release)) {
    return release;
  }

  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      ...(format !== undefined ? { format } : {}),
      kind: "release-metrics",
      release,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseReleasePatch(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releasePatchSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  if (
    parsedFlags.flags.mandatory === true &&
    parsedFlags.flags.notMandatory === true
  ) {
    return {
      error: "--mandatory and --not-mandatory cannot be combined",
      ok: false,
      showHelp: true,
    };
  }

  const rolloutPercentage = parseRolloutPercentage(parsedFlags.flags);
  if (isParseError(rolloutPercentage)) {
    return rolloutPercentage;
  }

  const status =
    typeof parsedFlags.flags.status === "string"
      ? parsedFlags.flags.status
      : undefined;

  if (status !== undefined && status !== "disabled" && status !== "published") {
    return {
      error: "--status must be either disabled or published",
      ok: false,
      showHelp: true,
    };
  }

  const patch: ReleasePatchCommand["patch"] = {};

  const releaseNotes = readReleaseNotes(parsedFlags.flags);
  if (releaseNotes !== undefined) {
    patch.release_notes = releaseNotes;
  }

  if (typeof rolloutPercentage === "number") {
    patch.rollout_percentage = rolloutPercentage;
  }

  if (parsedFlags.flags.mandatory === true) {
    patch.is_mandatory = true;
  }

  if (parsedFlags.flags.notMandatory === true) {
    patch.is_mandatory = false;
  }

  if (typeof parsedFlags.flags.targetBinaryVersion === "string") {
    patch.target_binary_version = parsedFlags.flags.targetBinaryVersion;
  }

  if (status !== undefined) {
    if (Object.keys(patch).length > 0) {
      return {
        error: "--status cannot be combined with other patch flags",
        ok: false,
        showHelp: true,
      };
    }

    patch.status = status;
  }

  // Fail fast before selector checks so interactive runs never walk through
  // app/deployment/release pickers only to fail with no change to apply.
  if (Object.keys(patch).length === 0) {
    return {
      error:
        "Specify at least one field to change: --release-notes, --rollout-percentage, --mandatory|--not-mandatory, --target-binary-version, or --status",
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const release = parseReleaseSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(release)) {
    return release;
  }

  return {
    command: {
      kind: "release-patch",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      patch,
      release,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseReleaseStatus(
  args: string[],
  status: "disabled" | "published" | "pause-rollout" | "resume-rollout",
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseStatusSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const release = parseReleaseSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(release)) {
    return release;
  }

  return {
    command: {
      commandLabel:
        status === "disabled" ? "release disable" : status === "published" ? "release enable" : status === "pause-rollout" ? "release pause-rollout" : "release resume-rollout",
      kind: "release-patch",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      patch: status === "disabled" || status === "published" ? { status } : { paused: status === "pause-rollout" },
      release,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseReleasePromote(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releasePromoteSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const app = parsePromoteAppSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(app)) {
    return app;
  }

  const sourceRelease = parsePromoteSourceReleaseSelector(
    parsedFlags.flags,
    app,
  );
  const destinationDeployment = parsePromoteDestinationDeploymentSelector(
    parsedFlags.flags,
    app,
  );

  if (isParseError(sourceRelease)) {
    return sourceRelease;
  }

  if (isParseError(destinationDeployment)) {
    return destinationDeployment;
  }

  if (
    parsedFlags.flags.mandatory === true &&
    parsedFlags.flags.notMandatory === true
  ) {
    return {
      error: "--mandatory and --not-mandatory cannot be combined",
      ok: false,
      showHelp: true,
    };
  }

  const rolloutPercentage = parseRolloutPercentage(parsedFlags.flags);
  if (isParseError(rolloutPercentage)) {
    return rolloutPercentage;
  }

  const targetBinaryVersion =
    typeof parsedFlags.flags.targetBinaryVersion === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "targetBinaryVersion",
          "target-binary-version",
        )
      : undefined;
  if (isParseError(targetBinaryVersion)) {
    return targetBinaryVersion;
  }

  return {
    command: {
      destinationDeployment,
      disabled: parsedFlags.flags.disabled === true,
      ...(parsedFlags.flags.mandatory === true
        ? { isMandatory: true }
        : {}),
      ...(parsedFlags.flags.notMandatory === true
        ? { isMandatory: false }
        : {}),
      kind: "release-promote",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      noDuplicateReleaseError:
        parsedFlags.flags.noDuplicateReleaseError === true,
      releaseNotes:
        readReleaseNotes(parsedFlags.flags),
      rolloutPercentage,
      serverUrl,
      sourceRelease,
      ...(targetBinaryVersion !== undefined ? { targetBinaryVersion } : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

type PromoteAppSelector =
  | { appId: string; appName?: never }
  | { appId?: never; appName: string }
  | undefined;

function parsePromoteAppSelector(
  flags: Record<string, FlagValue>,
): PromoteAppSelector | ParseCliError {
  const appId = typeof flags.appId === "string" ? flags.appId : undefined;
  const appName = typeof flags.app === "string" ? flags.app : undefined;
  const blankSelectorError =
    emptyStringFlagError(appId, "app-id") ??
    emptyStringFlagError(appName, "app");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (appId !== undefined && appName !== undefined) {
    return {
      error: "--app-id cannot be combined with --app",
      ok: false,
      showHelp: true,
    };
  }

  if (appId !== undefined && typeof flags.team === "string") {
    return {
      error: "--app-id cannot be combined with --team",
      ok: false,
      showHelp: true,
    };
  }

  if (appId !== undefined && typeof flags.teamId === "string") {
    return {
      error: "--app-id cannot be combined with --team-id",
      ok: false,
      showHelp: true,
    };
  }

  if (typeof flags.teamId === "string" && typeof flags.team === "string") {
    return {
      error: "--team-id cannot be combined with --team",
      ok: false,
      showHelp: true,
    };
  }

  if (appId !== undefined) {
    return { appId };
  }

  return appName !== undefined ? { appName } : undefined;
}

function parsePromoteSourceReleaseSelector(
  flags: Record<string, FlagValue>,
  app: PromoteAppSelector,
): ReleaseSelector | ParseCliError {
  const releaseId =
    typeof flags.releaseId === "string" ? flags.releaseId : undefined;
  const sourceDeploymentId =
    typeof flags.sourceDeploymentId === "string"
      ? flags.sourceDeploymentId
      : undefined;
  const teamId = typeof flags.teamId === "string" ? flags.teamId : undefined;
  const teamName = typeof flags.team === "string" ? flags.team : undefined;
  const sourceDeploymentName =
    typeof flags.sourceDeployment === "string"
      ? flags.sourceDeployment
      : undefined;
  const releaseLabel =
    typeof flags.label === "string" ? flags.label : undefined;
  const blankSelectorError =
    emptyStringFlagError(releaseId, "release-id") ??
    emptyStringFlagError(sourceDeploymentId, "source-deployment-id") ??
    emptyStringFlagError(teamId, "team-id") ??
    emptyStringFlagError(teamName, "team") ??
    emptyStringFlagError(sourceDeploymentName, "source-deployment") ??
    emptyStringFlagError(releaseLabel, "label");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (
    releaseId !== undefined &&
    (sourceDeploymentId !== undefined ||
      sourceDeploymentName !== undefined ||
      releaseLabel !== undefined)
  ) {
    return {
      error:
        "--release-id cannot be combined with --source-deployment-id, --source-deployment, or --label",
      ok: false,
      showHelp: true,
    };
  }

  if (releaseId !== undefined) {
    return { releaseId };
  }

  if (
    sourceDeploymentId !== undefined &&
    sourceDeploymentName !== undefined
  ) {
    return {
      error: "--source-deployment-id cannot be combined with --source-deployment",
      ok: false,
      showHelp: true,
    };
  }

  if (sourceDeploymentId !== undefined) {
    if (releaseLabel === undefined) {
      return {
        error: "Missing required flag --label",
        missing: ["label"],
        ok: false,
        showHelp: true,
      };
    }

    return {
      deployment: { deploymentId: sourceDeploymentId },
      releaseLabel,
    };
  }

  const nameFlagCount = [app, sourceDeploymentName].filter(
    (value) => value !== undefined,
  ).length;

  if (nameFlagCount === 1) {
    return {
      error:
        app === undefined
          ? "--app or --app-id must be provided with --source-deployment"
          : "--source-deployment must be provided with --app or --app-id",
      missing:
        app === undefined ? ["app" as const] : ["sourceDeployment" as const],
      ok: false,
      showHelp: true,
    };
  }

  if (app !== undefined && sourceDeploymentName !== undefined) {
    if (releaseLabel === undefined) {
      return {
        error: "Missing required flag --label",
        missing: ["label"],
        ok: false,
        showHelp: true,
      };
    }

    return {
      deployment:
        app.appId !== undefined
          ? { appId: app.appId, deploymentName: sourceDeploymentName }
          : teamId !== undefined
            ? {
                appName: app.appName,
                deploymentName: sourceDeploymentName,
                teamId,
              }
            : teamName !== undefined
              ? {
                  appName: app.appName,
                  deploymentName: sourceDeploymentName,
                  teamName,
                }
              : {
                  appName: app.appName,
                  deploymentName: sourceDeploymentName,
                },
      releaseLabel,
    };
  }

  return {
    error:
      "Missing required flag --release-id or --source-deployment-id/--label or (--app-id or --app)/--source-deployment/--label",
    missing: ["app", "sourceDeployment", "label"],
    ok: false,
    showHelp: true,
  };
}

function parsePromoteDestinationDeploymentSelector(
  flags: Record<string, FlagValue>,
  app: PromoteAppSelector,
): DeploymentSelector | ParseCliError {
  const destDeploymentId =
    typeof flags.destDeploymentId === "string"
      ? flags.destDeploymentId
      : undefined;
  const teamId = typeof flags.teamId === "string" ? flags.teamId : undefined;
  const teamName = typeof flags.team === "string" ? flags.team : undefined;
  const destDeploymentName =
    typeof flags.destDeployment === "string"
      ? flags.destDeployment
      : undefined;
  const blankSelectorError =
    emptyStringFlagError(destDeploymentId, "dest-deployment-id") ??
    emptyStringFlagError(teamId, "team-id") ??
    emptyStringFlagError(teamName, "team") ??
    emptyStringFlagError(destDeploymentName, "dest-deployment");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (destDeploymentId !== undefined && destDeploymentName !== undefined) {
    return {
      error: "--dest-deployment-id cannot be combined with --dest-deployment",
      ok: false,
      showHelp: true,
    };
  }

  if (destDeploymentId !== undefined) {
    return { deploymentId: destDeploymentId };
  }

  const nameFlagCount = [app, destDeploymentName].filter(
    (value) => value !== undefined,
  ).length;

  if (app !== undefined && destDeploymentName !== undefined) {
    if (app.appId !== undefined) {
      return { appId: app.appId, deploymentName: destDeploymentName };
    }

    return teamId !== undefined
      ? { appName: app.appName, deploymentName: destDeploymentName, teamId }
      : teamName !== undefined
        ? { appName: app.appName, deploymentName: destDeploymentName, teamName }
        : { appName: app.appName, deploymentName: destDeploymentName };
  }

  if (nameFlagCount > 0) {
    return {
      error:
        app === undefined
          ? "--app or --app-id must be provided with --dest-deployment"
          : "--dest-deployment must be provided with --app or --app-id",
      missing:
        app === undefined ? ["app" as const] : ["destDeployment" as const],
      ok: false,
      showHelp: true,
    };
  }

  return {
    error:
      "Missing required flag --dest-deployment-id or (--app-id or --app)/--dest-deployment",
    missing: ["app", "destDeployment"],
    ok: false,
    showHelp: true,
  };
}

export function parseReleaseCheck(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseCheckSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  const deployment = parseDeploymentSelector(parsedFlags.flags);
  if (isParseError(deployment)) {
    return deployment;
  }

  const platform = parseReleasePlatform(
    parsedFlags.flags,
    deployment.deploymentId === undefined,
  );
  if (isParseError(platform)) {
    return platform;
  }

  const targetBinaryVersion =
    typeof parsedFlags.flags.targetBinaryVersion === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "targetBinaryVersion",
          "target-binary-version",
        )
      : undefined;
  if (isParseError(targetBinaryVersion)) {
    return targetBinaryVersion;
  }

  const projectRoot =
    typeof parsedFlags.flags.projectRoot === "string"
      ? ensureNonBlankString(parsedFlags.flags, "projectRoot", "project-root")
      : undefined;
  if (isParseError(projectRoot)) {
    return projectRoot;
  }

  const privateKeyPath =
    typeof parsedFlags.flags.privateKeyPath === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "privateKeyPath",
          "private-key-path",
        )
      : undefined;
  if (isParseError(privateKeyPath)) {
    return privateKeyPath;
  }

  const plistFile =
    typeof parsedFlags.flags.plistFile === "string"
      ? ensureNonBlankString(parsedFlags.flags, "plistFile", "plist-file")
      : undefined;
  if (isParseError(plistFile)) {
    return plistFile;
  }

  const plistFilePrefix =
    typeof parsedFlags.flags.plistFilePrefix === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "plistFilePrefix",
          "plist-file-prefix",
        )
      : undefined;
  if (isParseError(plistFilePrefix)) {
    return plistFilePrefix;
  }

  const gradleFile =
    typeof parsedFlags.flags.gradleFile === "string"
      ? ensureNonBlankString(parsedFlags.flags, "gradleFile", "gradle-file")
      : undefined;
  if (isParseError(gradleFile)) {
    return gradleFile;
  }

  const xcodeProjectFile =
    typeof parsedFlags.flags.xcodeProjectFile === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "xcodeProjectFile",
          "xcode-project-file",
        )
      : undefined;
  if (isParseError(xcodeProjectFile)) {
    return xcodeProjectFile;
  }

  const xcodeTargetName =
    typeof parsedFlags.flags.xcodeTargetName === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "xcodeTargetName",
          "xcode-target-name",
        )
      : undefined;
  if (isParseError(xcodeTargetName)) {
    return xcodeTargetName;
  }

  const buildConfigurationName =
    typeof parsedFlags.flags.buildConfigurationName === "string"
      ? ensureNonBlankString(
          parsedFlags.flags,
          "buildConfigurationName",
          "build-configuration-name",
        )
      : undefined;
  if (isParseError(buildConfigurationName)) {
    return buildConfigurationName;
  }

  return {
    command: {
      ...(parsedFlags.flags.allowFingerprintMismatch === true
        ? { allowFingerprintMismatch: true }
        : {}),
      ...(buildConfigurationName !== undefined
        ? { buildConfigurationName }
        : {}),
      deployment,
      ...(gradleFile !== undefined ? { gradleFile } : {}),
      kind: "release-check",
      ...(parsedFlags.flags.nativeOnly === true ? { nativeOnly: true } : {}),
      ...(platform !== undefined
        ? { platform, platformSource: platformSourceOf(args) }
        : {}),
      ...(plistFile !== undefined ? { plistFile } : {}),
      ...(plistFilePrefix !== undefined ? { plistFilePrefix } : {}),
      ...(privateKeyPath !== undefined ? { privateKeyPath } : {}),
      ...(projectRoot !== undefined ? { projectRoot } : {}),
      serverUrl,
      ...(targetBinaryVersion !== undefined ? { targetBinaryVersion } : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(xcodeProjectFile !== undefined ? { xcodeProjectFile } : {}),
      ...(xcodeTargetName !== undefined ? { xcodeTargetName } : {}),
    },
    ok: true,
  };
}

export function parseReleaseRollback(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, releaseRollbackSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const targetReleaseLabel =
    typeof parsedFlags.flags.label === "string"
      ? ensureNonBlankString(parsedFlags.flags, "label", "label")
      : undefined;

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  if (isParseError(targetReleaseLabel)) {
    return targetReleaseLabel;
  }

  const expected =
    parsedFlags.flags.expectedTargetReleaseId === undefined
      ? undefined
      : ensureNonBlankString(
          parsedFlags.flags,
          "expectedTargetReleaseId",
          "expected-target-release-id",
        );
  if (isParseError(expected)) return expected;
  if (expected && parsedFlags.flags.dryRun)
    return { ok: false, error: "--expected-target-release-id requires execution", showHelp: true };
  const pagination = parsePagination(parsedFlags.flags);
  if (isParseError(pagination)) return pagination;
  if (
    (pagination.limit !== undefined || pagination.offset !== undefined) &&
    !parsedFlags.flags.dryRun
  ) {
    return { ok: false, error: "--limit and --offset require --dry-run", showHelp: true };
  }

  return {
    command: {
      deployment,
      kind: "release-rollback",
      ...(expected ? { expectedTargetReleaseId: expected } : {}),
      ...pagination,
      ...(parsedFlags.flags.dryRun === true ? { dryRun: true } : {}),
      ...(parsedFlags.flags.nonInteractive === true ? { nonInteractive: true } : {}),
      serverUrl,
      ...(targetReleaseLabel !== undefined ? { targetReleaseLabel } : {}),
      ...(typeof parsedFlags.flags.token === "string" ? { token: parsedFlags.flags.token } : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

/**
 * An app's `--platform`: `ios` or `android`. Where `clearable`, an empty value
 * is `null`, which clears it, as an empty `--release-notes` clears notes.
 */
function parseAppPlatformFlag(
  flags: Record<string, FlagValue>,
  clearable: boolean,
): "android" | "ios" | null | undefined | ParseCliError {
  const value = flags.platform;
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  if (trimmed === "ios" || trimmed === "android") {
    return trimmed;
  }

  if (clearable && trimmed.length === 0) {
    return null;
  }

  return {
    error: clearable
      ? '--platform must be ios or android, or "" to clear it'
      : "--platform must be either ios or android",
    ok: false,
    showHelp: true,
  };
}

export function parseAppCreate(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, appCreateSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const name = ensureNonBlankString(parsedFlags.flags, "name", "name");
  const team = parseTeamSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(name)) {
    return name;
  }

  if (isParseError(team)) {
    return team;
  }

  const platform = parseAppPlatformFlag(parsedFlags.flags, false);
  if (isParseError(platform)) {
    return platform;
  }

  return {
    command: {
      kind: "app-create",
      name,
      ...(platform !== undefined && platform !== null ? { platform } : {}),
      requireCodeSigning: parsedFlags.flags.requireCodeSigning === true,
      serverUrl,
      team,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

/**
 * The parser of a command that takes only connection flags. One definition
 * instead of a copy per command: `--server-url` (or its default), and `--token`
 * unless the route is public.
 */
function connectionOnlyParser(
  kind: ConnectionOnlyCommand["kind"],
  options: { public?: true } = {},
): CommandParser {
  return (args, defaults = {}) => {
    const parsedFlags = parseFlags(
      args,
      options.public === true ? publicConnectionSchema : connectionOnlySchema,
      defaults,
    );

    if (!parsedFlags.ok) {
      return {
        error: parsedFlags.error,
        ok: false,
        showHelp: true,
      };
    }

    const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");

    if (isParseError(serverUrl)) {
      return serverUrl;
    }

    return {
      command: {
        kind,
        serverUrl,
        ...(typeof parsedFlags.flags.token === "string"
          ? { token: parsedFlags.flags.token }
          : {}),
      } as ConnectionOnlyCommand,
      ok: true,
    };
  };
}

export const parseWhoami = connectionOnlyParser("whoami");
export const parseServerStatus = connectionOnlyParser("server-status");
export const parseServerAuth = connectionOnlyParser("server-auth", { public: true });
export const parseTeamList = connectionOnlyParser("team-list");
export const parseRoleList = connectionOnlyParser("role-list");

// A read of one team: where to connect, and which team.
function teamSelectorParser(kind: "team-access" | "team-show") {
  return (
    args: string[],
    defaults: CommandDefaultFlagValues = {},
  ): ParseCliResult => {
    const parsedFlags = parseFlags(args, teamShowSchema, defaults);

    if (!parsedFlags.ok) {
      return {
        error: parsedFlags.error,
        ok: false,
        showHelp: true,
      };
    }

    const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
    const team = parseTeamSelector(parsedFlags.flags);

    if (isParseError(serverUrl)) {
      return serverUrl;
    }

    if (isParseError(team)) {
      return team;
    }

    return {
      command: {
        kind,
        serverUrl,
        team,
        ...(typeof parsedFlags.flags.token === "string"
          ? { token: parsedFlags.flags.token }
          : {}),
      },
      ok: true,
    };
  };
}

export const parseTeamShow = teamSelectorParser("team-show");
export const parseTeamAccess = teamSelectorParser("team-access");

export function parseLogin(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, loginSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  const timeoutSeconds =
    typeof parsedFlags.flags.timeoutSeconds === "number"
      ? parsedFlags.flags.timeoutSeconds
      : undefined;
  if (timeoutSeconds !== undefined && timeoutSeconds <= 0) {
    return {
      error: "--timeout-seconds must be a positive integer",
      ok: false,
      showHelp: true,
    };
  }

  const token =
    typeof parsedFlags.flags.token === "string"
      ? parsedFlags.flags.token
      : undefined;
  if (token !== undefined && token.trim().length === 0) {
    return {
      error: "--token must not be empty",
      ok: false,
      showHelp: true,
    };
  }

  return {
    command: {
      kind: "login",
      serverUrl,
      ...(parsedFlags.flags.noBrowser === true ? { noBrowser: true } : {}),
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
      ...(token === undefined ? {} : { token }),
    },
    ok: true,
  };
}

export function parseLogout(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, logoutSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  const all = parsedFlags.flags.all === true;

  // Plain logout forgets this machine's stored credential and asks nothing:
  // there is no token to choose and nothing to confirm.
  if (!all) {
    for (const [flag, label] of [
      ["token", "--token"],
      ["yes", "--yes"],
      ["nonInteractive", "--non-interactive"],
    ] as const) {
      if (parsedFlags.flags[flag] !== undefined) {
        return {
          error: `${label} applies only to \`cmpatch logout --all\``,
          ok: false,
          showHelp: true,
        };
      }
    }
  }

  return {
    command: {
      kind: "logout",
      serverUrl,
      ...(all ? { all: true } : {}),
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseTokenCreate(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, tokenCreateSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const name = ensureNonBlankString(parsedFlags.flags, "name", "name");

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(name)) {
    return name;
  }

  const expiresInDays =
    typeof parsedFlags.flags.expiresInDays === "number"
      ? parsedFlags.flags.expiresInDays
      : undefined;

  if (
    expiresInDays !== undefined &&
    (expiresInDays <= 0 || expiresInDays > MAX_TOKEN_EXPIRATION_DAYS)
  ) {
    return {
      error:
        "--expires-in-days must be a positive integer no greater than 3650",
      ok: false,
      showHelp: true,
    };
  }

  return {
    command: {
      ...(expiresInDays === undefined ? {} : { expiresInDays }),
      kind: "token-create",
      name,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseTokenList(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, tokenListSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  return {
    command: {
      kind: "token-list",
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseTokenRevoke(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, tokenRevokeSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const apiToken = parseApiTokenSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(apiToken)) {
    return apiToken;
  }

  return {
    command: {
      apiToken,
      kind: "token-revoke",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

function parseApiTokenSelector(
  flags: Record<string, FlagValue>,
): ApiTokenSelector | ParseCliError {
  const tokenId = typeof flags.tokenId === "string" ? flags.tokenId : undefined;
  const name = typeof flags.name === "string" ? flags.name : undefined;
  const blankSelectorError =
    emptyStringFlagError(tokenId, "token-id") ??
    emptyStringFlagError(name, "name");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (tokenId !== undefined && name !== undefined) {
    return {
      error: "--token-id cannot be combined with --name",
      ok: false,
      showHelp: true,
    };
  }

  if (tokenId !== undefined) {
    return { tokenId };
  }

  if (name !== undefined) {
    return { name };
  }

  return {
    error: "Missing required flag --token-id or --name",
    missing: ["tokenId"],
    ok: false,
    showHelp: true,
  };
}

export function parseMemberList(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberListSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      kind: "member-list",
      ...(format !== undefined ? { format } : {}),
      serverUrl,
      team,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseMemberAdd(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberAddSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const roleKey = ensureNonBlankString(parsedFlags.flags, "role", "role");
  const user = parseMemberUserSelector(parsedFlags.flags);
  const app = parseMemberAppSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(roleKey)) {
    return roleKey;
  }

  if (isParseError(user)) {
    return user;
  }

  if (isParseError(app)) {
    return app;
  }

  return {
    command: {
      ...(app !== undefined ? { app } : {}),
      kind: "member-add",
      roleKey,
      serverUrl,
      team,
      user,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseMemberInvite(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberInviteSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const roleKey = ensureNonBlankString(parsedFlags.flags, "role", "role");
  const target = parseMemberInviteTarget(parsedFlags.flags);
  const app = parseMemberAppSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(roleKey)) {
    return roleKey;
  }

  if (isParseError(target)) {
    return target;
  }

  if (isParseError(app)) {
    return app;
  }

  return {
    command: {
      ...(app !== undefined ? { app } : {}),
      kind: "member-invite",
      roleKey,
      serverUrl,
      target,
      team,
      ...(typeof parsedFlags.flags.expiresInDays === "number"
        ? { expiresInDays: parsedFlags.flags.expiresInDays }
        : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseMemberProvision(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberProvisionSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const roleKey = ensureNonBlankString(parsedFlags.flags, "role", "role");
  const email = ensureNonBlankString(parsedFlags.flags, "email", "email");
  const app = parseMemberAppSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(roleKey)) {
    return roleKey;
  }

  if (isParseError(email)) {
    return email;
  }

  if (isParseError(app)) {
    return app;
  }

  return {
    command: {
      ...(app !== undefined ? { app } : {}),
      email,
      kind: "member-provision",
      roleKey,
      serverUrl,
      team,
      ...(typeof parsedFlags.flags.displayName === "string"
        ? { displayName: parsedFlags.flags.displayName }
        : {}),
      ...(typeof parsedFlags.flags.expiresInDays === "number"
        ? { expiresInDays: parsedFlags.flags.expiresInDays }
        : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(typeof parsedFlags.flags.tokenDisplayName === "string"
        ? { tokenDisplayName: parsedFlags.flags.tokenDisplayName }
        : {}),
    },
    ok: true,
  };
}

export function parseMemberRotateToken(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberRotateTokenSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const email = ensureNonBlankString(parsedFlags.flags, "email", "email");

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(email)) {
    return email;
  }

  return {
    command: {
      email,
      kind: "member-rotate-token",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      serverUrl,
      team,
      ...(typeof parsedFlags.flags.expiresInDays === "number"
        ? { expiresInDays: parsedFlags.flags.expiresInDays }
        : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(typeof parsedFlags.flags.tokenDisplayName === "string"
        ? { tokenDisplayName: parsedFlags.flags.tokenDisplayName }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseMemberInviteList(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberInviteListSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);
  const status = parseInvitationStatus(parsedFlags.flags.status);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(format)) {
    return format;
  }

  if (isParseError(status)) {
    return status;
  }

  return {
    command: {
      kind: "member-invite-list",
      ...(format !== undefined ? { format } : {}),
      serverUrl,
      team,
      ...(status !== undefined ? { status } : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseMemberInviteRevoke(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberInviteRevokeSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const invitationId = ensureNonBlankString(
    parsedFlags.flags,
    "invitationId",
    "invitation-id",
  );

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(invitationId)) {
    return invitationId;
  }

  return {
    command: {
      invitationId,
      kind: "member-invite-revoke",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseMemberRemove(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberRemoveSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const bindingId =
    typeof parsedFlags.flags.bindingId === "string"
      ? ensureNonBlankString(parsedFlags.flags, "bindingId", "binding-id")
      : undefined;

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(bindingId)) {
    return bindingId;
  }

  const selectorFlagCount = [
    parsedFlags.flags.teamId,
    parsedFlags.flags.team,
    parsedFlags.flags.userId,
    parsedFlags.flags.email,
    parsedFlags.flags.role,
    parsedFlags.flags.app,
    parsedFlags.flags.appId,
  ].filter((value) => value !== undefined).length;

  if (bindingId !== undefined) {
    if (selectorFlagCount > 0) {
      return {
        error:
          "--binding-id cannot be combined with --user-id, --email, --role, --app, or --app-id",
        ok: false,
        showHelp: true,
      };
    }

    return {
      command: {
        bindingId,
        kind: "member-remove",
        ...(parsedFlags.flags.nonInteractive === true
          ? { nonInteractive: true }
          : {}),
        serverUrl,
        ...(typeof parsedFlags.flags.token === "string"
          ? { token: parsedFlags.flags.token }
          : {}),
        ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
      },
      ok: true,
    };
  }

  const team = parseTeamSelector(parsedFlags.flags);
  const roleKey = ensureNonBlankString(parsedFlags.flags, "role", "role");
  const user = parseMemberUserSelector(parsedFlags.flags);
  const app = parseMemberAppSelector(parsedFlags.flags);

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(roleKey)) {
    return roleKey;
  }

  if (isParseError(user)) {
    return user;
  }

  if (isParseError(app)) {
    return app;
  }

  return {
    command: {
      ...(app !== undefined ? { app } : {}),
      kind: "member-remove",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      roleKey,
      serverUrl,
      team,
      user,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseMemberUpdate(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, memberUpdateSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const roleKey = ensureNonBlankString(parsedFlags.flags, "role", "role");
  const bindingId =
    typeof parsedFlags.flags.bindingId === "string"
      ? ensureNonBlankString(parsedFlags.flags, "bindingId", "binding-id")
      : undefined;

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(roleKey)) {
    return roleKey;
  }

  if (isParseError(bindingId)) {
    return bindingId;
  }

  const selectorFlagCount = [
    parsedFlags.flags.teamId,
    parsedFlags.flags.team,
    parsedFlags.flags.userId,
    parsedFlags.flags.email,
    parsedFlags.flags.fromRole,
    parsedFlags.flags.app,
    parsedFlags.flags.appId,
  ].filter((value) => value !== undefined).length;

  if (bindingId !== undefined) {
    if (selectorFlagCount > 0) {
      return {
        error:
          "--binding-id cannot be combined with --user-id, --email, --from-role, --app, or --app-id",
        ok: false,
        showHelp: true,
      };
    }

    return {
      command: {
        bindingId,
        kind: "member-update",
        ...(parsedFlags.flags.nonInteractive === true
          ? { nonInteractive: true }
          : {}),
        roleKey,
        serverUrl,
        ...(typeof parsedFlags.flags.token === "string"
          ? { token: parsedFlags.flags.token }
          : {}),
        ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
      },
      ok: true,
    };
  }

  const team = parseTeamSelector(parsedFlags.flags);
  const user = parseMemberUserSelector(parsedFlags.flags);
  const fromRoleKey =
    typeof parsedFlags.flags.fromRole === "string"
      ? ensureNonBlankString(parsedFlags.flags, "fromRole", "from-role")
      : undefined;

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(user)) {
    return user;
  }

  if (isParseError(fromRoleKey)) {
    return fromRoleKey;
  }

  const app = parseMemberAppSelector(parsedFlags.flags);

  if (isParseError(app)) {
    return app;
  }

  return {
    command: {
      ...(app !== undefined ? { app } : {}),
      kind: "member-update",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      roleKey,
      serverUrl,
      team,
      user,
      ...(fromRoleKey !== undefined ? { fromRoleKey } : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseAppList(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, appListSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(team)) {
    return team;
  }

  if (isParseError(format)) {
    return format;
  }

  const platform = parseAppPlatformFlag(parsedFlags.flags, false);
  if (isParseError(platform)) {
    return platform;
  }

  return {
    command: {
      kind: "app-list",
      ...(parsedFlags.flags.allFrameworks === true ? { allFrameworks: true } : {}),
      ...(format !== undefined ? { format } : {}),
      ...(platform !== undefined && platform !== null ? { platform } : {}),
      serverUrl,
      team,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseAppShow(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, appShowSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const app = parseAppSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(app)) {
    return app;
  }

  return {
    command: {
      app,
      kind: "app-show",
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseAppRename(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, appRenameSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const app = parseAppSelector(parsedFlags.flags);
  const name = ensureNonBlankString(parsedFlags.flags, "newName", "new-name");

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(app)) {
    return app;
  }

  if (isParseError(name)) {
    return name;
  }

  return {
    command: {
      app,
      kind: "app-rename",
      name,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseAppSetting(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, appSettingSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const app = parseAppSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(app)) {
    return app;
  }

  const platform = parseAppPlatformFlag(parsedFlags.flags, true);
  if (isParseError(platform)) {
    return platform;
  }

  return {
    command: {
      app,
      kind: "app-setting",
      ...(platform !== undefined ? { platform } : {}),
      // Absent means a read: the command shows the current settings instead.
      ...(hasFlag(parsedFlags.flags, "requireCodeSigning")
        ? { requireCodeSigning: parsedFlags.flags.requireCodeSigning === true }
        : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseDeploymentSetting(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentSettingSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  const warningThreshold = parseAutoDisableThresholdFlag(
    parsedFlags.flags,
    "autoDisableWarningThreshold",
    "--auto-disable-warning-threshold",
  );
  if (isParseError(warningThreshold)) {
    return warningThreshold;
  }

  const disableThreshold = parseAutoDisableThresholdFlag(
    parsedFlags.flags,
    "autoDisableDisableThreshold",
    "--auto-disable-disable-threshold",
  );
  if (isParseError(disableThreshold)) {
    return disableThreshold;
  }

  if (
    typeof warningThreshold === "number" &&
    typeof disableThreshold === "number" &&
    warningThreshold >= disableThreshold
  ) {
    return {
      error:
        "--auto-disable-warning-threshold must be less than --auto-disable-disable-threshold",
      ok: false,
      showHelp: true,
    };
  }

  if (
    hasFlag(parsedFlags.flags, "autoDisable") &&
    parsedFlags.flags.autoDisable === true &&
    warningThreshold === null &&
    disableThreshold === null
  ) {
    return {
      error:
        "auto-disable requires --auto-disable-warning-threshold or --auto-disable-disable-threshold when enabled",
      ok: false,
      showHelp: true,
    };
  }

  const flags = parsedFlags.flags;
  const phased: Record<string, unknown> = {};
  if (hasFlag(flags, "phasedRollout")) phased.enabled = flags.phasedRollout;
  if (typeof flags.phasedRolloutSteps === "string") {
    const steps = flags.phasedRolloutSteps.split(",").map(Number);
    if (!steps.every((step, i) => Number.isInteger(step) && step >= 1 && step <= 100 && (!i || step > steps[i - 1]!))) {
      return { error: "--phased-rollout-steps requires increasing percentages such as 10,25,50,100", ok: false, showHelp: true };
    }
    phased.steps = steps;
  }
  if (typeof flags.phasedRolloutSoak === "number") {
    if (flags.phasedRolloutSoak < 0) return { error: "--phased-rollout-soak requires nonnegative minutes", ok: false, showHelp: true };
    phased.soak_minutes = flags.phasedRolloutSoak;
  }
  if (typeof flags.phasedRolloutMinReports === "number") {
    if (flags.phasedRolloutMinReports < 1) return { error: "--phased-rollout-min-reports must be positive", ok: false, showHelp: true };
    phased.min_reports = flags.phasedRolloutMinReports;
  }
  if (typeof flags.phasedRolloutMaxCrashRollbackRate === "string") {
    const rate = Number(flags.phasedRolloutMaxCrashRollbackRate);
    if (!flags.phasedRolloutMaxCrashRollbackRate.trim() || !Number.isFinite(rate) || rate < 0 || rate > 1) {
      return { error: "--phased-rollout-max-crash-rollback-rate must be between 0 and 1", ok: false, showHelp: true };
    }
    phased.max_crash_rollback_rate = rate;
  }

  const minReports = parsedFlags.flags.autoDisableMinReports;
  if (
    hasFlag(parsedFlags.flags, "autoDisableMinReports") &&
    !(typeof minReports === "number" && Number.isInteger(minReports) && minReports >= 1)
  ) {
    return {
      error: "--auto-disable-min-reports must be an integer greater than or equal to 1",
      ok: false,
      showHelp: true,
    };
  }

  const minAge = parsedFlags.flags.autoDisableMinAge;
  if (
    hasFlag(parsedFlags.flags, "autoDisableMinAge") &&
    !(typeof minAge === "number" && Number.isInteger(minAge) && minAge >= 0)
  ) {
    return {
      error: "--auto-disable-min-age must be an integer greater than or equal to 0",
      ok: false,
      showHelp: true,
    };
  }

  const gates = parseDeploymentGateFlags(parsedFlags.flags);

  return {
    command: {
      deployment,
      kind: "deployment-setting",
      ...(Object.keys(phased).length ? { phasedRollout: phased } : {}),
      ...gates,
      ...(hasFlag(parsedFlags.flags, "autoDisable")
        ? { autoDisable: parsedFlags.flags.autoDisable === true }
        : {}),
      ...(disableThreshold !== undefined
        ? { autoDisableDisableThreshold: disableThreshold }
        : {}),
      ...(warningThreshold !== undefined
        ? { autoDisableWarningThreshold: warningThreshold }
        : {}),
      ...(typeof minReports === "number"
        ? { autoDisableMinReports: minReports }
        : {}),
      ...(typeof minAge === "number" ? { autoDisableMinAgeMinutes: minAge } : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

function parseAutoDisableThresholdFlag(
  flags: Record<string, string | number | boolean | string[]>,
  key: "autoDisableDisableThreshold" | "autoDisableWarningThreshold",
  flagName: string,
): number | null | undefined | Extract<ParseCliResult, { ok: false }> {
  if (!hasFlag(flags, key)) {
    return undefined;
  }
  const raw = flags[key];
  if (typeof raw !== "string") {
    return {
      error: `${flagName} must be a number above 0 and at most 1 (e.g. 0.5), or none`,
      ok: false,
      showHelp: true,
    };
  }
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === "none") {
    return null;
  }
  const parsed = Number(trimmed);
  if (trimmed === "" || !Number.isFinite(parsed) || !(parsed > 0 && parsed <= 1)) {
    return {
      error: `${flagName} must be a number above 0 and at most 1 (e.g. 0.5), or none`,
      ok: false,
      showHelp: true,
    };
  }
  return parsed;
}


export function parseAppRemove(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, appRemoveSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const app = parseAppSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(app)) {
    return app;
  }

  return {
    command: {
      app,
      kind: "app-remove",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseAppTransfer(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, appTransferSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const app = parseAppSelector(parsedFlags.flags);
  const destTeam = parseDestinationTeamSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(app)) {
    return app;
  }

  if (isParseError(destTeam)) {
    return destTeam;
  }

  return {
    command: {
      app,
      destTeam,
      kind: "app-transfer",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

/**
 * The team an app is transferred to. Neither flag is not a parse error: the
 * destination is then picked from the other teams at execution, where the
 * app's current team is known, or refused there when nobody can be asked.
 */
function parseDestinationTeamSelector(
  flags: Record<string, FlagValue>,
): TeamSelector | ParseCliError {
  const teamId =
    typeof flags.destTeamId === "string" ? flags.destTeamId : undefined;
  const teamName =
    typeof flags.destTeam === "string" ? flags.destTeam : undefined;
  const blankSelectorError =
    emptyStringFlagError(teamId, "dest-team-id") ??
    emptyStringFlagError(teamName, "dest-team");

  if (blankSelectorError) {
    return blankSelectorError;
  }

  if (teamId !== undefined && teamName !== undefined) {
    return {
      error: "--dest-team-id cannot be combined with --dest-team",
      ok: false,
      showHelp: true,
    };
  }

  if (teamId !== undefined) {
    return { teamId };
  }

  if (teamName !== undefined) {
    return { teamName };
  }

  return {};
}

export function parseDeploymentList(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentListSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const app = parseAppSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(app)) {
    return app;
  }

  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      app,
      kind: "deployment-list",
      ...(format !== undefined ? { format } : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseDeploymentCreate(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentCreateSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const app = parseAppSelector(parsedFlags.flags);
  const name = ensureNonBlankString(parsedFlags.flags, "name", "name");
  const gates = parseDeploymentGateFlags(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(app)) {
    return app;
  }

  if (isParseError(name)) {
    return name;
  }

  return {
    command: {
      app,
      kind: "deployment-create",
      name,
      ...gates,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseDeploymentRename(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentRenameSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);
  const name = ensureNonBlankString(parsedFlags.flags, "newName", "new-name");

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  if (isParseError(name)) {
    return name;
  }

  return {
    command: {
      deployment,
      kind: "deployment-rename",
      name,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseDeploymentRemove(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentRemoveSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  return {
    command: {
      deployment,
      kind: "deployment-remove",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseBinaryRegister(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const hasArtifactFlag = args.some(
    (arg) => arg === "--artifact" || arg.startsWith("--artifact="),
  );

  // With --artifact a stored platform default must not trigger the
  // --artifact/--platform conflict. With both --fingerprint and
  // --target-binary-version it stays: the project is not read, and the
  // platform is still checked against the app and sent.
  const effectiveDefaults: CommandDefaultFlagValues = hasArtifactFlag
    ? { ...defaults, platform: undefined }
    : defaults;

  const parsedFlags = parseFlags(args, binaryRegisterSchema, effectiveDefaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  const artifact =
    parsedFlags.flags.artifact !== undefined
      ? ensureNonBlankString(parsedFlags.flags, "artifact", "artifact")
      : undefined;
  if (artifact !== undefined && isParseError(artifact)) {
    return artifact;
  }

  if (artifact !== undefined && parsedFlags.flags.platform !== undefined) {
    return {
      error:
        "--artifact cannot be combined with --platform; the artifact supplies the platform",
      ok: false,
      showHelp: true,
    };
  }

  const rawEmbeddedBundle = parsedFlags.flags.embeddedBundle;
  const embeddedBundle =
    rawEmbeddedBundle === "on" || rawEmbeddedBundle === "off"
      ? rawEmbeddedBundle
      : undefined;
  if (rawEmbeddedBundle !== undefined && embeddedBundle === undefined) {
    return {
      error: "--embedded-bundle must be one of on or off",
      ok: false,
      showHelp: true,
    };
  }
  if (embeddedBundle === "on" && artifact === undefined) {
    return {
      error:
        "--embedded-bundle on requires --artifact; the embedded bundle is read from the store artifact",
      ok: false,
      showHelp: true,
    };
  }

  const targetBinaryVersion =
    parsedFlags.flags.targetBinaryVersion !== undefined
      ? ensureNonBlankString(
          parsedFlags.flags,
          "targetBinaryVersion",
          "target-binary-version",
        )
      : undefined;
  if (targetBinaryVersion !== undefined && isParseError(targetBinaryVersion)) {
    return targetBinaryVersion;
  }

  const fingerprint =
    parsedFlags.flags.fingerprint !== undefined
      ? ensureNonBlankString(parsedFlags.flags, "fingerprint", "fingerprint")
      : undefined;
  if (fingerprint !== undefined && isParseError(fingerprint)) {
    return fingerprint;
  }

  const needsProject =
    artifact === undefined &&
    (targetBinaryVersion === undefined || fingerprint === undefined);

  let platform: "android" | "ios" | undefined;
  if (parsedFlags.flags.platform !== undefined) {
    const rawPlatform = ensureString(parsedFlags.flags, "platform", "platform");
    if (isParseError(rawPlatform)) {
      return rawPlatform;
    }
    if (rawPlatform !== "ios" && rawPlatform !== "android") {
      return {
        error: "--platform must be either ios or android",
        ok: false,
        showHelp: true,
      };
    }
    platform = rawPlatform;
  } else if (needsProject && deployment.deploymentId !== undefined) {
    return {
      error:
        "Pass --artifact <path> to register a store build, or --platform <ios|android> to read from the project. With --deployment-id, the platform is not taken from the app: name the app with --app or --app-id (and --deployment) to use the platform it records",
      missing: ["platform"],
      ok: false,
      showHelp: true,
    };
  }

  const projectRoot =
    typeof parsedFlags.flags.projectRoot === "string"
      ? ensureNonBlankString(parsedFlags.flags, "projectRoot", "project-root")
      : ".";
  if (isParseError(projectRoot)) {
    return projectRoot;
  }

  return {
    command: {
      ...(parsedFlags.flags.allowDirty === true ? { allowDirty: true } : {}),
      ...(artifact !== undefined ? { artifact } : {}),
      deployment,
      dryRun: parsedFlags.flags.dryRun === true,
      ...(embeddedBundle !== undefined ? { embeddedBundle } : {}),
      ...(fingerprint !== undefined ? { fingerprint } : {}),
      force: parsedFlags.flags.force === true,
      kind: "binary-register",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      ...(platform !== undefined
        ? { platform, platformSource: platformSourceOf(args) }
        : {}),
      projectRoot,
      serverUrl,
      ...(targetBinaryVersion !== undefined ? { targetBinaryVersion } : {}),
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

/**
 * The deployment of `binary list` and `binary remove`. `--platform` names no
 * deployment itself: it picks which of the project's apps the stored defaults
 * come from, so here it is only checked, and an unresolved app is answered
 * with the flag that resolves it.
 */
function parseProjectDeploymentSelector(
  args: string[],
  flags: Record<string, FlagValue>,
): DeploymentSelector | ParseCliError {
  const platform = flags.platform;
  if (platform !== undefined && platform !== "ios" && platform !== "android") {
    return {
      error: "--platform must be either ios or android",
      ok: false,
      showHelp: true,
    };
  }

  // Read from the arguments: the flags also hold the defaults --platform selected.
  const explicitSelector = ["--app", "--app-id", "--deployment-id"].find((name) =>
    args.some((arg) => arg === name || arg.startsWith(`${name}=`)),
  );
  if (platform !== undefined && explicitSelector !== undefined) {
    return {
      error: `--platform cannot be combined with ${explicitSelector}; it selects this project's app for that platform`,
      ok: false,
      showHelp: true,
    };
  }

  const hasApp = typeof flags.app === "string" || typeof flags.appId === "string";
  if (typeof flags.deploymentId !== "string" && !hasApp) {
    if (platform !== undefined) {
      return {
        error: `This project has no ${platform} app configured. Run \`cmpatch init\`, or name the app with --app <name> --deployment <name>`,
        ok: false,
        showHelp: true,
      };
    }
    return {
      error:
        "Pass --platform <ios|android> to use this project's app for that platform, or name the app with --app <name> --deployment <name>",
      // A terminal can still ask for what is absent.
      missing: typeof flags.deployment === "string" ? ["app"] : ["app", "deployment"],
      ok: false,
      showHelp: true,
    };
  }

  return parseDeploymentSelector(flags);
}

export function parseBinaryList(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, binaryListSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseProjectDeploymentSelector(args, parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  const format = parseOutputFormat(parsedFlags.flags);
  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      deployment,
      ...(format !== undefined ? { format } : {}),
      kind: "binary-list",
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseBinaryRemove(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, binaryRemoveSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseProjectDeploymentSelector(args, parsedFlags.flags);
  const targetBinaryVersion = ensureNonBlankString(
    parsedFlags.flags,
    "targetBinaryVersion",
    "target-binary-version",
  );
  const previewToken = parseBinaryRemovePreviewToken(parsedFlags.flags);
  const error = firstParseError(
    serverUrl,
    deployment,
    targetBinaryVersion,
    previewToken,
  );
  if (error !== undefined) {
    return error;
  }

  return {
    command: {
      deployment: deployment as DeploymentSelector,
      dryRun: parsedFlags.flags.dryRun === true,
      kind: "binary-remove",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      ...(previewToken !== undefined ? { previewToken: previewToken as string } : {}),
      serverUrl: serverUrl as string,
      targetBinaryVersion: targetBinaryVersion as string,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

/** The token is opaque: sent exactly as given, and only on a `--yes` removal. */
function parseBinaryRemovePreviewToken(
  flags: Record<string, FlagValue>,
): string | undefined | ParseCliError {
  const value = flags.previewToken;
  if (value === undefined) {
    return undefined;
  }

  const usageError = (error: string): ParseCliError => ({
    error,
    ok: false,
    showHelp: true,
  });
  if (typeof value !== "string" || value.trim().length === 0) {
    return usageError("--preview-token must not be empty");
  }
  if (flags.dryRun === true) {
    return usageError(
      "--preview-token cannot be combined with --dry-run: the dry run prints the token; pass it with --yes on the run that removes",
    );
  }
  if (flags.yes !== true) {
    return usageError(
      "--preview-token requires --yes: without --yes the command previews and asks on the terminal itself",
    );
  }
  return value;
}

export function parseDeploymentClear(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentClearSchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return deployment;
  }

  return {
    command: {
      deployment,
      kind: "deployment-clear",
      ...(parsedFlags.flags.nonInteractive === true
        ? { nonInteractive: true }
        : {}),
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseDeploymentHistory(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, deploymentHistorySchema, defaults);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const deployment = parseDeploymentSelector(parsedFlags.flags);

  if (isParseError(serverUrl)) {
    return serverUrl;
  }

  if (isParseError(deployment)) {
    return describeDeploymentHistorySelectorError(parsedFlags.flags, deployment);
  }

  const pagination = parsePagination(parsedFlags.flags, { limit: 50 });

  if (isParseError(pagination)) {
    return pagination;
  }

  return {
    command: {
      deployment,
      includeMetrics: true,
      kind: "release-list",
      ...pagination,
      serverUrl,
      ...(typeof parsedFlags.flags.token === "string"
        ? { token: parsedFlags.flags.token }
        : {}),
    },
    ok: true,
  };
}

export function parseRawArgvCommand(
  args: string[],
  kind: "config" | "demo" | "init" | "selfhost" | "wire",
): ParseCliResult {
  const stripped = stripGlobalFormatArgs(args);

  if (!stripped.ok) {
    return {
      error: stripped.error,
      ok: false,
      showHelp: true,
    };
  }

  return { command: { argv: stripped.args, kind }, ok: true };
}

export function parseContext(args: string[]): ParseCliResult {
  const parsedFlags = parseFlags(args, contextSchema);

  if (!parsedFlags.ok) {
    return {
      error: parsedFlags.error,
      ok: false,
      showHelp: true,
    };
  }

  const projectRoot = readStringFlag(parsedFlags.flags, "projectRoot");
  if (projectRoot !== undefined && projectRoot.trim().length === 0) {
    return {
      error: "--project-root must not be empty",
      ok: false,
      showHelp: true,
    };
  }

  const remote = parsedFlags.flags.remote === true;
  const token = readStringFlag(parsedFlags.flags, "token");
  if (token !== undefined && token.trim().length === 0) {
    return {
      error: "--token must not be empty",
      ok: false,
      showHelp: true,
    };
  }

  if (token !== undefined && !remote) {
    return {
      error: "--token requires --remote",
      ok: false,
      showHelp: true,
    };
  }

  return {
    command: {
      kind: "context",
      remote,
      ...(projectRoot === undefined ? {} : { projectRoot }),
      ...(token === undefined ? {} : { token }),
    },
    ok: true,
  };
}

function stripGlobalFormatArgs(
  args: string[],
): { args: string[]; ok: true } | { error: string; ok: false } {
  const strippedArgs: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--format") {
      const rawValue = args[index + 1];
      if (rawValue === undefined || rawValue.startsWith("--")) {
        return {
          error: "Flag --format requires a value",
          ok: false,
        };
      }
      index += 1;
      continue;
    }

    if (arg.startsWith("--format=")) {
      continue;
    }

    strippedArgs.push(arg);
  }

  return { args: strippedArgs, ok: true };
}

const webhookListSchema: Record<string, FlagSchema> = {
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const webhookCreateSchema: Record<string, FlagSchema> = {
  description: STRING_FLAG,
  event: STRING_LIST_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  url: STRING_FLAG,
};

const webhookUpdateSchema: Record<string, FlagSchema> = {
  allEvents: BOOLEAN_FLAG,
  description: STRING_FLAG,
  event: STRING_LIST_FLAG,
  serverUrl: STRING_FLAG,
  status: STRING_FLAG,
  token: STRING_FLAG,
  url: STRING_FLAG,
  webhookId: STRING_FLAG,
};

const webhookIdSchema: Record<string, FlagSchema> = {
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
  webhookId: STRING_FLAG,
};

const webhookConfirmedSchema: Record<string, FlagSchema> = {
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
  webhookId: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const webhookDeliveriesSchema: Record<string, FlagSchema> = {
  format: STRING_FLAG,
  limit: INTEGER_FLAG,
  offset: INTEGER_FLAG,
  serverUrl: STRING_FLAG,
  status: STRING_FLAG,
  token: STRING_FLAG,
  webhookId: STRING_FLAG,
};

const webhookDeliverySchema: Record<string, FlagSchema> = {
  deliveryId: STRING_FLAG,
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  token: STRING_FLAG,
  webhookId: STRING_FLAG,
};

function usageParseError(error: string): ParseCliError {
  return { error, ok: false, showHelp: true };
}

function parseDeploymentGateFlags(flags: Record<string, FlagValue>): {
  protected?: boolean;
  requirePromotion?: boolean;
  requireServiceAccount?: boolean;
} {
  return {
    ...(hasFlag(flags, "protected")
      ? { protected: flags.protected === true }
      : {}),
    ...(hasFlag(flags, "requirePromotion")
      ? { requirePromotion: flags.requirePromotion === true }
      : {}),
    ...(hasFlag(flags, "requireServiceAccount")
      ? { requireServiceAccount: flags.requireServiceAccount === true }
      : {}),
  };
}

function tokenField(flags: Record<string, FlagValue>): { token?: string } {
  return typeof flags.token === "string" ? { token: flags.token } : {};
}

/**
 * `--event` may repeat and may hold a comma-separated list. Which types exist
 * is the server's to say: a server newer than this CLI may know more, so the
 * names are passed on as given and an unknown one comes back as the server's
 * `400` on `event_types`.
 */
function parseWebhookEvents(
  flags: Record<string, FlagValue>,
): string[] | ParseCliError {
  const raw = Array.isArray(flags.event) ? flags.event : [];
  const events = [
    ...new Set(
      raw
        .flatMap((value) => value.split(","))
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  ];

  // Leaving --event out means every event. Passing it empty (an unset
  // variable in a script, say) must not quietly mean the same thing.
  if (raw.length > 0 && events.length === 0) {
    return usageParseError(
      `--event needs an event type. Known: ${WEBHOOK_EVENT_TYPES.join(", ")}. Leave the flag out to receive every event.`,
    );
  }

  return events;
}

export function parseWebhookList(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, webhookListSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(team)) {
    return team;
  }
  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      ...(format !== undefined ? { format } : {}),
      kind: "webhook-list",
      serverUrl,
      team,
      ...tokenField(parsedFlags.flags),
    },
    ok: true,
  };
}

export function parseWebhookShow(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, webhookIdSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const webhookId = ensureNonBlankString(parsedFlags.flags, "webhookId", "webhook-id");
  const format = parseOutputFormat(parsedFlags.flags);
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(webhookId)) {
    return webhookId;
  }
  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      ...(format !== undefined ? { format } : {}),
      kind: "webhook-show",
      serverUrl,
      ...tokenField(parsedFlags.flags),
      webhookId,
    },
    ok: true,
  };
}

export function parseWebhookCreate(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, webhookCreateSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const url = ensureNonBlankString(parsedFlags.flags, "url", "url");
  const events = parseWebhookEvents(parsedFlags.flags);
  if (
    isParseError(serverUrl) ||
    isParseError(team) ||
    isParseError(url) ||
    isParseError(events)
  ) {
    return firstParseError(serverUrl, team, url, events)!;
  }

  const description =
    typeof parsedFlags.flags.description === "string"
      ? parsedFlags.flags.description.trim()
      : "";

  return {
    command: {
      ...(description.length > 0 ? { description } : {}),
      events,
      kind: "webhook-create",
      serverUrl,
      team,
      ...tokenField(parsedFlags.flags),
      url: url.trim(),
    },
    ok: true,
  };
}

export function parseWebhookUpdate(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, webhookUpdateSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const { flags } = parsedFlags;
  const events = parseWebhookEvents(flags);
  if (isParseError(events)) {
    return events;
  }

  const allEvents = flags.allEvents === true;
  if (allEvents && events.length > 0) {
    return usageParseError("Use either --event or --all-events, not both");
  }

  const status = typeof flags.status === "string" ? flags.status : undefined;
  if (status !== undefined && status !== "active" && status !== "disabled") {
    return usageParseError("--status must be either active or disabled");
  }

  const url = typeof flags.url === "string" ? flags.url.trim() : undefined;
  if (url !== undefined && url.length === 0) {
    return usageParseError("--url must not be empty");
  }

  // An empty --description clears it; leaving the flag out keeps it.
  const description =
    typeof flags.description === "string"
      ? flags.description.trim().length === 0
        ? null
        : flags.description.trim()
      : undefined;

  const changesEvents = allEvents || events.length > 0;
  if (
    url === undefined &&
    description === undefined &&
    status === undefined &&
    !changesEvents
  ) {
    return usageParseError(
      "Nothing to update: pass at least one of --url, --description, --event, --all-events, --status",
    );
  }

  const serverUrl = ensureString(flags, "serverUrl", "server-url");
  const webhookId = ensureNonBlankString(flags, "webhookId", "webhook-id");
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(webhookId)) {
    return webhookId;
  }

  return {
    command: {
      ...(description !== undefined ? { description } : {}),
      ...(changesEvents ? { events: allEvents ? [] : events } : {}),
      kind: "webhook-update",
      serverUrl,
      ...(status !== undefined ? { status } : {}),
      ...tokenField(flags),
      ...(url !== undefined ? { url } : {}),
      webhookId,
    },
    ok: true,
  };
}

function parseWebhookConfirmed<K extends "webhook-remove" | "webhook-rotate-secret">(
  kind: K,
  args: string[],
  defaults: CommandDefaultFlagValues,
): ParseCliResult {
  const parsedFlags = parseFlags(args, webhookConfirmedSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const webhookId = ensureNonBlankString(parsedFlags.flags, "webhookId", "webhook-id");
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(webhookId)) {
    return webhookId;
  }

  return {
    command: {
      kind,
      ...(parsedFlags.flags.nonInteractive === true ? { nonInteractive: true } : {}),
      serverUrl,
      ...tokenField(parsedFlags.flags),
      webhookId,
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseWebhookRemove(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  return parseWebhookConfirmed("webhook-remove", args, defaults);
}

export function parseWebhookRotateSecret(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  return parseWebhookConfirmed("webhook-rotate-secret", args, defaults);
}

export function parseWebhookTest(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, webhookIdSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const webhookId = ensureNonBlankString(parsedFlags.flags, "webhookId", "webhook-id");
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(webhookId)) {
    return webhookId;
  }

  return {
    command: {
      kind: "webhook-test",
      serverUrl,
      ...tokenField(parsedFlags.flags),
      webhookId,
    },
    ok: true,
  };
}

export function parseWebhookDeliveries(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, webhookDeliveriesSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const { flags } = parsedFlags;
  const serverUrl = ensureString(flags, "serverUrl", "server-url");
  const webhookId = ensureNonBlankString(flags, "webhookId", "webhook-id");
  const format = parseOutputFormat(flags);
  const pagination = parsePagination(flags);
  const rawStatus = typeof flags.status === "string" ? flags.status : undefined;
  const status =
    rawStatus === "pending" ||
    rawStatus === "succeeded" ||
    rawStatus === "failed"
      ? rawStatus
      : undefined;
  const statusError =
    rawStatus !== undefined && status === undefined
      ? usageParseError("--status must be one of pending, succeeded, failed")
      : undefined;
  const error = firstParseError(
    serverUrl,
    webhookId,
    format,
    pagination,
    statusError,
  );
  if (error !== undefined) {
    return error;
  }

  return {
    command: {
      ...(format !== undefined ? { format: format as OutputFormat } : {}),
      kind: "webhook-deliveries",
      ...(pagination as { limit?: number; offset?: number }),
      serverUrl: serverUrl as string,
      ...(status !== undefined ? { status } : {}),
      ...tokenField(flags),
      webhookId: webhookId as string,
    },
    ok: true,
  };
}

function parseWebhookDeliveryRef<K extends "webhook-delivery" | "webhook-redeliver">(
  kind: K,
  args: string[],
  defaults: CommandDefaultFlagValues,
): ParseCliResult {
  const parsedFlags = parseFlags(args, webhookDeliverySchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const webhookId = ensureNonBlankString(parsedFlags.flags, "webhookId", "webhook-id");
  const deliveryId = ensureNonBlankString(parsedFlags.flags, "deliveryId", "delivery-id");
  const format = parseOutputFormat(parsedFlags.flags);
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(webhookId)) {
    return webhookId;
  }
  if (isParseError(deliveryId)) {
    return deliveryId;
  }
  if (isParseError(format)) {
    return format;
  }

  if (kind === "webhook-redeliver") {
    return {
      command: {
        deliveryId,
        kind: "webhook-redeliver",
        serverUrl,
        ...tokenField(parsedFlags.flags),
        webhookId,
      },
      ok: true,
    };
  }

  return {
    command: {
      deliveryId,
      ...(format !== undefined ? { format } : {}),
      kind: "webhook-delivery",
      serverUrl,
      ...tokenField(parsedFlags.flags),
      webhookId,
    },
    ok: true,
  };
}

export function parseWebhookDelivery(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  return parseWebhookDeliveryRef("webhook-delivery", args, defaults);
}

export function parseWebhookRedeliver(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  return parseWebhookDeliveryRef("webhook-redeliver", args, defaults);
}

const slackTeamSchema: Record<string, FlagSchema> = {
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const slackConnectSchema: Record<string, FlagSchema> = {
  configToken: STRING_FLAG,
  nonInteractive: BOOLEAN_FLAG,
  recreate: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  signingSecret: STRING_FLAG,
  slackAppId: STRING_FLAG,
  slackTeamId: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
};

const slackDisconnectSchema: Record<string, FlagSchema> = {
  nonInteractive: BOOLEAN_FLAG,
  serverUrl: STRING_FLAG,
  team: STRING_FLAG,
  teamId: STRING_FLAG,
  token: STRING_FLAG,
  yes: BOOLEAN_FLAG,
};

const slackManifestSchema: Record<string, FlagSchema> = {
  format: STRING_FLAG,
  serverUrl: STRING_FLAG,
};

function optionalTrimmedFlag(
  flags: Record<string, FlagValue>,
  key: string,
  label: string,
): string | undefined | ParseCliError {
  const value = flags[key];
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0
    ? usageParseError(`--${label} must not be empty`)
    : trimmed;
}

export function parseSlackConnect(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, slackConnectSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const { flags } = parsedFlags;
  const serverUrl = ensureString(flags, "serverUrl", "server-url");
  const team = parseTeamSelector(flags);
  const slackAppId = optionalTrimmedFlag(flags, "slackAppId", "slack-app-id");
  const signingSecret = optionalTrimmedFlag(flags, "signingSecret", "signing-secret");
  const slackTeamId = optionalTrimmedFlag(flags, "slackTeamId", "slack-team-id");
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(team)) {
    return team;
  }
  if (isParseError(slackAppId)) {
    return slackAppId;
  }
  if (isParseError(signingSecret)) {
    return signingSecret;
  }
  if (isParseError(slackTeamId)) {
    return slackTeamId;
  }

  // A missing signing secret is checked at execution, where SLACK_SIGNING_SECRET is visible.
  if (slackAppId === undefined) {
    if (signingSecret !== undefined) {
      return usageParseError(
        "--signing-secret needs --slack-app-id: pass both to register an existing Slack app",
      );
    }
    if (slackTeamId !== undefined) {
      return usageParseError("--slack-team-id goes with --slack-app-id and --signing-secret");
    }
  } else if (typeof flags.configToken === "string") {
    return usageParseError("--config-token creates a Slack app; leave it out with --slack-app-id");
  }

  return {
    command: {
      ...(typeof flags.configToken === "string" && flags.configToken.length > 0
        ? { configToken: flags.configToken }
        : {}),
      kind: "slack-connect",
      ...(flags.nonInteractive === true ? { nonInteractive: true } : {}),
      ...(flags.recreate === true ? { recreate: true } : {}),
      serverUrl,
      ...(signingSecret !== undefined ? { signingSecret } : {}),
      ...(slackAppId !== undefined ? { slackAppId } : {}),
      ...(slackTeamId !== undefined ? { slackTeamId } : {}),
      team,
      ...tokenField(flags),
    },
    ok: true,
  };
}

function parseSlackTeamRead(
  kind: "slack-status",
  args: string[],
  defaults: CommandDefaultFlagValues,
): ParseCliResult {
  const parsedFlags = parseFlags(args, slackTeamSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  const format = parseOutputFormat(parsedFlags.flags);
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(team)) {
    return team;
  }
  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      ...(format !== undefined ? { format } : {}),
      kind,
      serverUrl,
      team,
      ...tokenField(parsedFlags.flags),
    },
    ok: true,
  };
}

export function parseSlackStatus(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  return parseSlackTeamRead("slack-status", args, defaults);
}

export function parseSlackDisconnect(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, slackDisconnectSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const team = parseTeamSelector(parsedFlags.flags);
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(team)) {
    return team;
  }

  return {
    command: {
      kind: "slack-disconnect",
      ...(parsedFlags.flags.nonInteractive === true ? { nonInteractive: true } : {}),
      serverUrl,
      team,
      ...tokenField(parsedFlags.flags),
      ...(parsedFlags.flags.yes === true ? { yes: true } : {}),
    },
    ok: true,
  };
}

export function parseSlackManifest(
  args: string[],
  defaults: CommandDefaultFlagValues = {},
): ParseCliResult {
  const parsedFlags = parseFlags(args, slackManifestSchema, defaults);
  if (!parsedFlags.ok) {
    return usageParseError(parsedFlags.error);
  }

  const serverUrl = ensureString(parsedFlags.flags, "serverUrl", "server-url");
  const format = parseOutputFormat(parsedFlags.flags);
  if (isParseError(serverUrl)) {
    return serverUrl;
  }
  if (isParseError(format)) {
    return format;
  }

  return {
    command: {
      ...(format !== undefined ? { format } : {}),
      kind: "slack-manifest",
      serverUrl,
    },
    ok: true,
  };
}
