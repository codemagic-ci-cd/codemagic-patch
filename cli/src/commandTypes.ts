import type { UploadPolicy } from "@codemagic/patch-shared";

export type OutputFormat = "json" | "table";

export type DeploymentSelector =
  | {
      appId?: never;
      deploymentId: string;
      teamId?: never;
      teamName?: never;
      appName?: never;
      deploymentName?: never;
    }
  | {
      appId: string;
      deploymentId?: never;
      teamId?: never;
      teamName?: never;
      appName?: never;
      deploymentName: string;
    }
  | {
      appId?: never;
      deploymentId?: never;
      teamId?: never;
      teamName?: never;
      appName: string;
      deploymentName: string;
    }
  | {
      appId?: never;
      deploymentId?: never;
      teamId?: never;
      teamName: string;
      appName: string;
      deploymentName: string;
    }
  | {
      appId?: never;
      deploymentId?: never;
      teamId: string;
      teamName?: never;
      appName: string;
      deploymentName: string;
    };

export type ReleaseSelector =
  | {
      releaseId: string;
      deployment?: never;
      releaseLabel?: never;
    }
  | {
      releaseId?: never;
      deployment: DeploymentSelector;
      releaseLabel: string;
    };

export type ReleaseCreateCommand = {
  allowFingerprintMismatch?: true;
  /**
   * Set when `--bundle-path` points at a `.cmpatch` artifact. Build identity
   * (fingerprint, target binary version, signature, sourcemap) is then read from
   * the artifact's descriptor rather than from flags, and the upload policy is
   * seeded from the artifact's baked-in defaults (see {@link policyOverrides}).
   */
  artifactUpload?: true;
  bundlePath: string;
  deployment: DeploymentSelector;
  disabled: boolean;
  dryRunBundleGenerated?: true;
  dryRunBundlePath?: string;
  dryRun: boolean;
  fingerprint?: string;
  fingerprintEngine?: string;
  isMandatory: boolean;
  kind: "release-create";
  /**
   * Set by runCli when the effective stdout is machine-parsed JSON (explicit
   * --format json or the piped-stdout default): publication prompts are
   * replaced by a hint failure and the response body stays verbatim.
   */
  machineOutput?: true;
  nonInteractive?: true;
  noDuplicateReleaseError: boolean;
  platform?: "android" | "ios";
  /**
   * Where `platform` came from: `--platform`, or project config. A platform the
   * app records wins over neither; a disagreement with it is an error.
   */
  platformSource?: PlatformSource;
  /**
   * The policy flags the caller set explicitly, used only on the artifact path to
   * override the artifact's baked-in defaults. Absent flags fall back to those
   * defaults rather than to the CLI's own defaults.
   */
  policyOverrides?: Partial<UploadPolicy>;
  privateKeyPath?: string;
  projectRoot: string;
  /** `null`: cleared with an empty `--release-notes`. */
  releaseNotes?: string | null;
  rolloutPercentage: number;
  serverUrl: string;
  sourcemapPath?: string;
  /** Optional only on the artifact path, where it comes from the descriptor. */
  targetBinaryVersion?: string;
  token?: string;
  yes?: true;
};

export type ReactBuildOptions = {
  baseBytecode: "auto" | "off";
  bundlerArgs?: string[];
  buildConfigurationName?: string;
  bundler: "auto" | "expo" | "metro";
  entryFile?: string;
  extraHermesFlags: string[];
  gradleFile?: string;
  hermes: "auto" | "false" | "true";
  platform: "android" | "ios";
  plistFile?: string;
  plistFilePrefix?: string;
  privateKeyPath?: string;
  projectRoot: string;
  sourcemapOutputPath?: string;
  targetBinaryVersion?: string;
  xcodeProjectFile?: string;
  xcodeTargetName?: string;
};

export type ReleaseReactCommand = {
  allowFingerprintMismatch?: true;
  baseBytecode: "auto" | "off";
  bundlerArgs?: string[];
  buildConfigurationName?: string;
  bundler: "auto" | "expo" | "metro";
  deployment: DeploymentSelector;
  disabled: boolean;
  dryRun: boolean;
  entryFile?: string;
  extraHermesFlags: string[];
  gradleFile?: string;
  hermes: "auto" | "false" | "true";
  isMandatory: boolean;
  kind: "release-react";
  /** See {@link ReleaseCreateCommand.machineOutput}. */
  machineOutput?: true;
  nonInteractive?: true;
  noDuplicateReleaseError: boolean;
  /** Absent: the app's recorded platform, or asked for. */
  platform?: "android" | "ios";
  /**
   * Where `platform` came from: `--platform`, or project config. A platform the
   * app records wins over neither; a disagreement with it is an error.
   */
  platformSource?: PlatformSource;
  plistFile?: string;
  plistFilePrefix?: string;
  privateKeyPath?: string;
  projectRoot: string;
  /** `null`: cleared with an empty `--release-notes`. */
  releaseNotes?: string | null;
  rolloutPercentage: number;
  serverUrl: string;
  sourcemapOutputPath?: string;
  targetBinaryVersion?: string;
  token?: string;
  xcodeProjectFile?: string;
  xcodeTargetName?: string;
  yes?: true;
};

export type BundleCommand = ReactBuildOptions & {
  disabled: boolean;
  isMandatory: boolean;
  kind: "bundle";
  noDuplicateReleaseError: boolean;
  outputPath?: string;
  /** `null`: cleared with an empty `--release-notes`. */
  releaseNotes?: string | null;
  rolloutPercentage: number;
};

export type TeamSelector =
  | {
      teamId: string;
      teamName?: never;
    }
  | {
      teamId?: never;
      teamName: string;
    }
  | {
      teamId?: never;
      teamName?: never;
    };

export type AppTeamSelector = TeamSelector;

export type AppSelector =
  | {
      appId: string;
      appName?: never;
      teamId?: never;
      teamName?: never;
    }
  | {
      appId?: never;
      appName: string;
      teamId?: never;
      teamName?: never;
    }
  | {
      appId?: never;
      appName: string;
      teamId?: never;
      teamName: string;
    }
  | {
      appId?: never;
      appName: string;
      teamId: string;
      teamName?: never;
    };

export type AppPlatform = "android" | "ios";

export type PlatformSource = "config" | "flag";

export type AppCreateCommand = {
  kind: "app-create";
  name: string;
  platform?: AppPlatform;
  requireCodeSigning: boolean;
  serverUrl: string;
  team: AppTeamSelector;
  token?: string;
};

export type AppRenameCommand = {
  app: AppSelector;
  kind: "app-rename";
  name: string;
  serverUrl: string;
  token?: string;
};

export type AppSettingCommand = {
  app: AppSelector;
  kind: "app-setting";
  /** `null` clears the platform (an empty `--platform`). */
  platform?: AppPlatform | null;
  /** Absent: show the current settings. Present: update them. */
  requireCodeSigning?: boolean;
  serverUrl: string;
  token?: string;
};

export type DeploymentSettingCommand = {
  /** Absent fields are omitted from the PATCH; omit all to read. */
  autoDisable?: boolean;
  /** `null` clears the disable threshold (`--auto-disable-disable-threshold=none`). */
  autoDisableDisableThreshold?: number | null;
  autoDisableMinAgeMinutes?: number;
  autoDisableMinReports?: number;
  /** `null` clears the warning threshold (`--auto-disable-warning-threshold=none`). */
  autoDisableWarningThreshold?: number | null;
  deployment: DeploymentSelector;
  kind: "deployment-setting";
  protected?: boolean;
  requirePromotion?: boolean;
  requireServiceAccount?: boolean;
  serverUrl: string;
  token?: string;
};

export type AppRemoveCommand = {
  app: AppSelector;
  kind: "app-remove";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  yes?: true;
};

export type AppTransferCommand = {
  app: AppSelector;
  /** Empty when neither --dest-team nor --dest-team-id was given. */
  destTeam: TeamSelector;
  kind: "app-transfer";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  yes?: true;
};

export type WhoamiCommand = {
  kind: "whoami";
  serverUrl: string;
  token?: string;
};

export type ServerStatusCommand = {
  kind: "server-status";
  serverUrl: string;
  token?: string;
};

/** `server auth`: the public sign-in configuration, so no token. */
export type ServerAuthCommand = {
  kind: "server-auth";
  serverUrl: string;
};

export type TeamListCommand = {
  kind: "team-list";
  serverUrl: string;
  token?: string;
};

export type RoleListCommand = {
  kind: "role-list";
  serverUrl: string;
  token?: string;
};

/** Every command whose only flags say where to connect (`connectionOnlyParser`). */
export type ConnectionOnlyCommand =
  | RoleListCommand
  | ServerAuthCommand
  | ServerStatusCommand
  | TeamListCommand
  | WhoamiCommand;

export type TeamShowCommand = {
  kind: "team-show";
  serverUrl: string;
  team: TeamSelector;
  token?: string;
};

export type TeamAccessCommand = {
  kind: "team-access";
  serverUrl: string;
  team: TeamSelector;
  token?: string;
};

export type TokenCreateCommand = {
  expiresInDays?: number;
  kind: "token-create";
  name: string;
  serverUrl: string;
  token?: string;
};

export type TokenListCommand = {
  kind: "token-list";
  serverUrl: string;
  token?: string;
};

/** Exactly one of a token's id or its display name (`token create --name`). */
export type ApiTokenSelector =
  | {
      name: string;
      tokenId?: never;
    }
  | {
      name?: never;
      tokenId: string;
    };

export type TokenRevokeCommand = {
  apiToken: ApiTokenSelector;
  kind: "token-revoke";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  yes?: true;
};

/**
 * The event types this CLI version knows of, for help text only
 * (`server/specs/webhooks-tech-spec.md`). The server decides which types are
 * valid, so `--event` values are not checked against this list.
 */
export const WEBHOOK_EVENT_TYPES = [
  "release.published",
  "release.promoted",
  "release.rolled_back",
  "release.updated",
  "release.disabled",
  "release.enabled",
  "release.failed",
  "release.health_alert",
] as const;

export type WebhookListCommand = {
  format?: OutputFormat;
  kind: "webhook-list";
  serverUrl: string;
  team: TeamSelector;
  token?: string;
};

export type WebhookShowCommand = {
  format?: OutputFormat;
  kind: "webhook-show";
  serverUrl: string;
  token?: string;
  webhookId: string;
};

export type WebhookCreateCommand = {
  description?: string;
  /** Empty means every event type. */
  events: string[];
  kind: "webhook-create";
  serverUrl: string;
  team: TeamSelector;
  token?: string;
  url: string;
};

export type WebhookUpdateCommand = {
  /** `null` clears the description. */
  description?: string | null;
  /** An empty list means every event type (`--all-events`). */
  events?: string[];
  kind: "webhook-update";
  serverUrl: string;
  status?: "active" | "disabled";
  token?: string;
  url?: string;
  webhookId: string;
};

export type WebhookRemoveCommand = {
  kind: "webhook-remove";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  webhookId: string;
  yes?: true;
};

export type WebhookRotateSecretCommand = {
  kind: "webhook-rotate-secret";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  webhookId: string;
  yes?: true;
};

export type WebhookTestCommand = {
  kind: "webhook-test";
  serverUrl: string;
  token?: string;
  webhookId: string;
};

export type WebhookDeliveriesCommand = {
  format?: OutputFormat;
  kind: "webhook-deliveries";
  limit?: number;
  offset?: number;
  serverUrl: string;
  status?: "pending" | "succeeded" | "failed";
  token?: string;
  webhookId: string;
};

export type WebhookDeliveryCommand = {
  deliveryId: string;
  format?: OutputFormat;
  kind: "webhook-delivery";
  serverUrl: string;
  token?: string;
  webhookId: string;
};

export type WebhookRedeliverCommand = {
  deliveryId: string;
  kind: "webhook-redeliver";
  serverUrl: string;
  token?: string;
  webhookId: string;
};

export type SlackConnectCommand = {
  configToken?: string;
  kind: "slack-connect";
  nonInteractive?: true;
  recreate?: true;
  serverUrl: string;
  /** Falls back to `SLACK_SIGNING_SECRET`; only with `slackAppId`. */
  signingSecret?: string;
  /** Register this existing Slack app instead of creating one. */
  slackAppId?: string;
  slackTeamId?: string;
  team: TeamSelector;
  token?: string;
};

export type SlackStatusCommand = {
  format?: OutputFormat;
  kind: "slack-status";
  serverUrl: string;
  team: TeamSelector;
  token?: string;
};

export type SlackDisconnectCommand = {
  kind: "slack-disconnect";
  nonInteractive?: true;
  serverUrl: string;
  team: TeamSelector;
  token?: string;
  yes?: true;
};

export type SlackManifestCommand = {
  format?: OutputFormat;
  kind: "slack-manifest";
  serverUrl: string;
};

export type LoginCommand = {
  kind: "login";
  /** Skip the browser-open attempt; print the authorize URL instead. */
  noBrowser?: true;
  nonInteractive?: true;
  serverUrl: string;
  timeoutSeconds?: number;
  token?: string;
};

export type LogoutCommand = {
  /**
   * `--all`: sign the account out everywhere (`POST
   * /v1/auth/credentials/revoke-all`) instead of forgetting this machine's
   * credential. Only then do `--token`, `--yes` and `--non-interactive` apply.
   */
  all?: true;
  kind: "logout";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  yes?: true;
};

export type MemberUserSelector =
  | {
      email: string;
      userId?: never;
    }
  | {
      email?: never;
      userId: string;
    };

/** `--app` / `--app-id`: grant or select a role on one app of the team. */
export type MemberAppSelector =
  | {
      appId: string;
      appName?: never;
    }
  | {
      appId?: never;
      appName: string;
    };

export type MemberListCommand = {
  format?: OutputFormat;
  kind: "member-list";
  serverUrl: string;
  team: TeamSelector;
  token?: string;
};

export type MemberAddCommand = {
  app?: MemberAppSelector;
  kind: "member-add";
  roleKey: string;
  serverUrl: string;
  team: TeamSelector;
  token?: string;
  user: MemberUserSelector;
};

// Exactly one of email | githubHandle, mirroring MemberUserSelector.
export type MemberInviteTarget =
  | {
      email: string;
      githubHandle?: never;
    }
  | {
      email?: never;
      githubHandle: string;
    };

export type MemberInviteCommand = {
  app?: MemberAppSelector;
  expiresInDays?: number;
  kind: "member-invite";
  roleKey: string;
  serverUrl: string;
  target: MemberInviteTarget;
  team: TeamSelector;
  token?: string;
};

export type MemberProvisionCommand = {
  app?: MemberAppSelector;
  displayName?: string;
  email: string;
  expiresInDays?: number;
  kind: "member-provision";
  roleKey: string;
  serverUrl: string;
  team: TeamSelector;
  token?: string;
  tokenDisplayName?: string;
};

export type MemberRotateTokenCommand = {
  email: string;
  expiresInDays?: number;
  kind: "member-rotate-token";
  nonInteractive?: true;
  serverUrl: string;
  team: TeamSelector;
  token?: string;
  tokenDisplayName?: string;
  yes?: true;
};

export type MemberInviteListCommand = {
  format?: OutputFormat;
  kind: "member-invite-list";
  serverUrl: string;
  status?: "pending" | "accepted" | "revoked" | "expired" | "all";
  team: TeamSelector;
  token?: string;
};

export type MemberInviteRevokeCommand = {
  invitationId: string;
  kind: "member-invite-revoke";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  yes?: true;
};

export type MemberRemoveCommand =
  | {
      app?: never;
      bindingId: string;
      kind: "member-remove";
      roleKey?: never;
      nonInteractive?: true;
      serverUrl: string;
      team?: never;
      token?: string;
      user?: never;
      yes?: true;
    }
  | {
      app?: MemberAppSelector;
      bindingId?: never;
      kind: "member-remove";
      roleKey: string;
      nonInteractive?: true;
      serverUrl: string;
      team: TeamSelector;
      token?: string;
      user: MemberUserSelector;
      yes?: true;
    };

// `roleKey` is the role the member is moved to. In the user form, `fromRoleKey`
// disambiguates which existing binding to change when the member holds several.
export type MemberUpdateCommand =
  | {
      app?: never;
      bindingId: string;
      fromRoleKey?: never;
      kind: "member-update";
      roleKey: string;
      nonInteractive?: true;
      serverUrl: string;
      team?: never;
      token?: string;
      user?: never;
      yes?: true;
    }
  | {
      app?: MemberAppSelector;
      bindingId?: never;
      fromRoleKey?: string;
      kind: "member-update";
      roleKey: string;
      nonInteractive?: true;
      serverUrl: string;
      team: TeamSelector;
      token?: string;
      user: MemberUserSelector;
      yes?: true;
    };

export type ReleaseShowCommand = {
  kind: "release-show";
  release: ReleaseSelector;
  serverUrl: string;
  token?: string;
};

export type ReleaseInspectCommand = {
  format?: OutputFormat;
  kind: "release-inspect";
  release: ReleaseSelector;
  serverUrl: string;
  timeoutSeconds: number;
  token?: string;
  wait: boolean;
};

/**
 * `--binary-version` / `--binary-version-prefix`, sent as the server's
 * `binary_version` / `binary_version_prefix` query pair. At most one is set.
 */
export type BinaryVersionFilterFlags = {
  binaryVersion?: string;
  binaryVersionPrefix?: string;
};

export type ReleaseListCommand = BinaryVersionFilterFlags & {
  deployment: DeploymentSelector;
  format?: OutputFormat;
  includeMetrics?: boolean;
  kind: "release-list";
  limit?: number;
  offset?: number;
  serverUrl: string;
  token?: string;
};

export type DeploymentMetricsCommand = {
  deployment: DeploymentSelector;
  format?: OutputFormat;
  kind: "deployment-metrics";
  limit?: number;
  offset?: number;
  serverUrl: string;
  token?: string;
};

/** `--range` presets of `deployment timeseries`, the dashboard's chart presets. */
export type TimeseriesRange = "7d" | "30d" | "90d" | "1y";

/**
 * `--range` and `--from`/`--to` are mutually exclusive; with neither, the
 * server's default range applies. `range` is turned into `from`/`to` when the
 * command runs, against the clock in `CommandDeps`.
 */
export type DeploymentTimeseriesCommand = BinaryVersionFilterFlags & {
  deployment: DeploymentSelector;
  format?: OutputFormat;
  from?: string;
  kind: "deployment-timeseries";
  range?: TimeseriesRange;
  seriesLimit?: number;
  serverUrl: string;
  to?: string;
  token?: string;
};

export type DeploymentMonthlyActiveDevicesCommand = {
  deployment: DeploymentSelector;
  format?: OutputFormat;
  kind: "deployment-monthly-active-devices";
  serverUrl: string;
  token?: string;
};

export type ReleaseMetricsCommand = {
  format?: OutputFormat;
  kind: "release-metrics";
  release: ReleaseSelector;
  serverUrl: string;
  token?: string;
};

/**
 * One `payload.code` bucket under a failure reason: a literal code
 * (`--code`), or the bucket of failures whose payload carried no code
 * (`--no-code`). The no-code bucket is a bucket like any other, never "every
 * code"; it travels as an omitted `code` query parameter.
 */
export type FailureCodeBucket =
  | { code: string; kind: "code" }
  | { kind: "no-code" };

/**
 * `--reason` plus an optional code bucket. Without a bucket the `failures`
 * verbs read the reason's codes; with one, that bucket's distribution.
 */
export type FailureBucketFlags = {
  codeBucket?: FailureCodeBucket;
  reason: string;
};

/** The `failure-events` verbs: the bucket is required, the page is optional. */
export type FailureEventsFlags = {
  codeBucket: FailureCodeBucket;
  cursor?: string;
  limit?: number;
  reason: string;
};

export type DeploymentFailuresCommand = FailureBucketFlags & {
  deployment: DeploymentSelector;
  format?: OutputFormat;
  kind: "deployment-failures";
  serverUrl: string;
  token?: string;
};

export type DeploymentFailureEventsCommand = FailureEventsFlags & {
  deployment: DeploymentSelector;
  format?: OutputFormat;
  kind: "deployment-failure-events";
  serverUrl: string;
  token?: string;
};

export type ReleaseFailuresCommand = FailureBucketFlags & {
  format?: OutputFormat;
  kind: "release-failures";
  release: ReleaseSelector;
  serverUrl: string;
  token?: string;
};

export type ReleaseFailureEventsCommand = FailureEventsFlags & {
  format?: OutputFormat;
  kind: "release-failure-events";
  release: ReleaseSelector;
  serverUrl: string;
  token?: string;
};

export type AppListCommand = {
  /** List every app in the team, not only this CLI's framework. */
  allFrameworks?: true;
  format?: OutputFormat;
  kind: "app-list";
  platform?: AppPlatform;
  serverUrl: string;
  team: TeamSelector;
  token?: string;
};

export type AppShowCommand = {
  app: AppSelector;
  kind: "app-show";
  serverUrl: string;
  token?: string;
};

export type DeploymentListCommand = {
  app: AppSelector;
  format?: OutputFormat;
  kind: "deployment-list";
  serverUrl: string;
  token?: string;
};

export type DeploymentCreateCommand = {
  app: AppSelector;
  kind: "deployment-create";
  name: string;
  protected?: boolean;
  requirePromotion?: boolean;
  requireServiceAccount?: boolean;
  serverUrl: string;
  token?: string;
};

export type DeploymentRenameCommand = {
  deployment: DeploymentSelector;
  kind: "deployment-rename";
  name: string;
  serverUrl: string;
  token?: string;
};

export type DeploymentRemoveCommand = {
  deployment: DeploymentSelector;
  kind: "deployment-remove";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  yes?: true;
};

export type DeploymentClearCommand = {
  deployment: DeploymentSelector;
  kind: "deployment-clear";
  nonInteractive?: true;
  serverUrl: string;
  token?: string;
  yes?: true;
};

export type ConfigCommand = {
  argv: string[];
  kind: "config";
};

export type InitCommand = {
  argv: string[];
  kind: "init";
};

export type WireCommand = {
  nonInteractive?: true;
  argv: string[];
  kind: "wire";
};

export type DemoCommand = {
  argv: string[];
  kind: "demo";
};

/**
 * One command kind with internal subcommand dispatch, like `config` and
 * `init`: `parseFlags` rejects positional arguments, and
 * `selfhost restore [backup] [user@vps]` has two.
 */
export type SelfhostCommand = {
  argv: string[];
  kind: "selfhost";
};

export type ContextCommand = {
  kind: "context";
  projectRoot?: string;
  remote: boolean;
  token?: string;
};

export type FingerprintCommand =
  | FingerprintProjectCommand
  | FingerprintArtifactCommand;

export type FingerprintProjectCommand = {
  format: "json" | "table" | "text";
  kind: "fingerprint";
  platform: "android" | "ios";
  projectRoot: string;
  verbose: boolean;
};

/** `fingerprint --artifact`: read the metadata a store artifact carries. */
export type FingerprintArtifactCommand = {
  artifact: string;
  /** Left unset without --format, so the TTY / piped-stdout default applies. */
  format?: "json" | "table" | "text";
  kind: "fingerprint";
};

export type ReleasePatchCommand = {
  /**
   * Set when the command was invoked via the `release disable` / `release
   * enable` aliases so prompts and errors name what the user actually typed.
   */
  commandLabel?: "release disable" | "release enable";
  kind: "release-patch";
  nonInteractive?: true;
  patch: {
    is_mandatory?: boolean;
    /** `null` clears the notes. */
    release_notes?: string | null;
    rollout_percentage?: number;
    status?: "disabled" | "published";
    target_binary_version?: string;
  };
  release: ReleaseSelector;
  serverUrl: string;
  token?: string;
  yes?: true;
};

export type ReleasePromoteCommand = {
  destinationDeployment: DeploymentSelector;
  disabled: boolean;
  isMandatory?: boolean;
  kind: "release-promote";
  nonInteractive?: true;
  noDuplicateReleaseError: boolean;
  /** `null`: cleared with an empty `--release-notes`. */
  releaseNotes?: string | null;
  rolloutPercentage: number;
  serverUrl: string;
  sourceRelease: ReleaseSelector;
  targetBinaryVersion?: string;
  token?: string;
  yes?: true;
};

export type ReleaseCheckCommand = {
  allowFingerprintMismatch?: true;
  buildConfigurationName?: string;
  deployment: DeploymentSelector;
  gradleFile?: string;
  kind: "release-check";
  machineOutput?: true;
  nativeOnly?: true;
  platform?: "android" | "ios";
  platformSource?: "config" | "flag";
  plistFile?: string;
  plistFilePrefix?: string;
  privateKeyPath?: string;
  projectRoot?: string;
  serverUrl: string;
  targetBinaryVersion?: string;
  token?: string;
  xcodeProjectFile?: string;
  xcodeTargetName?: string;
};

export type ReleaseRollbackCommand = {
  expectedTargetReleaseId?: string;
  dryRun?: true;
  limit?: number;
  offset?: number;
  deployment: DeploymentSelector;
  kind: "release-rollback";
  nonInteractive?: true;
  serverUrl: string;
  targetReleaseLabel?: string;
  token?: string;
  yes?: true;
};

export type DebugCommand = {
  kind: "debug";
  platform: "android" | "ios";
};

export type DoctorCommand = {
  unboundSelectors?: boolean;
  fix?: boolean;
  yes?: boolean;
  nonInteractive?: boolean;
  fixServerUrl?: string;
  verifyDelivery?: boolean;
  plistFile?: string;
  xcodeProjectFile?: string;
  xcodeTargetName?: string;
  buildConfigurationName?: string;
  androidStringsFile?: string;
  gradleFile?: string;
  app?: string;
  appId?: string;
  bundler?: string;
  downloadBaseUrl?: string;
  currentPackageHash?: string;
  deployment?: string;
  deploymentId?: string;
  deploymentKey?: string;
  format?: OutputFormat;
  kind: "doctor";
  platform?: "android" | "ios";
  projectRoot: string;
  serverUrl?: string;
  targetBinaryVersion?: string;
  team?: string;
  teamId?: string;
  token?: string;
  verbose: boolean;
};

export type BinaryRegisterCommand = {
  allowDirty?: true;
  artifact?: string;
  deployment: DeploymentSelector;
  dryRun: boolean;
  embeddedBundle?: "off" | "on";
  fingerprint?: string;
  force: boolean;
  kind: "binary-register";
  machineOutput?: true;
  nonInteractive?: true;
  platform?: "android" | "ios";
  /**
   * Where `platform` came from: `--platform`, or project config. A platform the
   * app records wins over neither; a disagreement with it is an error.
   */
  platformSource?: PlatformSource;
  projectRoot: string;
  serverUrl: string;
  targetBinaryVersion?: string;
  token?: string;
  yes?: true;
};

export type BinaryListCommand = {
  deployment: DeploymentSelector;
  format?: OutputFormat;
  kind: "binary-list";
  serverUrl: string;
  token?: string;
};

export type BinaryRemoveCommand = {
  deployment: DeploymentSelector;
  dryRun: boolean;
  kind: "binary-remove";
  machineOutput?: true;
  nonInteractive?: true;
  previewToken?: string;
  serverUrl: string;
  targetBinaryVersion: string;
  token?: string;
  yes?: true;
};

export type CliCommand =
  | AppCreateCommand
  | AppListCommand
  | AppRenameCommand
  | AppSettingCommand
  | AppShowCommand
  | AppRemoveCommand
  | AppTransferCommand
  | BinaryListCommand
  | BinaryRegisterCommand
  | BinaryRemoveCommand
  | BundleCommand
  | ConfigCommand
  | ContextCommand
  | DeploymentClearCommand
  | DeploymentCreateCommand
  | DeploymentListCommand
  | DeploymentMetricsCommand
  | DeploymentTimeseriesCommand
  | DeploymentMonthlyActiveDevicesCommand
  | DeploymentFailuresCommand
  | DeploymentFailureEventsCommand
  | DeploymentRenameCommand
  | DeploymentRemoveCommand
  | DeploymentSettingCommand
  | DebugCommand
  | DemoCommand
  | DoctorCommand
  | FingerprintCommand
  | InitCommand
  | MemberAddCommand
  | MemberInviteCommand
  | MemberInviteListCommand
  | MemberInviteRevokeCommand
  | MemberListCommand
  | MemberProvisionCommand
  | MemberRemoveCommand
  | MemberRotateTokenCommand
  | MemberUpdateCommand
  | ReleaseCreateCommand
  | ReleaseInspectCommand
  | ReleaseReactCommand
  | ReleaseListCommand
  | ReleaseMetricsCommand
  | ReleaseFailuresCommand
  | ReleaseFailureEventsCommand
  | ReleasePatchCommand
  | ReleasePromoteCommand
  | ReleaseCheckCommand
  | ReleaseRollbackCommand
  | ReleaseShowCommand
  | TokenCreateCommand
  | TokenListCommand
  | TokenRevokeCommand
  | WebhookCreateCommand
  | WebhookDeliveriesCommand
  | WebhookDeliveryCommand
  | WebhookListCommand
  | WebhookRedeliverCommand
  | WebhookRemoveCommand
  | WebhookRotateSecretCommand
  | WebhookShowCommand
  | WebhookTestCommand
  | WebhookUpdateCommand
  | SlackConnectCommand
  | SlackDisconnectCommand
  | SlackManifestCommand
  | SlackStatusCommand
  | SelfhostCommand
  | RoleListCommand
  | ServerAuthCommand
  | ServerStatusCommand
  | TeamListCommand
  | TeamShowCommand
  | TeamAccessCommand
  | WireCommand
  | LoginCommand
  | LogoutCommand
  | WhoamiCommand
  | { kind: "help"; topic?: string }
  | { kind: "version" }
  | { argv: string[]; kind: "not-implemented" };

/**
 * The flags the CLI can obtain by asking. Most are also the key set of
 * CommandDefaultPolicy — values it already knows how to source from stored
 * configuration. `name` is the exception and the reason this union is about
 * asking rather than about config: a name for something being created cannot be
 * defaulted from anywhere, but it is still a perfectly good question.
 */
export type PromptableFlag =
  | "app"
  | "bundlePath"
  | "bundler"
  | "code"
  | "deliveryId"
  | "deployment"
  | "destDeployment"
  | "email"
  | "fromRole"
  | "githubHandle"
  | "invitationId"
  | "label"
  | "name"
  | "newName"
  | "noCode"
  | "platform"
  | "reason"
  | "role"
  | "rolloutPercentage"
  | "serverUrl"
  | "sourceDeployment"
  | "targetBinaryVersion"
  | "team"
  | "tokenId"
  | "url"
  | "webhookId";

export type ParseCliResult =
  | { command: CliCommand; ok: true }
  | {
      error: string;
      examples?: string[];
      helpTopic?: string;
      /**
       * Which resolvable flags were absent, for the interactive resolution
       * stage in runCli. Absent means "neither on argv nor in config"; a flag
       * that was supplied but malformed is NOT missing, because re-asking would
       * not be the right remedy.
       */
      missing?: PromptableFlag[];
      ok: false;
      showHelp: boolean;
      suggestion?: string;
    };

export type ParseCliError = Extract<ParseCliResult, { ok: false }>;

/**
 * Values that can be fed back into a re-parse as if they had been typed. Every
 * promptable flag qualifies by definition; the id-shaped aliases are here
 * because stored configuration can supply them, even though a prompt never
 * yields an id.
 */
export type CommandDefaultFlagValues = Partial<
  Record<PromptableFlag | "appId" | "teamId", string>
>;
