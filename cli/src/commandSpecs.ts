import { formatPreviewRollout } from "@codemagic/patch-shared";
import { WEBHOOK_EVENT_TYPES } from "./commandTypes";
import type {
  AppTransferCommand,
  CliCommand,
  CommandDefaultFlagValues,
  ParseCliResult,
  DeploymentSelector,
  FailureBucketFlags,
  PromptableFlag,
} from "./commandTypes";
import type { ActionSummary, ObjectField } from "./resultView";
import { summarizeInit } from "./initSummary";
import { renderCommand } from "./argv";
import { PRODUCT_NAME, WEBHOOKS_DOCS_URL } from "./branding";
import { SLACK_APPS_SETTINGS_URL } from "./providers/slack";
import {
  parseAppCreate,
  parseAppList,
  parseAppRemove,
  parseAppTransfer,
  parseAppRename,
  parseAppSetting,
  parseAppShow,
  parseBinaryList,
  parseBinaryRegister,
  parseBinaryRemove,
  parseDebug,
  parseDeploymentClear,
  parseDeploymentCreate,
  parseDeploymentFailureEvents,
  parseDeploymentFailures,
  parseDeploymentHistory,
  parseDeploymentList,
  parseDeploymentMetrics,
  parseDeploymentRemove,
  parseDeploymentRename,
  parseDeploymentSetting,
  parseDeploymentMonthlyActiveDevices,
  parseDeploymentTimeseries,
  parseDoctor,
  parseFingerprint,
  parseLogin,
  parseLogout,
  parseMemberAdd,
  parseMemberInvite,
  parseMemberInviteList,
  parseMemberInviteRevoke,
  parseMemberList,
  parseMemberProvision,
  parseMemberRemove,
  parseMemberRotateToken,
  parseMemberUpdate,
  parseRawArgvCommand,
  parseReleaseCheck,
  parseReleaseCreate,
  parseReleaseFailureEvents,
  parseReleaseFailures,
  parseReleaseInspect,
  parseReleaseList,
  parseReleaseMetrics,
  parseReleasePatch,
  parseReleasePromote,
  parseBundle,
  parseContext,
  parseReleaseReact,
  parseReleaseRollback,
  parseReleaseShow,
  parseReleaseStatus,
  parseRoleList,
  parseServerAuth,
  parseServerStatus,
  parseSlackConnect,
  parseSlackDisconnect,
  parseSlackManifest,
  parseSlackStatus,
  parseTeamList,
  parseTeamShow,
  parseTeamAccess,
  parseTokenCreate,
  parseTokenList,
  parseTokenRevoke,
  parseWebhookCreate,
  parseWebhookDeliveries,
  parseWebhookDelivery,
  parseWebhookList,
  parseWebhookRedeliver,
  parseWebhookRemove,
  parseWebhookRotateSecret,
  parseWebhookShow,
  parseWebhookTest,
  parseWebhookUpdate,
  parseWhoami,
} from "./commandParsers";
import { executeAppCreate } from "./commands/appCreate";
import { executeAppList } from "./commands/appList";
import { executeAppRemove } from "./commands/appRemove";
import { executeAppTransfer } from "./commands/appTransfer";
import { executeAppRename } from "./commands/appRename";
import { executeAppSetting } from "./commands/appSetting";
import { executeAppShow } from "./commands/appShow";
import { executeLogin, executeLogout } from "./commands/auth";
import {
  executeBinaryList,
  executeBinaryRegister,
  executeBinaryRemove,
  formatBinaryListRow,
  summarizeBinaryRegister,
  summarizeBinaryRemove,
} from "./commands/binary";
import { summarizeLogoutAll } from "./commands/logoutAll";
import { executeDeploymentClear } from "./commands/deploymentClear";
import { executeDeploymentCreate } from "./commands/deploymentCreate";
import { executeDeploymentList } from "./commands/deploymentList";
import {
  executeDeploymentMetrics,
  renderDeploymentMetricsTable,
} from "./commands/deploymentMetrics";
import { executeDeploymentRename } from "./commands/deploymentRename";
import { executeDeploymentRemove } from "./commands/deploymentRemove";
import { executeDeploymentSetting } from "./commands/deploymentSetting";
import {
  executeDeploymentTimeseries,
  readBucketDay,
  renderDeploymentTimeseriesNote,
} from "./commands/deploymentTimeseries";
import {
  executeDeploymentMonthlyActiveDevices,
  renderDeploymentMonthlyActiveDevicesTable,
} from "./commands/deploymentMonthlyActiveDevices";
import {
  executeDeploymentFailureEvents,
  executeDeploymentFailures,
  executeReleaseFailureEvents,
  executeReleaseFailures,
  renderFailureEventsCursorNote,
} from "./commands/failures";
import { executeDebug } from "./commands/debug";
import { executeDoctor, renderDoctorTable } from "./commands/doctor";
import { executeWireCommand } from "./commands/wire";
import { renderWireResult } from "./wire/render";
import type { WireResult } from "./wire/types";
import {
  executeFingerprint,
  FINGERPRINT_ARTIFACT_FIELDS,
} from "./commands/fingerprint";
import {
  executeConfigCommand,
  executeContextCommand,
  executeInitCommand,
} from "./commands/localConfig";
import { executeDemoCommand } from "./commands/demo";
import { executeSelfhostCommand } from "./commands/selfhost";
import {
  executeMemberAdd,
  executeMemberInvite,
  executeMemberInviteList,
  executeMemberInviteRevoke,
  executeMemberList,
  executeMemberProvision,
  executeMemberRemove,
  executeMemberRotateToken,
  executeMemberUpdate,
  summarizeMemberAdd,
  summarizeMemberInvite,
} from "./commands/member";
import { executeReleaseCheck } from "./commands/releaseCheck";
import { executeReleaseCreate } from "./commands/releaseCreate";
import { renderReleaseCheckTable } from "./commands/releasePreview";
import { executeRoleList } from "./commands/roleList";
import { executeServerAuth } from "./commands/serverAuth";
import { executeReleaseInspect, renderReleaseInspectTable } from "./commands/releaseInspect";
import { executeReleaseList } from "./commands/releaseList";
import { executeReleaseMetrics, renderReleaseMetricsTable } from "./commands/releaseMetrics";
import { executeReleasePatch } from "./commands/releasePatch";
import { executeReleasePromote } from "./commands/releasePromote";
import { executeBundle, executeReleaseReact } from "./commands/releaseReact";
import { executeReleaseRollback } from "./commands/releaseRollback";
import {
  executeReleaseShow,
  RELEASE_SHOW_FIELDS,
  RELEASE_SHOW_OMIT_NULL_PATHS,
} from "./commands/releaseShow";
import {
  executeServerStatus,
  SERVER_STATUS_FIELDS,
} from "./commands/serverStatus";
import {
  type CommandDeps,
  UsageError,
} from "./commands/shared";
import {
  executeSlackConnect,
  executeSlackDisconnect,
  executeSlackManifest,
  executeSlackStatus,
} from "./commands/slack";
import {
  executeTeamAccess,
  executeTeamList,
  executeTeamShow,
  TEAM_ACCESS_FIELDS,
} from "./commands/team";
import { executeTokenCreate } from "./commands/tokenCreate";
import { executeTokenList } from "./commands/tokenList";
import { executeTokenRevoke } from "./commands/tokenRevoke";
import {
  executeWebhookCreate,
  executeWebhookDeliveries,
  executeWebhookDelivery,
  executeWebhookList,
  executeWebhookRedeliver,
  executeWebhookRemove,
  executeWebhookRotateSecret,
  executeWebhookShow,
  executeWebhookTest,
  executeWebhookUpdate,
} from "./commands/webhook";
import { executeWhoami } from "./commands/whoami";
import {
  escapeControlCharacters,
  isRecord,
  PLAIN_PALETTE,
  readCell,
  writeLine,
  type Palette,
} from "./output";

type Writable = {
  write: (chunk: string) => void;
};

export type ExecutableCliCommand = Exclude<
  CliCommand,
  { kind: "help" } | { kind: "version" } | { kind: "not-implemented" }
>;

type CommandKind = ExecutableCliCommand["kind"];

type CommandPath = readonly [string] | readonly [string, string];

type CommandParser = (
  args: string[],
  defaults?: CommandDefaultFlagValues,
) => ParseCliResult;

type CommandHelpGroupName =
  | "auth"
  | "config"
  | "diagnostics"
  | "fingerprint"
  | "management"
  | "metrics"
  | "release"
  | "selfhost"
  | "slack"
  | "webhook";

export type CommandFlagHelp = {
  /** The flag with its value placeholder, e.g. "--app <name>". */
  flag: string;
  summary: string;
};

export type CommandFlagSection = {
  flags: readonly CommandFlagHelp[];
  /** Section heading in help output; defaults to "Flags". */
  title?: string;
};

type CommandHelpInput = {
  description: string;
  examples?: readonly string[];
  flags?: readonly CommandFlagSection[];
  group: CommandHelpGroupName;
  usage: string;
};

export type TeamDefaultPolicy =
  | "always"
  | "app-selector"
  | "app-selector-explicit"
  | "doctor"
  | "member";

export type AppDefaultPolicy =
  | "app-show"
  | "deployment"
  | "doctor"
  | "release"
  | "release-react";

export type DeploymentDefaultPolicy =
  | "deployment-history"
  | "doctor"
  | "release"
  | "release-react";

export type CommandDefaultPolicy = {
  app?: AppDefaultPolicy;
  bundler?: true;
  deployment?: DeploymentDefaultPolicy;
  /**
   * A mutation without confirmation must ask for the target even when only one resource
   * exists.
   */
  mutatesWithoutConfirm?: true;
  platform?: true;
  /**
   * An explicit `--platform` takes the app and deployment from that platform's
   * entry of the project config only, never from the project-wide ones: for a
   * command where the flag names which app to read or change, a platform with
   * no entry must fail and not land on another platform's app.
   */
  platformScopedApp?: true;
  /**
   * Flags this command may ASK for without ever taking them from stored
   * configuration. The two are not the same permission: choosing from a list is
   * a decision the user makes now and can see, while a config default is one
   * they made earlier in another context. Destructive commands want the first
   * and must not have the second — a stale codemagic-patch.config.json must
   * never be what decides which app gets removed.
   */
  prompt?: PromptableFlag[];
  serverUrl?: true;
  team?: TeamDefaultPolicy;
};

export type CommandHelpGroup = {
  /**
   * One line naming the docs page for what these commands cannot show (a
   * webhook's payload and signature check live on the receiver). Printed on
   * the group page and on each of its commands' pages.
   */
  docs?: string;
  examples: readonly string[];
  name: CommandHelpGroupName;
  /**
   * One line pointing at a related group, for commands of this group's nouns
   * that live elsewhere (e.g. `deployment metrics` under `metrics`).
   */
  seeAlso?: string;
  summary: string;
  topics: readonly string[];
};

export type CommandHelpEntry = CommandHelpInput & {
  commandName: string;
};

/**
 * How a command's human-facing result is presented. Declared here rather than
 * written per command so one renderer serves all of them, and so a command that
 * declares nothing still gets the right SHAPE — a record is not shown as a
 * table just because no one said otherwise.
 */
export type CommandView<C = never> =
  | {
      /**
       * Something changed. Return the sentence that says what; return null when
       * the response is not recognisable enough to summarise, and the labelled
       * record is shown instead.
       */
      summarize: (result: unknown, command: C, palette?: Palette) => ActionSummary | string | null;
      kind: "action";
    }
  | {
      /** Label and source path per field, in the order they should be read. */
      fields: readonly ObjectField[];
      kind: "object";
      /** Paths left out when null; see `ObjectViewOptions`. */
      omitNullPaths?: readonly string[];
    };

type CommandRouteInput = {
  defaults?: CommandDefaultPolicy | false;
  parse?: CommandParser;
  path: CommandPath;
};

type CommandRoute = {
  defaults: CommandDefaultPolicy | false;
  parse: CommandParser;
  path: CommandPath;
};

type CommandForKind<K extends CommandKind> =
  ExecutableCliCommand extends infer Command
    ? Command extends { kind: infer Kind }
      ? K extends Kind
        ? Command
        : never
      : never
    : never;

type CommandSpecDeps = CommandDeps & {
  stdout: Writable;
};

type CommandSpecInput<
  K extends CommandKind,
  R extends readonly CommandRouteInput[],
> = {
  aliases?: string[];
  commandName: string;
  defaults: CommandDefaultPolicy | false;
  execute: (
    command: CommandForKind<K>,
    deps: CommandSpecDeps,
  ) => Promise<unknown>;
  help?: readonly CommandHelpInput[];
  kind: K;
  parse: CommandParser;
  renderTable?: (
    result: unknown,
    command: CommandForKind<K>,
    palette: Palette,
    now: number,
  ) => string;
  view?: CommandView<CommandForKind<K>>;
  /**
   * The command's success result is a server release response that may carry
   * a non-blocking `warnings` array; the CLI surfaces those entries on stderr
   * in table mode. Declared per command so results that carry a `warnings`
   * key as first-class data are never reinterpreted.
   */
  responseWarnings?: true;
  routes: R;
};

type RunnableCommandSpec<K extends CommandKind = CommandKind> = {
  aliases: string[];
  commandName: string;
  defaults: CommandDefaultPolicy | false;
  execute: (
    command: CommandForKind<K>,
    deps: CommandSpecDeps,
  ) => Promise<unknown>;
  help: readonly CommandHelpEntry[];
  kind: K;
  parse: CommandParser;
  renderTable?: (
    result: unknown,
    command: ExecutableCliCommand,
    palette: Palette,
    now: number,
  ) => string;
  view?: CommandView<never>;
  responseWarnings?: true;
  routes: readonly CommandRoute[];
};

// One definition per recurring flag so it reads the same on every help page.
const flagHelp = {
  allowFingerprintMismatch: {
    flag: "--allow-fingerprint-mismatch",
    summary: "Publish after verifying a fingerprint mismatch",
  },
  app: { flag: "--app <name>", summary: "App name" },
  sshKey: {
    flag: "--ssh-key <path>",
    summary: "Key for the first connection only",
  },
  appId: { flag: "--app-id <id>", summary: "App id (alternative to --app)" },
  deployment: { flag: "--deployment <name>", summary: "Deployment name" },
  deploymentId: {
    flag: "--deployment-id <id>",
    summary: "Deployment id (alternative to --app plus --deployment)",
  },
  disabled: {
    flag: "--disabled",
    summary: "Create the release in the disabled state",
  },
  dryRun: {
    flag: "--dry-run",
    summary: "Run local checks, packaging/signing, and server release preview without uploading",
  },
  binaryDryRun: {
    flag: "--dry-run",
    summary: "Ask the server what would change, without changing anything",
  },
  format: {
    flag: "--format <json|table>",
    summary: "Output format; piped stdout defaults to json",
  },
  label: { flag: "--label <label>", summary: "Release label, e.g. v42" },
  limit: { flag: "--limit <1-100>", summary: "Page size" },
  mandatory: {
    flag: "--mandatory",
    summary: "Mark the release as mandatory",
  },
  noDuplicateReleaseError: {
    flag: "--no-duplicate-release-error",
    summary: "Treat an identical pending release as success, not an error",
  },
  nonInteractive: {
    flag: "--non-interactive",
    summary: "Never prompt; fail when input would be needed",
  },
  offset: { flag: "--offset <0+>", summary: "Skip this many entries" },
  platform: { flag: "--platform <ios|android>", summary: "Target platform" },
  // A release command takes the platform the app records; a bare
  // --deployment-id names no app, so it needs the flag (or project config).
  releasePlatform: {
    flag: "--platform <ios|android>",
    summary:
      "Target platform (default: the app's recorded platform; must match it; needed with --deployment-id alone)",
  },
  privateKeyPath: {
    flag: "--private-key-path <path>",
    summary: "Sign the bundle with this private key",
  },
  projectRoot: {
    flag: "--project-root <path>",
    summary: "React Native project root (default: current directory)",
  },
  releaseId: {
    flag: "--release-id <id>",
    summary: "Release id (alternative to a deployment selector plus --label)",
  },
  releaseNotes: {
    flag: "--release-notes <text>",
    summary: 'Notes shown alongside the release; "" clears them',
  },
  rolloutPercentage: {
    flag: "--rollout-percentage <1-100>",
    summary: "Roll out to a percentage of devices",
  },
  serverUrl: {
    flag: "--server-url <url>",
    summary: "Update server URL (stored config is used when omitted)",
  },
  targetBinaryVersion: {
    flag: "--target-binary-version <version>",
    summary: "Binary version(s) the release targets, e.g. 1.2.3",
  },
  team: {
    flag: "--team <name>",
    summary: "Team name (auto-resolved when the server has a single team)",
  },
  teamId: { flag: "--team-id <id>", summary: "Team id (alternative to --team)" },
  token: {
    flag: "--token <token>",
    summary: "Personal access token (stored login is used when omitted)",
  },
  yes: { flag: "--yes", summary: "Skip confirmation prompts" },
} as const satisfies Record<string, CommandFlagHelp>;

// Selector and connection flags recur as whole blocks, not just single flags.
const teamSelectorFlagHelp: readonly CommandFlagHelp[] = [
  flagHelp.team,
  flagHelp.teamId,
];

const appSelectorFlags: readonly CommandFlagHelp[] = [
  flagHelp.app,
  flagHelp.appId,
  ...teamSelectorFlagHelp,
];

const deploymentSelectorFlagHelp: readonly CommandFlagHelp[] = [
  ...appSelectorFlags,
  flagHelp.deployment,
  flagHelp.deploymentId,
];

const binaryPlatformFlagHelp: CommandFlagHelp = {
  flag: "--platform <ios|android>",
  summary:
    "Use this project's app and deployment for that platform (in place of --app and --deployment)",
};

const releaseSelectorFlagHelp: readonly CommandFlagHelp[] = [
  ...deploymentSelectorFlagHelp,
  flagHelp.label,
  flagHelp.releaseId,
];

const serverFlagHelp: readonly CommandFlagHelp[] = [
  flagHelp.serverUrl,
  flagHelp.token,
];

const webhookIdFlagHelp: CommandFlagHelp = {
  flag: "--webhook-id <id>",
  summary: "Webhook id (see webhook list)",
};

const deliveryIdFlagHelp: CommandFlagHelp = {
  flag: "--delivery-id <id>",
  summary: "Delivery id (see webhook deliveries)",
};

const webhookEventFlagHelp: CommandFlagHelp = {
  flag: "--event <type>",
  summary: `Event type to receive; repeat for several (default: all). Types: ${WEBHOOK_EVENT_TYPES.join(", ")}`,
};

const WEBHOOK_FIELDS: ReadonlyArray<[label: string, path: string]> = [
  ["ID", "id"],
  ["URL", "url"],
  ["Status", "status"],
  ["Description", "description"],
  ["Events", "event_types"],
  ["Created", "created_at"],
  ["Last delivery", "last_delivery.status"],
  ["Last event", "last_delivery.event_type"],
  ["Last attempt", "last_delivery.last_attempt_at"],
  ["Last response", "last_delivery.last_response_status"],
  ["Last error", "last_delivery.last_error"],
  ["Overdue (0 attempts)", "overdue_deliveries.count"],
  ["Oldest overdue", "overdue_deliveries.oldest_due_at"],
];

// The binary_version / binary_version_prefix query pair, shared by every
// command that narrows its result to the app versions devices run.
const binaryVersionFilterFlagHelp: readonly CommandFlagHelp[] = [
  {
    flag: "--binary-version <version>",
    summary: "Only this binary version, e.g. 1.2.3",
  },
  {
    flag: "--binary-version-prefix <prefix>",
    summary: "Only versions under this prefix, e.g. 1.2",
  },
];

// The failure drill-down flags. --no-code is a bucket of its own (failures
// whose payload carried no code), never "all codes", and the help says so.
const failureReasonFlagHelp: CommandFlagHelp = {
  flag: "--reason <reason>",
  summary: "Failure reason from failure_reasons, e.g. network",
};

const failuresBucketFlagHelp: readonly CommandFlagHelp[] = [
  failureReasonFlagHelp,
  {
    flag: "--code <code>",
    summary: "Show this code's exit reasons and messages",
  },
  {
    flag: "--no-code",
    summary: "Same, for failures that carried no code (not all codes)",
  },
];

const failureEventsFlagHelp: readonly CommandFlagHelp[] = [
  failureReasonFlagHelp,
  { flag: "--code <code>", summary: "Events with this code" },
  {
    flag: "--no-code",
    summary: "Events that carried no code instead (not all codes)",
  },
  { flag: "--limit <1-100>", summary: "Events per page (server default 25)" },
  {
    flag: "--cursor <cursor>",
    summary: "Next page: the next_cursor of the previous one",
  },
];

const helpGroups: readonly CommandHelpGroup[] = [
  {
    examples: [
      "cmpatch release-react --deployment Staging --dry-run",
      "cmpatch release-react --deployment Staging --mandatory",
    ],
    name: "release",
    seeAlso: "See also: `cmpatch help metrics` for release metrics.",
    summary: "Publish, inspect, patch, promote, and roll back OTA releases.",
    topics: ["release"],
  },
  {
    examples: [
      "cmpatch app list --format table",
      "cmpatch deployment list --app MyApp --format table",
      "cmpatch team list",
      "cmpatch app transfer --app MyApp --dest-team Partner",
    ],
    name: "management",
    seeAlso:
      "See also: `cmpatch help metrics` for deployment metrics and history.",
    summary: "List teams; manage apps and deployments.",
    topics: ["management", "app", "deployment", "team"],
  },
  {
    examples: [
      "cmpatch login",
      "cmpatch member list --format table",
    ],
    name: "auth",
    summary: "Authenticate, manage tokens, and manage team members.",
    topics: ["auth", "login", "logout", "member", "role", "token", "whoami"],
  },
  {
    examples: [
      "cmpatch deployment metrics --app MyApp-iOS --deployment Staging",
      "cmpatch deployment history --app MyApp-iOS --deployment Staging",
      "cmpatch deployment timeseries --deployment Staging --range 7d",
      "cmpatch deployment monthly-active-devices --deployment Staging",
      "cmpatch deployment failures --deployment Staging --reason network",
      "cmpatch release metrics --deployment Staging --label v42",
      "cmpatch release failures --deployment Staging --label v42 --reason network",
    ],
    name: "metrics",
    summary:
      "Counters, daily time series, and failure drill-down for deployments and releases.",
    topics: ["metrics"],
  },
  {
    docs: `Payload and signature: ${WEBHOOKS_DOCS_URL}`,
    examples: [
      "cmpatch webhook create --url https://example.com/hooks/patch",
      "cmpatch webhook test --webhook-id <id>",
      "cmpatch webhook deliveries --webhook-id <id> --status failed",
    ],
    name: "webhook",
    summary:
      "Send a signed POST to your own systems when a release goes live, changes or fails.",
    topics: ["webhook"],
  },
  {
    examples: [
      "cmpatch slack connect",
      "cmpatch slack status",
      "SLACK_SIGNING_SECRET=<secret> cmpatch slack connect --slack-app-id A0123456789",
    ],
    name: "slack",
    summary:
      "Connect a Slack app to the team so /patch shows its latest releases in Slack.",
    topics: ["slack"],
  },
  {
    examples: [
      "cmpatch doctor",
      "cmpatch doctor --deployment Staging --verbose",
      "cmpatch server status",
      "cmpatch server auth",
    ],
    name: "diagnostics",
    summary: "Diagnose local setup, OTA readiness, and the server's own health.",
    topics: ["diagnostics", "server"],
  },
  {
    examples: [
      "cmpatch config set server-url https://updates.example.com",
      "cmpatch init",
      "cmpatch init --ios-app MyApp-iOS --android-app MyApp-Android --yes",
      "cmpatch wire",
      "cmpatch context",
      "cmpatch context --remote",
    ],
    name: "config",
    summary: "Store defaults, wire the SDK, and inspect the effective local context.",
    topics: ["config", "context", "init", "wire"],
  },
  {
    examples: [
      "cmpatch selfhost install ubuntu@203.0.113.7",
      "cmpatch selfhost install --ngrok",
      "cmpatch selfhost backup",
      "cmpatch selfhost upgrade ubuntu@203.0.113.7",
      "cmpatch selfhost install --fly",
      "cmpatch selfhost local-eval",
      "cmpatch demo",
    ],
    name: "selfhost",
    summary: "Install and maintain your own update server.",
    topics: ["selfhost", "demo"],
  },
  {
    examples: [
      "cmpatch fingerprint --platform ios --format json",
      "cmpatch fingerprint --artifact app-release.aab --format json",
      "cmpatch binary register --artifact build/App.ipa",
      "cmpatch binary list --platform ios",
      "cmpatch debug ios",
    ],
    name: "fingerprint",
    summary: "Compute and register native fingerprints, and inspect device update logs.",
    topics: ["fingerprint", "binary"],
  },
] as const;

const commandSpecs: RunnableCommandSpec[] = [
  commandSpec({
    aliases: ["config get", "config list", "config set", "config unset"],
    commandName: "config",
    defaults: false,
    execute: executeConfigCommand,
    kind: "config",
    help: [
      {
        description: "Print one user default.",
        group: "config",
        usage: "cmpatch config get <server-url|team|team-id>",
      },
      {
        description: "List user defaults.",
        group: "config",
        usage: "cmpatch config list",
      },
      {
        description: "Store a user default.",
        group: "config",
        usage: "cmpatch config set team-id <id>",
      },
      {
        description: "Remove a user default.",
        group: "config",
        usage: "cmpatch config unset <server-url|team|team-id>",
      }
    ],
    parse: (args) => parseRawArgvCommand(args, "config"),
    routes: [{ path: ["config"] }],
  }),
  commandSpec({
    commandName: "context",
    defaults: false,
    execute: executeContextCommand,
    kind: "context",
    help: [
      {
        description:
          "Show effective local context; --remote adds server-provided SDK configuration.",
        flags: [
          {
            flags: [
              flagHelp.projectRoot,
              {
                flag: "--remote",
                summary: "Also fetch server-provided SDK configuration",
              },
              flagHelp.token,
            ],
          },
        ],
        group: "config",
        usage: "cmpatch context [flags]",
      }
    ],
    parse: (args) => parseContext(args),
    routes: [{ path: ["context"] }],
  }),
  commandSpec({
    commandName: "init",
    view: { kind: "action", summarize: summarizeInit },
    defaults: false,
    execute: executeInitCommand,
    kind: "init",
    help: [
      {
        description: `Initialize ${PRODUCT_NAME} for this project: connect a server, team, app and deployment per platform, then wire the SDK. With no server URL configured, asks whether to use the hosted service or a server you host. Runs as an interactive wizard; pass flags to script it. Also accepts every \`cmpatch wire\` flag; see \`cmpatch wire --help\`.`,
        examples: [
          "cmpatch init",
          "cmpatch init --ios-app MyApp-iOS --android-app MyApp-Android --yes",
          "cmpatch init --skip-wire",
        ],
        flags: [
          {
            flags: [
              flagHelp.serverUrl,
              { flag: "--ios-app <name>", summary: "App name for iOS" },
              {
                flag: "--android-app <name>",
                summary: "App name for Android",
              },
              {
                flag: "--deployment <name>",
                summary: "Default deployment to store",
              },
              { flag: "--skip-wire", summary: "Connect only; do not wire the SDK" },
              { flag: "--dry-run", summary: "Plan everything, write nothing" },
              flagHelp.projectRoot,
              flagHelp.yes,
              flagHelp.nonInteractive,
            ],
          },
        ],
        group: "config",
        usage: "cmpatch init [flags]",
      }
    ],
    parse: (args) => parseRawArgvCommand(args, "init"),
    routes: [{ path: ["init"] }],
  }),
  commandSpec({
    commandName: "wire",
    defaults: false,
    execute: executeWireCommand,
    kind: "wire",
    help: [
      {
        description:
          "Wire the SDK into the connected app: install the package, set the deployment key and URLs, hook native bundle selection, and export the root through Patch.wrap. Previews the plan and asks before changing files.",
        examples: [
          "cmpatch wire",
          "cmpatch wire --dry-run --diff",
          "cmpatch wire --yes --allow-dirty --pod-install",
        ],
        flags: [
          {
            flags: [
              flagHelp.platform,
              flagHelp.projectRoot,
              { flag: "--dry-run", summary: "Plan and preview only; change nothing" },
              { flag: "--diff", summary: "Show the file diffs the plan would apply" },
              { flag: "--skip-js", summary: "Leave the JavaScript root alone (custom bootstrap)" },
              { flag: "--pod-install", summary: "Run pod install after the iOS changes (CocoaPods projects)" },
              { flag: "--no-pod-install", summary: "Do not run pod install, and do not ask" },
              {
                flag: "--replace-destination",
                summary: "Replace a deployment key/URL group that points elsewhere",
              },
              { flag: "--allow-dirty", summary: "Apply with uncommitted changes in the working tree (non-interactive)" },
              {
                flag: "--native-projects <generated|maintained>",
                summary: "Whether Expo prebuild generates native directories (overrides automatic detection)",
              },
              flagHelp.token,
              flagHelp.yes,
              flagHelp.nonInteractive,
            ],
          },
        ],
        group: "config",
        usage: "cmpatch wire [flags]",
      },
    ],
    parse: (args) => parseRawArgvCommand(args, "wire"),
    renderTable: (result, _command, palette) => renderWireResult(result as WireResult, palette),
    routes: [{ path: ["wire"] }],
  }),
  commandSpec({
    commandName: "demo",
    defaults: false,
    execute: executeDemoCommand,
    kind: "demo",
    help: [
      {
        description:
          "Build the on-device demo against the local evaluation stack, then publish an OTA fix you watch apply on a simulator or emulator.",
        examples: ["cmpatch demo", "cmpatch demo --platform ios --checkout ."],
        flags: [
          {
            flags: [
              {
                flag: "--checkout <path>",
                summary:
                  "Use the demo app in this checkout instead of discovering one",
              },
              flagHelp.platform,
              flagHelp.nonInteractive,
            ],
          },
        ],
        group: "selfhost",
        usage: "cmpatch demo [flags]",
      },
    ],
    parse: (args) => parseRawArgvCommand(args, "demo"),
    routes: [{ path: ["demo"] }],
  }),
  commandSpec({
    aliases: [
      "selfhost backup",
      "selfhost install",
      "selfhost local-eval",
      "selfhost restore",
      "selfhost upgrade",
    ],
    commandName: "selfhost",
    defaults: false,
    execute: executeSelfhostCommand,
    kind: "selfhost",
    help: [
      {
        description:
          "Install the server on a machine you own, over ssh. Checks the machine, sets up Docker, git, and curl if they are missing, and runs the installer. With --ngrok it installs on this machine instead, reachable at the free https:// address of your ngrok account — no domain, DNS records, or open ports — for testing with your own app. With --fly it deploys onto Fly.io from this machine instead; see the Fly flags.",
        examples: [
          "cmpatch selfhost install ubuntu@203.0.113.7",
          "cmpatch selfhost install --ngrok",
          "cmpatch selfhost install --fly",
          "cmpatch selfhost install --fly --register --company \"Acme Corp\" --external-database",
        ],
        flags: [
          {
            flags: [
              {
                flag: "--api-domain <domain>",
                summary: "The domain your apps and dashboard will use",
              },
              {
                flag: "--database-url <url>",
                summary: "Postgres connection string for a database you already run. The database on the server is the default",
              },
              {
                flag: "--storage-domain <domain>",
                summary:
                  "Where downloads are served (default: storage.<api-domain> on a zone apex, storage-<api-domain> on a subdomain)",
              },
              { flag: "--email <email>", summary: "The admin's email address" },
              { flag: "--oauth-provider <provider>", summary: "Sign-in provider: github, bitbucket, or gitlab (inferred from credentials when supplied)" },
              { flag: "--bitbucket-oauth-client-id <id>", summary: "Bitbucket Cloud OAuth consumer key (or BITBUCKET_OAUTH_CLIENT_ID)" },
              { flag: "--bitbucket-oauth-client-secret <secret>", summary: "Bitbucket Cloud OAuth consumer secret (or BITBUCKET_OAUTH_CLIENT_SECRET)" },
              { flag: "--gitlab-oauth-client-id <id>", summary: "GitLab OAuth application ID (or GITLAB_OAUTH_CLIENT_ID)" },
              { flag: "--gitlab-oauth-client-secret <secret>", summary: "GitLab OAuth application secret (or GITLAB_OAUTH_CLIENT_SECRET)" },
              { flag: "--gitlab-oauth-base-url <url>", summary: "Self-managed GitLab origin, for example https://gitlab.example.com (or GITLAB_OAUTH_BASE_URL; default gitlab.com)" },
              {
                flag: "--github-oauth-client-id <id>",
                summary: "GitHub OAuth app client ID (or GITHUB_OAUTH_CLIENT_ID)",
              },
              {
                flag: "--github-oauth-client-secret <secret>",
                summary: "GitHub OAuth app client secret (or GITHUB_OAUTH_CLIENT_SECRET)",
              },
              {
                flag: "--install-docker",
                summary: "Install Docker on the server (with --ngrok, on this machine) without asking",
              },
              {
                flag: "--install-git",
                summary: "Install git on the server without asking",
              },
              {
                flag: "--install-curl",
                summary: "Install curl on the server without asking",
              },
              {
                flag: "--image <ref>",
                summary: "Run this server image instead of the latest release's published one",
              },
              {
                flag: "--build-from-source",
                summary:
                  "Build the server image on the server instead of pulling it (needs about 2 GB of memory and 20 minutes)",
              },
              {
                flag: "--resume",
                summary: "Continue an install that was interrupted",
              },
              {
                flag: "--repair",
                summary: "Correct a setting that was wrong, then continue",
              },
              {
                flag: "--start-over",
                summary: "Discard the attempt and start fresh (with --discard-data)",
              },
              {
                flag: "--discard-data",
                summary:
                  "Confirm that --start-over, or a start-over chosen from the recovery menu, may delete the server's data",
              },
              {
                flag: "--yes",
                summary:
                  "Skip the confirmations that do not delete anything, such as the Cloudflare rule check",
              },
              {
                flag: "--no-telemetry",
                summary:
                  "Do not send the daily anonymous usage report (aggregate counts only); writes SERVER_TELEMETRY=false on a first install, with --ngrok or --fly too, and with --repair. Also skips the optional \"How did you hear about us?\" question after a first install",
              },
              flagHelp.sshKey,
              flagHelp.nonInteractive,
            ],
          },
          {
            title: "Fly",
            flags: [
              { flag: "--fly", summary: "Deploy onto Fly.io from this machine. Does not take user@vps." },
              { flag: "--company <name>", summary: "Company name the app and buckets are derived from" },
              { flag: "--fly-region <code>", summary: "Fly region code, such as iad or lhr" },
              { flag: "--fly-org <slug>", summary: "Fly organization slug, when this login can see more than one" },
              { flag: "--database-url <url>", summary: "Use this Postgres URL instead of creating one (or set DATABASE_URL)" },
              { flag: "--create-database", summary: "Create a suspendable Postgres machine on Fly" },
              { flag: "--register", summary: "Record an existing Fly install on this machine without creating anything; a run that cannot ask needs --company and --database-app or --external-database" },
              { flag: "--database-app <name>", summary: "With --register: the Postgres app cmpatch created for this install" },
              { flag: "--external-database", summary: "With --register: Patch uses a database cmpatch did not create" },
              { flag: "--install-flyctl", summary: "Install flyctl on this machine without asking (needed by a scripted run when it is missing)" },
              { flag: "--install-tigris", summary: "Install the Tigris CLI on this machine without asking (needed by a scripted run when it is missing)" },
              { flag: "--image <ref>", summary: "With --fly: deploy this server image instead of the newest release's published one" },
              { flag: "--build-from-source", summary: "With --fly: build the newest release on Fly's remote builder instead of deploying its published image" },
            ],
          },
          {
            title: "On this machine, through ngrok",
            flags: [
              {
                flag: "--ngrok",
                summary:
                  "Install on this machine, reachable at your ngrok account's https:// address (NGROK_AUTHTOKEN, or asked for); takes --email, the sign-in flags, --no-telemetry, and the ones below",
              },
              {
                flag: "--ngrok-domain <domain>",
                summary:
                  "With --ngrok: the domain to install on, instead of whichever address ngrok picks. Takes your account's own dev domain (under Domains in the ngrok dashboard, free plans included) or one a paid plan has reserved, for example while the dev domain is busy with another agent",
              },
              {
                flag: "--checkout <path>",
                summary:
                  "With --ngrok: run from this checkout of the repository instead of the copy the CLI keeps",
              },
              {
                flag: "--start-docker",
                summary: "With --ngrok: start Docker on this machine without asking",
              },
            ],
          },
          {
            title: "DNS setup",
            flags: [
              { flag: "--dns-setup <auto|manual|cloudflare|domain-connect>", summary: "Choose DNS automation; auto offers Cloudflare, or Domain Connect where the provider advertises the Patch template, and stays manual without prompts. Cloudflare uses CMPATCH_DNS_CLOUDFLARE_API_TOKEN." },
              { flag: "--public-ip <address>", summary: "The public IPv4 address the DNS records point at, for a server that cannot report its own (behind NAT, IPv6-only)." },
            ],
          },
          {
            title: "External storage (first install)",
            flags: [
              { flag: "--storage-mode <bundled|r2|s3|gcs>", summary: "Storage provider (default bundled); R2 uses a Cloudflare custom domain" },
              { flag: "--storage-setup <automatic|guided>", summary: "Create new resources or follow console setup; complete runtime settings skip creation" },
              { flag: "--download-domain <domain>", summary: "External CDN viewer hostname" },
              { flag: "--s3-bucket <name>", summary: "Public S3/R2 bucket (or S3_BUCKET)" },
              { flag: "--s3-internal-bucket <name>", summary: "Distinct private S3/R2 bucket (or S3_INTERNAL_BUCKET)" },
              { flag: "--s3-region <region>", summary: "S3 region (or S3_REGION); R2 uses auto" },
              { flag: "--s3-endpoint <url>", summary: "Explicit S3-compatible HTTPS endpoint (or S3_ENDPOINT)" },
              { flag: "--s3-force-path-style <true|false>", summary: "Explicit S3 addressing (or S3_FORCE_PATH_STYLE)" },
              { flag: "--s3-access-key-id <id>", summary: "Runtime object access key (prefer S3_ACCESS_KEY_ID)" },
              { flag: "--s3-secret-access-key <secret>", summary: "Runtime object secret (prefer S3_SECRET_ACCESS_KEY)" },
              { flag: "--gcs-public-bucket <name>", summary: "Public GCS bucket (or GCS_PUBLIC_BUCKET)" },
              { flag: "--gcs-internal-bucket <name>", summary: "Private GCS bucket (or GCS_INTERNAL_BUCKET)" },
              { flag: "--gcs-credentials-file <path>", summary: "Runtime service-account JSON (or GCS_CREDENTIALS_FILE)" },
              { flag: "--gcp-project <id>", summary: "Project for interactive GCS setup (or GOOGLE_CLOUD_PROJECT)" },
              { flag: "--gcs-location <location>", summary: "New GCS bucket location (or GCS_LOCATION)" },
              { flag: "--gcp-account <email>", summary: "Explicit gcloud setup account (or CMPATCH_GCP_ACCOUNT)" },
              { flag: "--aws-profile <name>", summary: "Explicit AWS setup profile (or AWS_PROFILE)" },
              { flag: "--cloudflare-account-id <id>", summary: "R2 setup account (or CLOUDFLARE_ACCOUNT_ID)" },
              { flag: "--r2-setup-token <token>", summary: "Disposable account token (prefer CMPATCH_R2_SETUP_TOKEN)" },
              { flag: "--aws-setup-access-key-id <id>", summary: "Disposable IAM key (prefer CMPATCH_AWS_SETUP_ACCESS_KEY_ID)" },
              { flag: "--aws-setup-secret-access-key <secret>", summary: "Disposable IAM secret (prefer CMPATCH_AWS_SETUP_SECRET_ACCESS_KEY)" },
              { flag: "--gcp-setup-credentials-file <path>", summary: "Disposable JSON key (or CMPATCH_GCP_SETUP_CREDENTIALS_FILE)" },
              { flag: "--public-base-url <url>", summary: "Complete final download URL (or PUBLIC_BASE_URL)" },
              { flag: "--skip-storage-check", summary: "Skip the on-server script check; CLI verification still runs" },
            ],
          },
          {
            flags: [
              {
                flag: "--cloudflare",
                summary: "Serve downloads through Cloudflare",
              },
              {
                flag: "--cloudflare-api-token <token>",
                summary: "Cloudflare token with Cache Purge (or CLOUDFLARE_API_TOKEN)",
              },
              {
                flag: "--cloudflare-zone-id <id>",
                summary: "Cloudflare zone id for the download domain",
              },
              {
                flag: "--cloudfront",
                summary: "Serve downloads through CloudFront",
              },
              {
                flag: "--cloudfront-distribution-id <id>",
                summary: "CloudFront distribution id",
              },
              {
                flag: "--cloudfront-access-key-id <id>",
                summary: "Purge key id (or CLOUDFRONT_ACCESS_KEY_ID)",
              },
              {
                flag: "--cloudfront-secret-access-key <secret>",
                summary: "Purge key secret (or CLOUDFRONT_SECRET_ACCESS_KEY)",
              },
              {
                flag: "--storage-origin-domain <domain>",
                summary: "Hostname CloudFront fetches from (default: origin-<storage-domain>)",
              },
              {
                flag: "--cloudfront-origin-verify-secret <secret>",
                summary:
                  "Header value an existing distribution already sends (default: generated)",
              },
            ],
            title: "CDN",
          },
        ],
        group: "selfhost",
        usage: "cmpatch selfhost install [flags] [user@vps]",
      },
      {
        description:
          "Upgrade the server to the latest release. Shows the plan and asks before it changes anything (--yes skips the question; a run that cannot ask needs it). Moves the server's copy of the source to the newest server release tag (refusing a move backwards, and a database that already has migrations the release does not know), backs up, then pulls that release's published image and restarts; a failure before the restart puts the source and image settings back. An install still on the default branch (every install from before published images) is moved onto the release tag and its published image the same way, and refused when the branch is newer than the release; --build-from-source keeps fast-forwarding and rebuilding it instead. On a Fly install recorded on this machine it snapshots the database when cmpatch created it, writes a ROLLBACK.md under codemagic-patch-backups/ and deploys the release; --tag and --redeploy are Fly-only, and --local-image, --skip-smoke, --skip-schema-check, --i-have-a-backup and --ssh-key do not apply there.",
        examples: [
          "cmpatch selfhost upgrade ubuntu@203.0.113.7",
          "cmpatch selfhost upgrade --tag codemagic-patch-server-v0.8.0",
        ],
        flags: [
          {
            flags: [
              {
                flag: "--tag <tag>",
                summary: "Fly: deploy this codemagic-patch-server-v* release instead of the newest",
              },
              {
                flag: "--redeploy",
                summary: "Fly: deploy even when the app already runs that release",
              },
              {
                flag: "--image <ref>",
                summary: "Run this server image instead of the release's published one",
              },
              {
                flag: "--build-from-source",
                summary: "Build the server image on the server from the release's source instead of pulling it",
              },
              {
                flag: "--local-image",
                summary: "Use --image from this host, without pulling",
              },
              {
                flag: "--i-have-a-backup",
                summary: "Skip the automatic pre-upgrade backup",
              },
              { flag: "--skip-smoke", summary: "Skip the post-upgrade check" },
              {
                flag: "--skip-schema-check",
                summary:
                  "Upgrade without the target image's check of the server's database for migrations it does not know (unsafe; for a database the check cannot read, or an image from before the check)",
              },
              {
                flag: "--yes",
                summary:
                  "Skip the confirmation before the upgrade changes anything; required when the run cannot ask",
              },
              flagHelp.sshKey,
              flagHelp.nonInteractive,
            ],
          },
        ],
        group: "selfhost",
        usage: "cmpatch selfhost upgrade [flags] [user@vps]",
      },
      {
        description:
          "Save a snapshot of the server. On an ssh server, publishing pauses briefly while it is taken. On a Fly install recorded on this machine it dumps the database while Patch keeps running and saves it under codemagic-patch-backups/; --download and --ssh-key do not apply there.",
        flags: [
          {
            flags: [
              {
                flag: "--download",
                summary: "Also copy the backup to this machine",
              },
              flagHelp.yes,
              flagHelp.sshKey,
              flagHelp.nonInteractive,
            ],
          },
        ],
        group: "selfhost",
        usage: "cmpatch selfhost backup [flags] [user@vps]",
      },
      {
        description:
          "Replace the server's data with a backup. Asks which backup, and takes a safety backup of the current data first. On a Fly install recorded on this machine (no user@vps), it restores a Fly backup from codemagic-patch-backups/ in the current directory, or a folder you name: it uploads the dump while Patch runs, holds Patch (fly scale count 0), snapshots the database volume, replaces the database, checks it and deploys the live image again, writing each step and the finish and undo recipes to a restore record. The server version does not change. --restore-env, --smoke, --skip-smoke and --ssh-key do not apply there.",
        flags: [
          {
            flags: [
              {
                flag: "--restore-env",
                summary: "Also restore the settings file",
              },
              {
                flag: "--smoke",
                summary: "Run the publish check (needs an older access token)",
              },
              {
                flag: "--skip-smoke",
                summary: "Skip the publish check (the default)",
              },
              flagHelp.yes,
              flagHelp.sshKey,
              flagHelp.nonInteractive,
            ],
          },
        ],
        group: "selfhost",
        usage: "cmpatch selfhost restore [backup] [user@vps]",
      },
      {
        description:
          "Run the evaluation stack on this machine with Docker, to try the product. Not a deployment: sign-in is disabled and nothing is reachable beyond localhost. `up` (the default) starts or re-checks the stack, `down` stops it, `status` shows it.",
        flags: [
          {
            flags: [
              {
                flag: "--checkout <path>",
                summary:
                  "Run from this checkout of the repository instead of the copy the CLI keeps",
              },
              {
                flag: "--install-docker",
                summary: "Install Docker on this machine without asking",
              },
              {
                flag: "--start-docker",
                summary: "Start Docker on this machine without asking",
              },
              {
                flag: "--delete-data",
                summary: "With down: also delete the stack's database and stored bundles",
              },
              flagHelp.nonInteractive,
            ],
          },
        ],
        group: "selfhost",
        usage: "cmpatch selfhost local-eval [up|down|status] [flags]",
      },
    ],
    parse: (args) => parseRawArgvCommand(args, "selfhost"),
    routes: [{ path: ["selfhost"] }],
  }),
  commandSpec({
    commandName: "slack connect",
    view: { kind: "action", summarize: summarizeSlackConnected },
    defaults: { serverUrl: true, team: "always" },
    execute: executeSlackConnect,
    kind: "slack-connect",
    help: [
      {
        description:
          "Create the team's Slack app (Slack's Manifest API, with an App Configuration token), install it in your browser, and register its app id and signing secret with the server. The server's URL must be public https://, since Slack sends /patch there. It prints the install URL and waits for you to approve it in the browser, even under --non-interactive; if the install is denied, times out or does not finish, it deletes the app it created. With --slack-app-id and a signing secret it registers an app you already have instead, which is also how a signing secret is rotated. Needs a browser login (not --token).",
        examples: [
          "cmpatch slack connect",
          "SLACK_CONFIG_TOKEN=<token> cmpatch slack connect --non-interactive",
          "SLACK_SIGNING_SECRET=<secret> cmpatch slack connect --slack-app-id A0123456789",
        ],
        flags: [
          {
            flags: [
              {
                flag: "--config-token <token>",
                summary:
                  "Slack App Configuration Access Token: api.slack.com/apps → Generate Token → Copy (or SLACK_CONFIG_TOKEN)",
              },
              {
                flag: "--slack-app-id <id>",
                summary: "Register this existing Slack app instead of creating one (needs its signing secret)",
              },
              {
                flag: "--signing-secret <secret>",
                summary:
                  "With --slack-app-id: the app's signing secret, api.slack.com/apps → Basic Information (or SLACK_SIGNING_SECRET, which keeps it off the command line)",
              },
              {
                flag: "--slack-team-id <id>",
                summary: "With --slack-app-id: the Slack workspace id (T…) the app is installed in",
              },
              {
                flag: "--recreate",
                summary: "Replace the Slack app the team already has connected",
              },
              ...teamSelectorFlagHelp,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "slack",
        usage: "cmpatch slack connect [flags]",
      },
    ],
    parse: parseSlackConnect,
    routes: [{ path: ["slack", "connect"] }],
  }),
  commandSpec({
    commandName: "slack status",
    view: { kind: "action", summarize: summarizeSlackStatus },
    defaults: { serverUrl: true, team: "always" },
    execute: executeSlackStatus,
    kind: "slack-status",
    help: [
      {
        description:
          "Show whether the team has a Slack app connected, with its app id and Slack workspace id.",
        flags: [{ flags: [...teamSelectorFlagHelp, flagHelp.format, ...serverFlagHelp] }],
        group: "slack",
        usage: "cmpatch slack status [flags]",
      },
    ],
    parse: parseSlackStatus,
    routes: [{ path: ["slack", "status"] }],
  }),
  commandSpec({
    commandName: "slack disconnect",
    view: { kind: "action", summarize: summarizeSlackDisconnected },
    defaults: { serverUrl: true, team: "always" },
    execute: executeSlackDisconnect,
    kind: "slack-disconnect",
    help: [
      {
        description: `Remove the team's Slack app from the server (confirms unless --yes); /patch stops answering. The app itself stays in Slack until you delete it at ${SLACK_APPS_SETTINGS_URL}.`,
        flags: [
          {
            flags: [
              ...teamSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "slack",
        usage: "cmpatch slack disconnect [flags]",
      },
    ],
    parse: parseSlackDisconnect,
    routes: [{ path: ["slack", "disconnect"] }],
  }),
  commandSpec({
    commandName: "slack manifest",
    view: { kind: "action", summarize: summarizeSlackManifest },
    defaults: { serverUrl: true },
    execute: executeSlackManifest,
    kind: "slack-manifest",
    help: [
      {
        description:
          "Print the Slack app manifest for this server, its /patch Request URL, and a link that opens Slack's create-app form with the manifest filled in. Sends nothing.",
        flags: [{ flags: [flagHelp.format, flagHelp.serverUrl] }],
        group: "slack",
        usage: "cmpatch slack manifest [flags]",
      },
    ],
    parse: parseSlackManifest,
    routes: [{ path: ["slack", "manifest"] }],
  }),
  commandSpec({
    commandName: "team list",
    // No team default: this is how a user discovers which teams exist.
    defaults: { serverUrl: true },
    execute: executeTeamList,
    kind: "team-list",
    help: [
      {
        description: "List the teams you can see.",
        flags: [{ flags: [flagHelp.format, ...serverFlagHelp] }],
        group: "management",
        usage: "cmpatch team list [flags]",
      }
    ],
    parse: parseTeamList,
    renderTable: (result) =>
      renderTableOrEmpty(
        result,
        "teams",
        "No teams found.",
        ["ID", "NAME"],
        (team) => [readCell(team, "id", ""), readCell(team, "name", "")],
      ),
    routes: [{ path: ["team", "list"] }],
  }),
  commandSpec({
    commandName: "team show",
    view: {
      fields: [
        ["Name", "team.name"],
        ["Team ID", "team.id"],
        ["Status", "team.status"],
        ["Created", "team.created_at"],
        ["Updated", "team.updated_at"],
      ],
      kind: "object",
    },
    defaults: { serverUrl: true, team: "always" },
    execute: executeTeamShow,
    kind: "team-show",
    help: [
      {
        description:
          "Show team details. Without a selector, shows the stored default team or the only team you can see.",
        flags: [{ flags: [...teamSelectorFlagHelp, flagHelp.format, ...serverFlagHelp] }],
        group: "management",
        usage: "cmpatch team show [--team <name> | --team-id <id>] [flags]",
      }
    ],
    parse: parseTeamShow,
    routes: [{ path: ["team", "show"] }],
  }),
  commandSpec({
    commandName: "team access",
    view: { fields: TEAM_ACCESS_FIELDS, kind: "object" },
    defaults: { serverUrl: true, team: "always" },
    execute: executeTeamAccess,
    kind: "team-access",
    help: [
      {
        description:
          "Show your own roles and permissions on a team, and on each app of it you hold a role on, as the server grants them. Without a selector, uses the stored default team or the only team you can see.",
        examples: [
          "cmpatch team access",
          "cmpatch team access --team-id team_123 --format json",
        ],
        flags: [{ flags: [...teamSelectorFlagHelp, flagHelp.format, ...serverFlagHelp] }],
        group: "management",
        usage: "cmpatch team access [--team <name> | --team-id <id>] [flags]",
      },
    ],
    parse: parseTeamAccess,
    routes: [{ path: ["team", "access"] }],
  }),
  commandSpec({
    commandName: "role list",
    defaults: { serverUrl: true },
    execute: executeRoleList,
    kind: "role-list",
    help: [
      {
        description: "List team roles and the permissions each grants.",
        examples: ["cmpatch role list", "cmpatch role list --format json"],
        flags: [{ flags: [flagHelp.format, ...serverFlagHelp] }],
        group: "auth",
        usage: "cmpatch role list [flags]",
      },
    ],
    parse: parseRoleList,
    renderTable: (result) =>
      renderTableOrEmpty(
        result,
        "roles",
        "No roles found.",
        ["KEY", "NAME", "PERMISSIONS"],
        (role) => [
          readCell(role, "key", ""),
          readCell(role, "display_name", ""),
          Array.isArray(role.permissions) ? role.permissions.join(", ") : "-",
        ],
      ),
    routes: [{ path: ["role", "list"] }],
  }),
  commandSpec({
    commandName: "app create",
    view: {
      kind: "action",
      summarize: (result, command) => {
        const platform = readAppResultPlatform(result);
        return platform === null
          ? `Created app ${command.name}`
          : `Created app ${command.name} for ${platform}`;
      },
    },
    defaults: { prompt: ["name"], serverUrl: true, team: "always" },
    execute: executeAppCreate,
    kind: "app-create",
    help: [
      {
        description: "Create an app in a team.",
        flags: [
          {
            flags: [
              { flag: "--name <name>", summary: "App name" },
              {
                flag: "--platform <ios|android>",
                summary: "Platform the app ships; release commands then take it from the app",
              },
              {
                flag: "--require-code-signing",
                summary: "Only accept signed bundles for this app",
              },
              ...teamSelectorFlagHelp,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage: "cmpatch app create --name <name> [--platform <ios|android>] [flags]",
      }
    ],
    parse: parseAppCreate,
    routes: [{ path: ["app", "create"] }],
  }),
  commandSpec({
    commandName: "app list",
    defaults: { serverUrl: true, team: "always" },
    execute: executeAppList,
    kind: "app-list",
    help: [
      {
        description:
          "List apps in a team. --all-frameworks lists every app, not only React Native ones.",
        examples: [
          "cmpatch app list",
          "cmpatch app list --platform ios",
          "cmpatch app list --all-frameworks --format json",
        ],
        flags: [
          {
            flags: [
              ...teamSelectorFlagHelp,
              {
                flag: "--platform <ios|android>",
                summary: "Only apps that record this platform",
              },
              {
                flag: "--all-frameworks",
                summary: "Every app in the team, not only React Native apps",
              },
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage: "cmpatch app list [--platform <ios|android>] [--all-frameworks] [flags]",
      }
    ],
    parse: parseAppList,
    // No FRAMEWORK column by default: executeAppList asks the server for this
    // CLI's apps only, so every row would say the same thing. With
    // --all-frameworks the rows differ, and the column says which is which.
    renderTable: (result, command) =>
      command.allFrameworks === true
        ? renderTableOrEmpty(
            result,
            "apps",
            "No apps found.",
            ["ID", "NAME", "FRAMEWORK", "PLATFORM", "CODE SIGNING"],
            (app) => [
              readCell(app, "id", ""),
              readCell(app, "name", ""),
              readCell(app, "framework"),
              readCell(app, "platform"),
              readBooleanCell(app, "require_code_signing"),
            ],
          )
        : renderTableOrEmpty(
            result,
            "apps",
            "No apps found. Create one with `cmpatch app create --name <name>`.",
            ["ID", "NAME", "PLATFORM", "CODE SIGNING"],
            (app) => [
              readCell(app, "id", ""),
              readCell(app, "name", ""),
              readCell(app, "platform"),
              readBooleanCell(app, "require_code_signing"),
            ],
          ),
    routes: [{ path: ["app", "list"] }],
  }),
  commandSpec({
    commandName: "app remove",
    view: { kind: "action", summarize: summarizeDeletion },
    defaults: { prompt: ["app"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeAppRemove,
    kind: "app-remove",
    help: [
      {
        description: "Delete an app (confirms unless --yes).",
        flags: [
          {
            flags: [
              ...appSelectorFlags,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage: "cmpatch app remove (--app <name> | --app-id <id>) [flags]",
      }
    ],
    parse: parseAppRemove,
    routes: [{ path: ["app", "remove"] }],
  }),
  commandSpec({
    commandName: "app transfer",
    view: { kind: "action", summarize: summarizeTransfer },
    defaults: { prompt: ["app"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeAppTransfer,
    kind: "app-transfer",
    help: [
      {
        description:
          "Move an app and its deployments to another team. Confirms unless --yes; without --dest-team or --dest-team-id, offers the other teams.",
        flags: [
          {
            flags: [
              ...appSelectorFlags,
              {
                flag: "--dest-team <name>",
                summary: "Team to move the app to",
              },
              {
                flag: "--dest-team-id <id>",
                summary: "Destination team id (alternative to --dest-team)",
              },
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage:
          "cmpatch app transfer (--app <name> | --app-id <id>) (--dest-team <name> | --dest-team-id <id>) [flags]",
      }
    ],
    parse: parseAppTransfer,
    routes: [{ path: ["app", "transfer"] }],
  }),
  commandSpec({
    commandName: "app rename",
    view: {
      kind: "action",
      summarize: (_result, command) => `Renamed app to ${command.name}`,
    },
    defaults: { mutatesWithoutConfirm: true, prompt: ["app", "newName"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeAppRename,
    kind: "app-rename",
    help: [
      {
        description: "Rename an app.",
        flags: [
          {
            flags: [
              ...appSelectorFlags,
              { flag: "--new-name <name>", summary: "New app name" },
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage:
          "cmpatch app rename (--app <name> | --app-id <id>) --new-name <name> [flags]",
      }
    ],
    parse: parseAppRename,
    routes: [{ path: ["app", "rename"] }],
  }),
  commandSpec({
    commandName: "app setting",
    // The read (no setting flag) and the update both answer `{ app }`, so the
    // same row serves both: the value now, or the value just set.
    view: {
      fields: [
        ["Name", "app.name"],
        ["App ID", "app.id"],
        ["Platform", "app.platform"],
        ["Code signing", "app.require_code_signing"],
      ],
      kind: "object",
    },
    defaults: { mutatesWithoutConfirm: true, prompt: ["app"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeAppSetting,
    kind: "app-setting",
    help: [
      {
        description:
          "View app settings, or update them with --platform or --require-code-signing.",
        examples: [
          "cmpatch app setting --app MyApp-iOS",
          "cmpatch app setting --app MyApp-iOS --platform ios",
          'cmpatch app setting --app MyApp-iOS --platform ""',
          "cmpatch app setting --app MyApp-iOS --require-code-signing=true",
        ],
        flags: [
          {
            flags: [
              ...appSelectorFlags,
              {
                flag: "--platform <ios|android>",
                summary: 'Set the platform the app ships; "" clears it',
              },
              {
                flag: "--require-code-signing=<true|false>",
                summary: "Set whether bundles must be signed (omit to view the current value)",
              },
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage:
          "cmpatch app setting (--app <name> | --app-id <id>) [--platform <ios|android>] [--require-code-signing=<true|false>] [flags]",
      }
    ],
    parse: parseAppSetting,
    routes: [{ path: ["app", "setting"] }],
  }),
  commandSpec({
    commandName: "app show",
    view: {
      fields: [
        ["Name", "app.name"],
        ["App ID", "app.id"],
        // Dropped by the object view when the server returned none, which is
        // how an app created before the field existed reads.
        ["Framework", "app.framework"],
        ["Platform", "app.platform"],
        ["Code signing", "app.require_code_signing"],
      ],
      kind: "object",
    },
    defaults: { serverUrl: true, team: "app-selector", app: "app-show" },
    execute: executeAppShow,
    kind: "app-show",
    help: [
      {
        description: "Show app details.",
        flags: [{ flags: [...appSelectorFlags, ...serverFlagHelp] }],
        group: "management",
        usage: "cmpatch app show (--app <name> | --app-id <id>) [flags]",
      }
    ],
    parse: parseAppShow,
    routes: [{ path: ["app", "show"] }],
  }),
  commandSpec({
    commandName: "deployment clear",
    view: {
      kind: "action",
      summarize: (_result, command) =>
        "Cleared release history, registered binary versions and their embedded bundles for " +
        deploymentLabel(command.deployment),
    },
    defaults: { prompt: ["app", "deployment"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeDeploymentClear,
    kind: "deployment-clear",
    help: [
      {
        description:
          "Clear release history, registered binary versions and their embedded bundles.",
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage: "cmpatch deployment clear --deployment <name> [flags]",
      }
    ],
    parse: parseDeploymentClear,
    routes: [{ path: ["deployment", "clear"] }],
  }),
  commandSpec({
    commandName: "deployment create",
    view: {
      kind: "action",
      summarize: (_result, command) => `Created deployment ${command.name}`,
    },
    defaults: { mutatesWithoutConfirm: true, prompt: ["name"], serverUrl: true, team: "app-selector", app: "deployment" },
    execute: executeDeploymentCreate,
    kind: "deployment-create",
    responseWarnings: true,
    help: [
      {
        description: "Create a deployment.",
        flags: [
          {
            flags: [
              ...appSelectorFlags,
              { flag: "--name <name>", summary: "Deployment name" },
              {
                flag: "--require-promotion",
                summary: "Require releases to enter this deployment via promote",
              },
              {
                flag: "--require-service-account",
                summary: "Require a team service account to create or promote releases",
              },
              {
                flag: "--protected",
                summary: "Only a team admin or owner can rename or delete it (Staging and Production are protected)",
              },
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage: "cmpatch deployment create --name <name> [flags]",
      }
    ],
    parse: parseDeploymentCreate,
    routes: [{ path: ["deployment", "create"] }],
  }),
  commandSpec({
    commandName: "deployment list",
    defaults: { serverUrl: true, team: "app-selector", app: "deployment" },
    execute: executeDeploymentList,
    kind: "deployment-list",
    help: [
      {
        description: "List app deployments.",
        flags: [
          { flags: [...appSelectorFlags, flagHelp.format, ...serverFlagHelp] },
        ],
        group: "management",
        usage: "cmpatch deployment list [flags]",
      }
    ],
    parse: parseDeploymentList,
    renderTable: (result) =>
      renderTableOrEmpty(
        result,
        "deployments",
        "No deployments found. Create one with `cmpatch deployment create --name <name>`.",
        ["ID", "NAME", "PROTECTION", "DEPLOYMENT_KEY"],
        (deployment) => [
          readCell(deployment, "id", ""),
          readCell(deployment, "name", ""),
          formatDeploymentProtection(deployment),
          readCell(deployment, "deployment_key", ""),
        ],
      ),
    routes: [{ path: ["deployment", "list"] }],
  }),
  commandSpec({
    commandName: "deployment setting",
    // The read (no setting flag) and the update both answer `{ deployment }`,
    // so the same rows serve both: the value now, or the value just set.
    view: {
      fields: [
        ["Name", "deployment.name"],
        ["Deployment ID", "deployment.id"],
        ["Protected", "deployment.protected"],
        ["Require promotion", "deployment.require_promotion"],
        ["Require service account", "deployment.require_service_account"],
        ["Phased rollout", "deployment.phased_rollout.enabled"],
        ["Steps", "deployment.phased_rollout.steps"],
        ["Soak (minutes)", "deployment.phased_rollout.soak_minutes"],
        ["Minimum reports", "deployment.phased_rollout.min_reports"],
        ["Maximum crash rollback rate", "deployment.phased_rollout.max_crash_rollback_rate"],
        ["Auto-disable", "deployment.auto_disable.enabled"],
        ["Warning threshold", "deployment.auto_disable.warning_threshold"],
        ["Disable threshold", "deployment.auto_disable.disable_threshold"],
        ["Min reports", "deployment.auto_disable.min_reports"],
        ["Min age (minutes)", "deployment.auto_disable.min_age_minutes"],
        ["Deployment key", "deployment.deployment_key"],
      ],
      kind: "object",
    },
    defaults: {
      mutatesWithoutConfirm: true,
      prompt: ["app", "deployment"],
      serverUrl: true,
      team: "app-selector-explicit",
    },
    execute: executeDeploymentSetting,
    kind: "deployment-setting",
    responseWarnings: true,
    help: [
      {
        description:
          "View or update deployment protection, release guardrails and auto-disable settings.",
        examples: [
          "cmpatch deployment setting --deployment Production",
          "cmpatch deployment setting --deployment Production --require-promotion=true",
          "cmpatch deployment setting --deployment Production --require-promotion=true --require-service-account=true",
          "cmpatch deployment setting --app MyApp-iOS --deployment Production --auto-disable=true --auto-disable-warning-threshold=0.15 --auto-disable-disable-threshold=0.5",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              {
                flag: "--require-promotion=<true|false>",
                summary:
                  "Require releases to arrive via promote instead of direct upload (omit all setting flags to view)",
              },
              {
                flag: "--require-service-account=<true|false>",
                summary:
                  "Require a team service account to create or promote releases (omit all setting flags to view)",
              },
              {
                flag: "--protected=<true|false>",
                summary:
                  "Allow only team admins and owners to rename or delete the deployment (omit all setting flags to view)",
              },
              { flag: "--phased-rollout=<true|false>", summary: "Advance healthy releases automatically" },
              { flag: "--phased-rollout-steps=<list>", summary: "Increasing percentages, e.g. 10,25,50,100" },
              { flag: "--phased-rollout-soak=<minutes>", summary: "Minimum wait per step" },
              { flag: "--phased-rollout-min-reports=<n>", summary: "Minimum cumulative reports" },
              { flag: "--phased-rollout-max-crash-rollback-rate=<0-1>", summary: "Highest healthy crash rollback fraction" },
              {
                flag: "--auto-disable=<true|false>",
                summary: "Turn auto-disable on or off (omit all setting flags to view)",
              },
              {
                flag: "--auto-disable-warning-threshold=<0-1|none>",
                summary:
                  "Crash-rollback rate fraction above 0 up to 1 to send release.health_alert once, or none to clear (default none)",
              },
              {
                flag: "--auto-disable-disable-threshold=<0-1|none>",
                summary:
                  "Crash-rollback rate fraction above 0 up to 1 to disable the release, or none to clear (default 0.5 = 50%)",
              },
              {
                flag: "--auto-disable-min-reports=<n>",
                summary:
                  "Minimum Applied or crash-rollback reports before judging (default 100); a device that rolls back twice counts twice",
              },
              {
                flag: "--auto-disable-min-age=<minutes>",
                summary:
                  "Minutes since publish or re-enable before judging (default 0)",
              },
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage:
          "cmpatch deployment setting (--deployment <name> | --deployment-id <id>) [--protected=<true|false>] [--require-promotion=<true|false>] [--require-service-account=<true|false>] [--auto-disable=<true|false>] [--auto-disable-warning-threshold=<0-1|none>] [--auto-disable-disable-threshold=<0-1|none>] [--auto-disable-min-reports=<n>] [--auto-disable-min-age=<minutes>] [flags]",
      }
    ],
    parse: parseDeploymentSetting,
    routes: [{ path: ["deployment", "setting"] }],
  }),
  commandSpec({
    commandName: "deployment metrics",
    defaults: { app: "deployment", deployment: "deployment-history", serverUrl: true, team: "app-selector" },
    execute: executeDeploymentMetrics,
    kind: "deployment-metrics",
    help: [
      {
        description: "Show per-release metrics for a deployment.",
        examples: ["cmpatch deployment metrics --app MyApp-iOS --deployment Staging","cmpatch deployment metrics --deployment-id <id>"],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.format,
              flagHelp.limit,
              flagHelp.offset,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch deployment metrics --deployment <name> [flags]",
      }
    ],
    parse: parseDeploymentMetrics,
    renderTable: (result, _command, palette) =>
      renderDeploymentMetricsTable(result, palette),
    routes: [{ path: ["deployment", "metrics"] }],
  }),
  commandSpec({
    commandName: "deployment timeseries",
    defaults: { app: "deployment", deployment: "deployment-history", serverUrl: true, team: "app-selector" },
    execute: executeDeploymentTimeseries,
    kind: "deployment-timeseries",
    help: [
      {
        description:
          "Show a deployment's counters per UTC day. These are the numbers behind the dashboard's deployment chart. ACTIVE here is the devices active on that day; the ACTIVE column of `deployment metrics` is a lifetime counter. Without --range or --from/--to the server's default range applies (the last 30 days). The per-release series are in --format json.",
        examples: [
          "cmpatch deployment timeseries --deployment Staging --range 30d",
          "cmpatch deployment timeseries --deployment-id <id> --binary-version 1.2.3",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              {
                flag: "--range <7d|30d|90d|1y>",
                summary: "Window ending now; not with --from/--to",
              },
              {
                flag: "--from <iso>",
                summary: "Range start, ISO 8601 (from that UTC day)",
              },
              {
                flag: "--to <iso>",
                summary: "Range end, ISO 8601; defaults to now",
              },
              ...binaryVersionFilterFlagHelp,
              {
                flag: "--series-limit <n>",
                summary: "Most per-release series in the JSON output",
              },
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch deployment timeseries --deployment <name> [flags]",
      }
    ],
    parse: parseDeploymentTimeseries,
    renderTable: (result, _command, palette, now) =>
      `${renderTableOrEmpty(
        result,
        "totals",
        "No activity in this range.",
        ["DAY", "ACTIVE", "DOWNLOADED", "READY", "FAILED", "APPLIED"],
        (bucket) => [
          readBucketDay(bucket),
          readCell(bucket, "active_devices", ""),
          readCell(bucket, "downloaded", ""),
          readCell(bucket, "installed", ""),
          readCell(bucket, "failed", ""),
          readCell(bucket, "success", ""),
        ],
      )}${renderDeploymentTimeseriesNote(result, palette, now)}`,
    routes: [{ path: ["deployment", "timeseries"] }],
  }),
  commandSpec({
    commandName: "deployment monthly-active-devices",
    defaults: { app: "deployment", deployment: "deployment-history", serverUrl: true, team: "app-selector" },
    execute: executeDeploymentMonthlyActiveDevices,
    kind: "deployment-monthly-active-devices",
    help: [
      {
        description:
          "Show a deployment's estimated active devices per UTC month. These are the numbers behind the dashboard's Monthly active devices card: the current month and the eleven before it. A device counts while it runs an OTA package; devices on the embedded bundle are not counted, so this is not the licence's MAU. The server counts whole UTC days once a day, and COVERAGE says when a month's count starts late or stops at data_through. A month between the oldest listed and the current one with no entry had no active devices and shows 0; --format json is the server's response as sent. Managed hosting only: a self-hosted server does not publish the figure.",
        examples: [
          "cmpatch deployment monthly-active-devices --app MyApp-iOS --deployment Production",
          "cmpatch deployment monthly-active-devices --deployment-id <id> --format json",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch deployment monthly-active-devices --deployment <name> [flags]",
      }
    ],
    parse: parseDeploymentMonthlyActiveDevices,
    renderTable: (result, _command, palette) =>
      renderDeploymentMonthlyActiveDevicesTable(result, palette),
    routes: [{ path: ["deployment", "monthly-active-devices"] }],
  }),
  commandSpec({
    commandName: "deployment failures",
    defaults: { app: "deployment", deployment: "deployment-history", prompt: ["reason"], serverUrl: true, team: "app-selector" },
    execute: executeDeploymentFailures,
    kind: "deployment-failures",
    help: [
      {
        description:
          "Break down a deployment's failures. --reason takes a key of failure_reasons from `deployment metrics --format json`. With --reason alone, the table lists the codes under that reason; --code <code> shows that code's top exit reasons and messages instead, and --no-code does the same for the failures whose payload carried no code, never for all codes. Single events: `deployment failure-events`.",
        examples: [
          "cmpatch deployment failures --deployment Staging --reason network",
          "cmpatch deployment failures --deployment-id <id> --reason network --code 403",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              ...failuresBucketFlagHelp,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch deployment failures --deployment <name> --reason <reason> [flags]",
      }
    ],
    parse: parseDeploymentFailures,
    renderTable: (result, command) => renderFailuresTable(result, command),
    routes: [{ path: ["deployment", "failures"] }],
  }),
  commandSpec({
    commandName: "deployment failure-events",
    defaults: { app: "deployment", deployment: "deployment-history", prompt: ["reason", "code"], serverUrl: true, team: "app-selector" },
    execute: executeDeploymentFailureEvents,
    kind: "deployment-failure-events",
    help: [
      {
        description:
          "List a deployment's single failure events. Newest first; pick the bucket as on `deployment failures`: --reason and either --code <code> or --no-code (the failures whose payload carried no code, never all codes). When more events remain, the table ends with the --cursor to pass for the next page; --format json carries it as next_cursor.",
        examples: [
          "cmpatch deployment failure-events --reason network --code 403 --limit 50",
          "cmpatch deployment failure-events --reason install_fail --no-code",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              ...failureEventsFlagHelp,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch deployment failure-events --reason <reason> --code <code> [flags]",
      }
    ],
    parse: parseDeploymentFailureEvents,
    renderTable: (result, _command, palette) =>
      renderFailureEventsTable(result, palette),
    routes: [{ path: ["deployment", "failure-events"] }],
  }),
  commandSpec({
    commandName: "deployment remove",
    view: { kind: "action", summarize: summarizeDeletion },
    defaults: { prompt: ["app", "deployment"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeDeploymentRemove,
    kind: "deployment-remove",
    help: [
      {
        description: "Delete a deployment (confirms unless --yes).",
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage: "cmpatch deployment remove --deployment <name> [flags]",
      }
    ],
    parse: parseDeploymentRemove,
    routes: [{ path: ["deployment", "remove"] }],
  }),
  commandSpec({
    commandName: "deployment rename",
    view: {
      kind: "action",
      summarize: (_result, command) => `Renamed deployment to ${command.name}`,
    },
    defaults: { mutatesWithoutConfirm: true, prompt: ["app", "deployment", "newName"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeDeploymentRename,
    kind: "deployment-rename",
    help: [
      {
        description: "Rename a deployment.",
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              { flag: "--new-name <name>", summary: "New deployment name" },
              ...serverFlagHelp,
            ],
          },
        ],
        group: "management",
        usage:
          "cmpatch deployment rename --deployment <name> --new-name <name> [flags]",
      }
    ],
    parse: parseDeploymentRename,
    routes: [{ path: ["deployment", "rename"] }],
  }),
  commandSpec({
    commandName: "debug",
    defaults: false,
    execute: executeDebug,
    kind: "debug",
    help: [
      {
        description: `Stream ${PRODUCT_NAME} device logs.`,
        group: "fingerprint",
        usage: "cmpatch debug <ios|android>",
      }
    ],
    parse: parseDebug,
    routes: [{ path: ["debug"] }],
  }),
  commandSpec({
    commandName: "doctor",
    defaults: { bundler: true, deployment: "doctor", platform: true, serverUrl: true, team: "doctor", app: "doctor" },
    execute: executeDoctor,
    kind: "doctor",
    help: [
      {
        description: `Diagnose ${PRODUCT_NAME} setup and OTA readiness.`,
        examples: ["cmpatch doctor", "cmpatch doctor --deployment Staging --verbose"],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.platform,
              flagHelp.projectRoot,
              { flag: "--plist-file <path>", summary: "Inspect an explicit iOS app plist (requires --platform ios)" },
              { flag: "--xcode-project-file <path>", summary: "Xcode project to read the iOS version from (requires --platform ios)" },
              { flag: "--xcode-target-name <name>", summary: "Xcode application target to read the iOS version from (requires --platform ios)" },
              { flag: "--build-configuration-name <name>", summary: "Xcode build configuration to read the iOS version from (requires --platform ios)" },
              { flag: "--android-strings-file <path>", summary: "Inspect an Android SDK resource file (requires --platform android)" },
              { flag: "--gradle-file <path>", summary: "Select the Android module and version source (requires --platform android)" },
              flagHelp.format,
              { flag: "--verbose", summary: "Show every check, not just failures" },
              { flag: "--fix", summary: "Offer to save a verified explicit --server-url in a missing project config, then recheck" },
              { flag: "--yes", summary: "Apply the supported configuration fix without prompting" },
              ...serverFlagHelp,
            ],
          },
          {
            flags: [
              {
                flag: "--verify-delivery", summary: "Verify manifests and advertised artifact accessibility",
              },
              {
                flag: "--deployment-key <key>",
                summary: "Check a specific deployment key",
              },
              flagHelp.targetBinaryVersion,
              {
                flag: "--download-base-url <url>",
                summary: "Override the artifact download origin",
              },
              {
                flag: "--current-package-hash <hash>",
                summary: "Simulate an installed package (requires --verify-delivery)",
              },
            ],
            title: "Update-check flags",
          },
        ],
        group: "diagnostics",
        usage: "cmpatch doctor [flags]",
      }
    ],
    parse: parseDoctor,
    renderTable: renderDoctorTable,
    routes: [{ path: ["doctor"] }],
  }),
  commandSpec({
    commandName: "server status",
    view: { fields: SERVER_STATUS_FIELDS, kind: "object" },
    defaults: { serverUrl: true },
    execute: executeServerStatus,
    kind: "server-status",
    help: [
      {
        description:
          "Show the server's own view of its database, storage, disk, download URL, and version. `cmpatch doctor` probes from this machine; `server status` reports what the server sees, as the dashboard's Status page does.",
        examples: ["cmpatch server status", "cmpatch server status --format json"],
        flags: [{ flags: [flagHelp.format, ...serverFlagHelp] }],
        group: "diagnostics",
        usage: "cmpatch server status [flags]",
      }
    ],
    parse: parseServerStatus,
    routes: [{ path: ["server", "status"] }],
  }),
  commandSpec({
    commandName: "server auth",
    defaults: { serverUrl: true },
    execute: executeServerAuth,
    kind: "server-auth",
    help: [
      {
        description: "Show the server's sign-in providers, mode and warnings. Needs no login.",
        examples: ["cmpatch server auth", "cmpatch server auth --format json"],
        flags: [{ flags: [flagHelp.format, flagHelp.serverUrl] }],
        group: "diagnostics",
        usage: "cmpatch server auth [flags]",
      },
    ],
    parse: parseServerAuth,
    renderTable: renderServerAuthTable,
    // The server's `warnings` (the local-evaluation one) go to stderr in
    // table output; JSON keeps them in the document.
    responseWarnings: true,
    routes: [{ path: ["server", "auth"] }],
  }),
  commandSpec({
    commandName: "fingerprint",
    // Artifact mode (--artifact) takes no defaults: runCli skips them, so a
    // stored platform or project root never selects project mode.
    defaults: { platform: true },
    execute: executeFingerprint,
    kind: "fingerprint",
    help: [
      {
        description:
          "Compute a native fingerprint from the project, or read the fingerprint, embedded bundle hash and binary version a store artifact recorded at build time. Artifact mode needs no checkout, SDK, login or server, and never computes a fallback.",
        examples: [
          "cmpatch fingerprint --platform ios",
          "cmpatch fingerprint --artifact build/App.ipa --format json",
        ],
        flags: [
          {
            flags: [
              flagHelp.platform,
              flagHelp.projectRoot,
              {
                flag: "--format <text|json|table>",
                summary: "Output format; piped stdout defaults to json",
              },
              {
                flag: "--verbose",
                summary: "List the files that fed the fingerprint",
              },
            ],
          },
          {
            flags: [
              {
                flag: "--artifact <path>",
                summary: "Read an .xcarchive, .ipa, .apk or .aab instead of the project (not with --platform, --project-root or --verbose)",
              },
            ],
            title: "Artifact flags",
          },
        ],
        group: "fingerprint",
        usage: "cmpatch fingerprint (--platform <ios|android> | --artifact <path>) [flags]",
      }
    ],
    parse: parseFingerprint,
    routes: [{ path: ["fingerprint"] }],
    view: { fields: FINGERPRINT_ARTIFACT_FIELDS, kind: "object" },
  }),
  commandSpec({
    commandName: "binary register",
    defaults: {
      app: "release",
      deployment: "release",
      platform: true,
      serverUrl: true,
      team: "app-selector",
    },
    execute: executeBinaryRegister,
    help: [
      {
        description:
          "Register a binary version's native fingerprint from a built store artifact, the local project, or explicit flags.",
        examples: [
          "cmpatch binary register --artifact build/App.ipa",
          "cmpatch binary register --app MyApp-Android --deployment Production --artifact app-release.aab --yes",
          "cmpatch binary register --platform ios --dry-run",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              {
                flag: "--artifact <path>",
                summary:
                  "Read binary version, build number, and fingerprint from an .xcarchive, .ipa, .apk, or .aab",
              },
              flagHelp.releasePlatform,
              flagHelp.projectRoot,
              {
                flag: "--target-binary-version <version>",
                summary: "Binary version to register",
              },
              {
                flag: "--fingerprint <hash>",
                summary: "Explicit native fingerprint to register",
              },
              {
                flag: "--embedded-bundle <on|off>",
                summary:
                  "Also register the bundle the --artifact was built with, so releases get a patch from it (default on)",
              },
              {
                flag: "--allow-dirty",
                summary:
                  "Allow computing a project fingerprint when the git working tree has uncommitted changes",
              },
              {
                flag: "--force",
                summary:
                  "Replace an existing registration whose fingerprint or embedded bundle differs",
              },
              flagHelp.binaryDryRun,
              flagHelp.yes,
              flagHelp.nonInteractive,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "fingerprint",
        usage:
          "cmpatch binary register (--artifact <path> | --platform <ios|android>) [--app <name> --deployment <name>] [flags]",
      },
    ],
    kind: "binary-register",
    parse: parseBinaryRegister,
    // What the CLI concluded about the embedded bundle goes to stderr in text
    // output; JSON keeps it in the result.
    responseWarnings: true,
    routes: [{ path: ["binary", "register"] }],
    view: {
      kind: "action",
      summarize: (result, command) => summarizeBinaryRegister(result, command),
    },
  }),
  commandSpec({
    commandName: "binary list",
    defaults: {
      app: "release",
      deployment: "release",
      platformScopedApp: true,
      serverUrl: true,
      team: "app-selector",
    },
    execute: executeBinaryList,
    help: [
      {
        description:
          "List registered and inferred binary versions for a deployment.",
        examples: [
          "cmpatch binary list --platform ios",
          "cmpatch binary list --app MyApp-Android --deployment Production --format json",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              binaryPlatformFlagHelp,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "fingerprint",
        usage:
          "cmpatch binary list (--platform <ios|android> | --app <name> --deployment <name>) [flags]",
      },
    ],
    kind: "binary-list",
    parse: parseBinaryList,
    renderTable: (result) =>
      renderTableOrEmpty(
        result,
        "binary_versions",
        "No binary versions recorded yet. Register one with `cmpatch binary register --artifact <path>`.",
        [
          "VERSION",
          "PLATFORM",
          "FINGERPRINT",
          "SOURCE",
          "ENGINE",
          "BUILD",
          "BUILD TIME",
          "EMBEDDED BUNDLE",
          "REGISTERED",
          "CURRENT RELEASE",
        ],
        (entry) => formatBinaryListRow(entry),
      ),
    routes: [{ path: ["binary", "list"] }],
  }),
  commandSpec({
    commandName: "binary remove",
    defaults: {
      app: "release",
      deployment: "release",
      platformScopedApp: true,
      prompt: ["targetBinaryVersion"],
      serverUrl: true,
      team: "app-selector",
    },
    execute: executeBinaryRemove,
    help: [
      {
        description:
          "Remove a registered or inferred binary version entry from a deployment.",
        examples: [
          "cmpatch binary remove --platform ios --target-binary-version 1.0.0 --dry-run",
          "cmpatch binary remove --app MyApp-Android --deployment Production --target-binary-version 1.0.0 --yes",
          "cmpatch binary remove --platform ios --target-binary-version 1.0.0 --dry-run --format json   # read preview_token",
          "cmpatch binary remove --platform ios --target-binary-version 1.0.0 --yes --preview-token <token>",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              binaryPlatformFlagHelp,
              {
                flag: "--target-binary-version <version>",
                summary: "Binary version to remove",
              },
              flagHelp.binaryDryRun,
              flagHelp.yes,
              {
                flag: "--preview-token <token>",
                summary:
                  "With --yes: remove only if delivery still matches the dry run that returned this preview_token",
              },
              flagHelp.nonInteractive,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "fingerprint",
        usage:
          "cmpatch binary remove (--platform <ios|android> | --app <name> --deployment <name>) --target-binary-version <version> [flags]",
      },
    ],
    kind: "binary-remove",
    parse: parseBinaryRemove,
    routes: [{ path: ["binary", "remove"] }],
    view: {
      kind: "action",
      summarize: (result, command) => summarizeBinaryRemove(result, command),
    },
  }),
  commandSpec({
    commandName: "login",
    defaults: { serverUrl: true },
    execute: (command, deps) =>
      executeLogin(command, deps, {
        writeAuthorizationInstructions(message) {
          writeLine(deps.stdout, message);
        },
      }),
    kind: "login",
    help: [
      {
        description:
          "Sign in with the browser or a personal access token. Browser sign-in opens the dashboard and finishes over a localhost redirect. With no server URL configured, asks whether to use the hosted service or a server you host, and saves that URL as the default when this machine has none.",
        flags: [
          {
            flags: [
              flagHelp.serverUrl,
              {
                flag: "--token <token>",
                summary: "Sign in with a token instead of the browser",
              },
              {
                flag: "--no-browser",
                summary: "Print the sign-in URL instead of opening a browser",
              },
              {
                flag: "--timeout-seconds <seconds>",
                summary: "How long to wait for browser sign-in",
              },
              flagHelp.nonInteractive,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch login [flags]",
      }
    ],
    parse: (args, defaults) => parseLogin(args, defaults),
    routes: [{ path: ["login"] }, { path: ["auth", "login"] }],
  }),
  commandSpec({
    commandName: "logout",
    defaults: { serverUrl: true },
    execute: executeLogout,
    kind: "logout",
    help: [
      {
        description:
          "Remove stored credentials. --all signs the account out everywhere (confirms unless --yes).",
        examples: ["cmpatch logout", "cmpatch logout --all --yes"],
        flags: [
          {
            flags: [
              flagHelp.serverUrl,
              {
                flag: "--all",
                summary: "Sign out everywhere: revoke every session and API token",
              },
            ],
          },
          {
            flags: [flagHelp.token, flagHelp.yes, flagHelp.nonInteractive, flagHelp.format],
            title: "With --all",
          },
        ],
        group: "auth",
        usage: "cmpatch logout [--all [--yes]] [flags]",
      }
    ],
    view: {
      kind: "action",
      summarize: (result) => summarizeLogoutAll(result),
    },
    parse: parseLogout,
    routes: [{ path: ["logout"] }, { path: ["auth", "logout"] }],
  }),
  commandSpec({
    commandName: "member add",
    view: { kind: "action", summarize: summarizeMemberAdd },
    defaults: { prompt: ["email", "role"], serverUrl: true, team: "member" },
    execute: executeMemberAdd,
    kind: "member-add",
    help: [
      {
        description: "Grant a team role.",
        flags: [
          {
            flags: [
              { flag: "--email <email>", summary: "Member email" },
              {
                flag: "--user-id <id>",
                summary: "User id (alternative to --email)",
              },
              {
                flag: "--role <role>",
                summary: "Role to grant: viewer, developer, admin, or owner",
              },
              {
                flag: "--app <name>",
                summary: "Grant the role on this app only (viewer or developer); default: the whole team",
              },
              {
                flag: "--app-id <id>",
                summary: "App id (alternative to --app)",
              },
              ...teamSelectorFlagHelp,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch member add --email <email> --role <role> [flags]",
      }
    ],
    parse: parseMemberAdd,
    routes: [{ path: ["member", "add"] }],
  }),
  commandSpec({
    commandName: "member invite",
    view: { kind: "action", summarize: summarizeMemberInvite },
    defaults: { prompt: ["email", "role"], serverUrl: true, team: "member" },
    execute: executeMemberInvite,
    kind: "member-invite",
    help: [
      {
        description: "Invite a team member by email or GitHub handle.",
        flags: [
          {
            flags: [
              { flag: "--email <email>", summary: "Invitee email" },
              {
                flag: "--github-handle <handle>",
                summary: "GitHub handle (alternative to --email)",
              },
              {
                flag: "--role <role>",
                summary: "Role granted on acceptance: viewer, developer, admin, or owner",
              },
              {
                flag: "--app <name>",
                summary: "Invite to this app only (viewer or developer); default: the whole team",
              },
              {
                flag: "--app-id <id>",
                summary: "App id (alternative to --app)",
              },
              {
                flag: "--expires-in-days <days>",
                summary: "Invitation validity (default: 14)",
              },
              ...teamSelectorFlagHelp,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch member invite --email <email> --role <role> [flags]",
      }
    ],
    parse: parseMemberInvite,
    routes: [{ path: ["member", "invite"] }],
  }),
  commandSpec({
    commandName: "member provision",
    defaults: { prompt: ["email", "role"], serverUrl: true, team: "member" },
    execute: executeMemberProvision,
    kind: "member-provision",
    help: [
      {
        description:
          "Provision an account for CI or another non-interactive user, with a personal access token, and add it to a team. Prints a one-time token to hand off. Needs a browser login (not --token).",
        flags: [
          {
            flags: [
              { flag: "--email <email>", summary: "Teammate email" },
              {
                flag: "--role <role>",
                summary: "Role to grant: viewer, developer, admin, or owner",
              },
              {
                flag: "--app <name>",
                summary: "Limit the account to this app (viewer or developer); default: the whole team",
              },
              {
                flag: "--app-id <id>",
                summary: "App id (alternative to --app)",
              },
              {
                flag: "--display-name <name>",
                summary: "Display name for the new account",
              },
              {
                flag: "--token-display-name <name>",
                summary: "Display name for the handed-off token",
              },
              {
                flag: "--expires-in-days <days>",
                summary: "Token validity (default: no expiry)",
              },
              ...teamSelectorFlagHelp,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch member provision --email <email> --role <role> [flags]",
      }
    ],
    parse: parseMemberProvision,
    routes: [{ path: ["member", "provision"] }],
  }),
  commandSpec({
    commandName: "member rotate-token",
    defaults: { prompt: ["email"], serverUrl: true, team: "member" },
    execute: executeMemberRotateToken,
    kind: "member-rotate-token",
    help: [
      {
        description:
          "Replace the token of a service account this team provisioned (confirms unless --yes). Its current token stops working; prints the new one-time token to hand off. Needs a browser login (not --token).",
        flags: [
          {
            flags: [
              { flag: "--email <email>", summary: "Service account email" },
              {
                flag: "--token-display-name <name>",
                summary: "Display name for the new token",
              },
              {
                flag: "--expires-in-days <days>",
                summary: "Token validity (default: no expiry)",
              },
              ...teamSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch member rotate-token --email <email> [flags]",
      }
    ],
    parse: parseMemberRotateToken,
    routes: [{ path: ["member", "rotate-token"] }],
  }),
  commandSpec({
    commandName: "member invite-list",
    defaults: { serverUrl: true, team: "member" },
    execute: executeMemberInviteList,
    kind: "member-invite-list",
    help: [
      {
        description: "List team invitations.",
        flags: [
          {
            flags: [
              {
                flag: "--status <status>",
                summary: "Filter: pending, accepted, revoked, expired, or all",
              },
              flagHelp.format,
              ...teamSelectorFlagHelp,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch member invite-list [flags]",
      }
    ],
    parse: parseMemberInviteList,
    renderTable: (result) =>
      renderTableOrEmpty(
        result,
        "invitations",
        "No invitations found. Invite one with `cmpatch member invite --email <email>`.",
        ["ID", "INVITEE", "ROLE", "SCOPE", "STATUS", "EXPIRES"],
        (invitation) => {
          const role = readRecord(invitation, "role");
          return [
            readCell(invitation, "id", ""),
            // An invitation is addressed to an email or to a GitHub handle.
            typeof invitation.github_handle === "string" &&
            typeof invitation.email !== "string"
              ? `@${invitation.github_handle}`
              : readCell(invitation, "email"),
            readCell(role, "key", ""),
            scopeCell(invitation.app),
            readCell(invitation, "status", ""),
            readCell(invitation, "expires_at", ""),
          ];
        },
      ),
    routes: [
      { path: ["member", "invite-list"] },
    ],
  }),
  commandSpec({
    commandName: "member invite-revoke",
    defaults: { prompt: ["invitationId"], serverUrl: true },
    execute: executeMemberInviteRevoke,
    kind: "member-invite-revoke",
    help: [
      {
        description: "Revoke a team invitation (confirms unless --yes).",
        flags: [
          {
            flags: [
              {
                flag: "--invitation-id <id>",
                summary: "Invitation to revoke (see member invite-list)",
              },
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch member invite-revoke --invitation-id <id> [flags]",
      }
    ],
    parse: parseMemberInviteRevoke,
    routes: [
      { path: ["member", "invite-revoke"] },
    ],
  }),
  commandSpec({
    commandName: "member list",
    defaults: { serverUrl: true, team: "member" },
    execute: executeMemberList,
    kind: "member-list",
    help: [
      {
        description: "List team role bindings.",
        flags: [
          { flags: [...teamSelectorFlagHelp, flagHelp.format, ...serverFlagHelp] },
        ],
        group: "auth",
        usage: "cmpatch member list [flags]",
      }
    ],
    parse: parseMemberList,
    renderTable: (result) =>
      renderTableOrEmpty(
        result,
        "role_bindings",
        "No members found. Add one with `cmpatch member add --email <email>`.",
        // The user id stays in JSON: `--email` and `--binding-id` select a
        // member, so the column goes to the name people know.
        ["BINDING ID", "NAME", "EMAIL", "ROLE", "SCOPE", "SERVICE ACCOUNT", "RESTRICTION"],
        (binding) => {
          const user = readRecord(binding, "user");
          const role = readRecord(binding, "role");
          return [
            readCell(binding, "id", ""),
            readCell(user, "display_name"),
            readCell(user, "email", ""),
            readCell(role, "key", ""),
            scopeCell(binding.app),
            typeof user.owner_team_id === "string" ? "yes" : "",
            restrictionCell(binding.restriction),
          ];
        },
      ),
    routes: [{ path: ["member", "list"] }],
  }),
  commandSpec({
    commandName: "member remove",
    // `role` is promptable too: the parser demands the role before the member
    // selector, so leaving it out would make the declared email prompt
    // unreachable for the bare invocation.
    defaults: { prompt: ["email", "role"], serverUrl: true, team: "member" },
    execute: executeMemberRemove,
    kind: "member-remove",
    help: [
      {
        description: "Remove a team role binding (confirms unless --yes).",
        flags: [
          {
            flags: [
              { flag: "--email <email>", summary: "Member email" },
              {
                flag: "--user-id <id>",
                summary: "User id (alternative to --email)",
              },
              {
                flag: "--role <role>",
                summary: "Role of the binding to remove",
              },
              {
                flag: "--app <name>",
                summary: "App of the binding, when the member holds the role on an app",
              },
              {
                flag: "--app-id <id>",
                summary: "App id (alternative to --app)",
              },
              {
                flag: "--binding-id <id>",
                summary: "Binding id (alternative to member plus --role)",
              },
              ...teamSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch member remove --email <email> --role <role> [flags]",
      }
    ],
    parse: parseMemberRemove,
    routes: [{ path: ["member", "remove"] }],
  }),
  commandSpec({
    commandName: "member update",
    defaults: { prompt: ["email", "fromRole", "role"], serverUrl: true, team: "member" },
    execute: executeMemberUpdate,
    kind: "member-update",
    help: [
      {
        description: "Change a team member's role (confirms unless --yes).",
        flags: [
          {
            flags: [
              { flag: "--email <email>", summary: "Member email" },
              {
                flag: "--user-id <id>",
                summary: "User id (alternative to --email)",
              },
              {
                flag: "--role <role>",
                summary: "New role: viewer, developer, admin, or owner",
              },
              {
                flag: "--from-role <role>",
                summary: "Current role, when the member has several",
              },
              {
                flag: "--app <name>",
                summary: "App of the binding, when the member holds the role on an app",
              },
              {
                flag: "--app-id <id>",
                summary: "App id (alternative to --app)",
              },
              {
                flag: "--binding-id <id>",
                summary: "Binding id (alternative to member selectors)",
              },
              ...teamSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch member update --email <email> --role <role> [flags]",
      }
    ],
    parse: parseMemberUpdate,
    routes: [{ path: ["member", "update"] }],
  }),
  commandSpec({
    commandName: "release create",
    view: {
      kind: "action",
      summarize: (result, command) => summarizeRelease(result, command),
    },
    defaults: { prompt: ["bundlePath", "targetBinaryVersion"], deployment: "release", platform: true, serverUrl: true, team: "app-selector", app: "release" },
    execute: executeReleaseCreate,
    kind: "release-create",
    help: [
      {
        description: "Upload a prebuilt bundle or .cmpatch.",
        examples: [
          "cmpatch release create --bundle-path MyApp.cmpatch --deployment Staging",
          "cmpatch release create --bundle-path build/ --target-binary-version 1.2.3",
        ],
        flags: [
          {
            flags: [
              {
                flag: "--bundle-path <path>",
                summary: "Bundle directory, zip, or prebuilt .cmpatch artifact",
              },
              ...deploymentSelectorFlagHelp,
              ...serverFlagHelp,
            ],
          },
          {
            flags: [
              {
                flag: flagHelp.targetBinaryVersion.flag,
                summary: "Binary version(s) the release targets, e.g. 1.2.3",
              },
              flagHelp.releasePlatform,
              flagHelp.projectRoot,
              {
                flag: "--fingerprint <hash>",
                summary: "Native fingerprint (alternative to --platform)",
              },
              { flag: "--sourcemap <path>", summary: "Upload this sourcemap" },
              flagHelp.privateKeyPath,
            ],
            title: "Bundle flags (not for .cmpatch input)",
          },
          {
            flags: [
              flagHelp.releaseNotes,
              flagHelp.rolloutPercentage,
              flagHelp.mandatory,
              flagHelp.disabled,
              flagHelp.dryRun,
              flagHelp.noDuplicateReleaseError,
              flagHelp.allowFingerprintMismatch,
              flagHelp.yes,
              flagHelp.nonInteractive,
            ],
            title: "Release flags",
          },
        ],
        group: "release",
        usage: "cmpatch release create --bundle-path <path> [flags]",
      }
    ],
    parse: parseReleaseCreate,
    responseWarnings: true,
    routes: [{ path: ["release", "create"] }],
  }),
  commandSpec({
    commandName: "release inspect",
    defaults: { prompt: ["label"], deployment: "release", serverUrl: true, team: "app-selector", app: "release" },
    execute: executeReleaseInspect,
    kind: "release-inspect",
    help: [
      {
        description: "Inspect release processing status.",
        flags: [
          {
            flags: [
              ...releaseSelectorFlagHelp,
              { flag: "--wait", summary: "Wait until processing finishes" },
              {
                flag: "--timeout <seconds>",
                summary: "Give up on --wait after this long",
              },
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "release",
        usage: "cmpatch release inspect --label <label> [flags]",
      }
    ],
    parse: parseReleaseInspect,
    renderTable: renderReleaseInspectTable,
    routes: [{ path: ["release", "inspect"] }],
  }),
  commandSpec({
    aliases: ["release disable", "release enable", "release pause-rollout", "release resume-rollout"],
    commandName: "release patch",
    defaults: { prompt: ["app", "deployment", "label"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeReleasePatch,
    kind: "release-patch",
    help: [
      {
        description: "Update release metadata.",
        flags: [
          {
            flags: [
              ...releaseSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
          {
            flags: [
              flagHelp.releaseNotes,
              flagHelp.rolloutPercentage,
              flagHelp.mandatory,
              {
                flag: "--not-mandatory",
                summary: "Clear the mandatory flag",
              },
              flagHelp.targetBinaryVersion,
              {
                flag: "--status <disabled|published>",
                summary: "Disable or re-enable the release",
              },
            ],
            title: "Metadata flags",
          },
        ],
        group: "release",
        usage: "cmpatch release patch --label <label> [flags]",
      },
      {
        description: "Disable a release.",
        flags: [
          {
            flags: [
              ...releaseSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "release",
        usage: "cmpatch release disable --label <label> [flags]",
      },
      {
        description: "Enable a release.",
        flags: [
          {
            flags: [
              ...releaseSelectorFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "release",
        usage: "cmpatch release enable --label <label> [flags]",
      },
      {
        description: "Pause phased rollout for this release.",
        flags: [{ flags: [...releaseSelectorFlagHelp, flagHelp.yes, flagHelp.nonInteractive, ...serverFlagHelp] }],
        group: "release",
        usage: "cmpatch release pause-rollout --release-id <id> [flags]",
      },
      {
        description: "Resume phased rollout for this release.",
        flags: [{ flags: [...releaseSelectorFlagHelp, flagHelp.yes, flagHelp.nonInteractive, ...serverFlagHelp] }],
        group: "release",
        usage: "cmpatch release resume-rollout --release-id <id> [flags]",
      }
    ],
    parse: parseReleasePatch,
    responseWarnings: true,
    routes: [
      { path: ["release", "patch"] },
      {
        parse: (args, defaults) => parseReleaseStatus(args, "resume-rollout", defaults),
        path: ["release", "resume-rollout"],
      },
      {
        parse: (args, defaults) => parseReleaseStatus(args, "pause-rollout", defaults),
        path: ["release", "pause-rollout"],
      },
      {
        parse: (args, defaults) =>
          parseReleaseStatus(args, "disabled", defaults),
        path: ["release", "disable"],
      },
      {
        parse: (args, defaults) =>
          parseReleaseStatus(args, "published", defaults),
        path: ["release", "enable"],
      },
    ],
  }),
  commandSpec({
    aliases: ["deployment history"],
    commandName: "release list",
    defaults: { deployment: "release", serverUrl: true, team: "app-selector", app: "release" },
    execute: executeReleaseList,
    kind: "release-list",
    help: [
      {
        description: "List deployment releases.",
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.format,
              flagHelp.limit,
              flagHelp.offset,
              {
                flag: "--include metrics",
                summary: "Include per-release metrics",
              },
              ...binaryVersionFilterFlagHelp,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "release",
        usage: "cmpatch release list --deployment <name> [flags]",
      },
      {
        description: "Show deployment release history.",
        examples: ["cmpatch deployment history --app MyApp-iOS --deployment Staging","cmpatch deployment history --deployment-id <id>"],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.limit,
              flagHelp.offset,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch deployment history --deployment <name> [flags]",
      }
    ],
    parse: parseReleaseList,
    renderTable: (result, command) => {
      // The metrics columns follow the request, not the rows: without
      // `--include metrics` the server sends none to read.
      const withMetrics = command.includeMetrics === true;

      return renderTableOrEmpty(
        result,
        "releases",
        "No releases found. Publish one with `cmpatch release-react --deployment <name>`.",
        [
          "ID",
          "LABEL",
          "NOTE",
          "TARGET",
          "STATUS",
          "MANDATORY",
          "ROLLOUT",
          ...(withMetrics ? ["DOWNLOADED", "APPLIED", "FAILED"] : []),
        ],
        (item) => {
          const release = readRecord(item, "release");
          const metrics = readRecord(item, "metrics");
          return [
            readCell(release, "id", ""),
            readCell(release, "release_label", ""),
            readNoteCell(release.release_notes),
            readCell(release, "target_binary_version", ""),
            readCell(release, "status", ""),
            readBooleanCell(release, "is_mandatory"),
            readCell(release, "rollout_percentage", ""),
            ...(withMetrics
              ? [
                  readCell(metrics, "downloaded", ""),
                  readCell(metrics, "success", ""),
                  readCell(metrics, "failed", ""),
                ]
              : []),
          ];
        },
      );
    },
    routes: [
      { path: ["release", "list"] },
      {
        defaults: {
          app: "deployment",
          deployment: "deployment-history",
          serverUrl: true,
          team: "app-selector",
        },
        parse: parseDeploymentHistory,
        path: ["deployment", "history"],
      },
    ],
  }),
  commandSpec({
    commandName: "release metrics",
    defaults: { prompt: ["label"], deployment: "release", serverUrl: true, team: "app-selector", app: "release" },
    execute: executeReleaseMetrics,
    kind: "release-metrics",
    help: [
      {
        description: "Show release metrics.",
        flags: [
          {
            flags: [
              ...releaseSelectorFlagHelp,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch release metrics --label <label> [flags]",
      }
    ],
    parse: parseReleaseMetrics,
    renderTable: renderReleaseMetricsTable,
    routes: [{ path: ["release", "metrics"] }],
  }),
  commandSpec({
    commandName: "release failures",
    defaults: { prompt: ["label", "reason"], deployment: "release", serverUrl: true, team: "app-selector", app: "release" },
    execute: executeReleaseFailures,
    kind: "release-failures",
    help: [
      {
        description:
          "Break down a release's failures. --reason takes a key of failure_reasons from `release metrics --format json`. With --reason alone, the table lists the codes under that reason; --code <code> shows that code's top exit reasons and messages instead, and --no-code does the same for the failures whose payload carried no code, never for all codes. Single events: `release failure-events`.",
        examples: [
          "cmpatch release failures --deployment Staging --label v42 --reason network",
          "cmpatch release failures --release-id <id> --reason network --code 403",
        ],
        flags: [
          {
            flags: [
              ...releaseSelectorFlagHelp,
              ...failuresBucketFlagHelp,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch release failures --label <label> --reason <reason> [flags]",
      }
    ],
    parse: parseReleaseFailures,
    renderTable: (result, command) => renderFailuresTable(result, command),
    routes: [{ path: ["release", "failures"] }],
  }),
  commandSpec({
    commandName: "release failure-events",
    defaults: { prompt: ["label", "reason", "code"], deployment: "release", serverUrl: true, team: "app-selector", app: "release" },
    execute: executeReleaseFailureEvents,
    kind: "release-failure-events",
    help: [
      {
        description:
          "List a release's single failure events. Newest first; pick the bucket as on `release failures`: --reason and either --code <code> or --no-code (the failures whose payload carried no code, never all codes). When more events remain, the table ends with the --cursor to pass for the next page; --format json carries it as next_cursor.",
        examples: [
          "cmpatch release failure-events --label v42 --reason network --code 403",
          "cmpatch release failure-events --release-id <id> --reason network --no-code",
        ],
        flags: [
          {
            flags: [
              ...releaseSelectorFlagHelp,
              ...failureEventsFlagHelp,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "metrics",
        usage: "cmpatch release failure-events --reason <reason> --code <code> [flags]",
      }
    ],
    parse: parseReleaseFailureEvents,
    renderTable: (result, _command, palette) =>
      renderFailureEventsTable(result, palette),
    routes: [{ path: ["release", "failure-events"] }],
  }),
  commandSpec({
    commandName: "release promote",
    view: {
      kind: "action",
      summarize: (result, command) =>
        "Promoted to " + deploymentLabel(command.destinationDeployment) + rolloutSummary(result, command.rolloutPercentage),
    },
    defaults: { prompt: ["app", "sourceDeployment", "destDeployment", "label"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeReleasePromote,
    kind: "release-promote",
    help: [
      {
        description: "Promote a release to another deployment.",
        examples: [
          "cmpatch release promote --source-deployment Staging --dest-deployment Prod",
        ],
        flags: [
          {
            flags: [
              ...appSelectorFlags,
              {
                flag: "--source-deployment <name>",
                summary: "Deployment to promote from",
              },
              {
                flag: "--source-deployment-id <id>",
                summary: "Source deployment id (alternative to names)",
              },
              { flag: "--label <label>", summary: "Release to promote" },
              {
                flag: "--release-id <id>",
                summary: "Release id (alternative to source plus --label)",
              },
              {
                flag: "--dest-deployment <name>",
                summary: "Deployment to promote to",
              },
              {
                flag: "--dest-deployment-id <id>",
                summary: "Destination deployment id (alternative to names)",
              },
              flagHelp.noDuplicateReleaseError,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
          // The server copies only these three from the source release; rollout
          // and disabled take their create defaults when omitted (100, off).
          {
            flags: [
              flagHelp.mandatory,
              {
                flag: "--not-mandatory",
                summary: "Clear the mandatory flag",
              },
              flagHelp.releaseNotes,
              flagHelp.targetBinaryVersion,
            ],
            title: "Inherited from the source release unless overridden",
          },
          {
            flags: [
              {
                ...flagHelp.rolloutPercentage,
                summary: "Roll out to a percentage of devices (default: deployment policy)",
              },
              {
                ...flagHelp.disabled,
                summary: "Create the release in the disabled state (default: off)",
              },
            ],
            title: "Not inherited",
          },
        ],
        group: "release",
        usage: "cmpatch release promote [flags]",
      }
    ],
    parse: parseReleasePromote,
    responseWarnings: true,
    routes: [{ path: ["release", "promote"] }],
  }),
  commandSpec({
    commandName: "release check",
    defaults: {
      app: "release-react",
      deployment: "release-react",
      platform: true,
      serverUrl: true,
      team: "app-selector",
    },
    execute: executeReleaseCheck,
    help: [
      {
        description:
          "Check whether a release can be deployed without building or uploading a bundle.",
        examples: [
          "cmpatch release check --platform ios --deployment Staging",
          "cmpatch release check --platform ios --deployment Production --native-only --format json",
          "cmpatch release check --app MyApp-iOS --deployment Production --target-binary-version 1.4.0",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.releasePlatform,
              {
                flag: flagHelp.targetBinaryVersion.flag,
                summary:
                  "Targeted binary version (default: read from the native project; optional with --native-only)",
              },
              {
                flag: "--native-only",
                summary:
                  "Check native fingerprint compatibility only (ignore rollout, signing, promotion, and deploy-permission blockers)",
              },
              flagHelp.projectRoot,
              {
                flag: "--plist-file <path>",
                summary: "iOS Info.plist path for binary version detection",
              },
              {
                flag: "--plist-file-prefix <prefix>",
                summary: "Prefix for Info.plist filename",
              },
              {
                flag: "--gradle-file <path>",
                summary: "Android build.gradle path for binary version detection",
              },
              {
                flag: "--xcode-project-file <path>",
                summary: "Xcode .xcodeproj path for iOS version detection",
              },
              {
                flag: "--xcode-target-name <name>",
                summary: "Xcode target name for iOS version detection",
              },
              {
                flag: "--build-configuration-name <name>",
                summary: "Xcode build configuration for iOS version detection",
              },
              flagHelp.privateKeyPath,
              flagHelp.allowFingerprintMismatch,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "release",
        usage:
          "cmpatch release check (--platform <ios|android> | --app <name> --deployment <name> | --deployment-id <id>) [flags]",
      },
    ],
    kind: "release-check",
    parse: parseReleaseCheck,
    renderTable: (result, _command, palette) =>
      renderReleaseCheckTable(result, palette) ?? "",
    routes: [{ path: ["release", "check"] }],
  }),
  commandSpec({
    commandName: "release rollback",
    view: {
      kind: "action",
      summarize: (_result, command) => command.dryRun ? null :
        "Rolled back " + deploymentLabel(command.deployment),
    },
    defaults: { prompt: ["app", "deployment"], serverUrl: true, team: "app-selector-explicit" },
    execute: executeReleaseRollback,
    kind: "release-rollback",
    help: [
      {
        description: "Roll back a deployment.",
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              {
                flag: "--label <label>",
                summary: "Select a published label (default: previous release for the same explicit binary version)",
              },
              { flag: "--expected-target-release-id <id>", summary: "Execute only if the server still selects this target" },
              { flag: "--dry-run", summary: "Preview eligibility and inherited fields without creating a release" },
              { flag: "--limit <n>", summary: "Include a page of candidate labels in the preview (1–100)" },
              { flag: "--offset <n>", summary: "Start the candidate page at this offset" },
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "release",
        usage: "cmpatch release rollback --deployment <name> [flags]",
      }
    ],
    parse: parseReleaseRollback,
    responseWarnings: true,
    routes: [{ path: ["release", "rollback"] }],
  }),
  commandSpec({
    commandName: "release show",
    view: {
      fields: RELEASE_SHOW_FIELDS,
      kind: "object",
      omitNullPaths: RELEASE_SHOW_OMIT_NULL_PATHS,
    },
    defaults: { prompt: ["label"], deployment: "release", serverUrl: true, team: "app-selector", app: "release" },
    execute: executeReleaseShow,
    kind: "release-show",
    help: [
      {
        description: "Show release details.",
        flags: [{ flags: [...releaseSelectorFlagHelp, ...serverFlagHelp] }],
        group: "release",
        usage: "cmpatch release show --label <label> [flags]",
      }
    ],
    parse: parseReleaseShow,
    routes: [{ path: ["release", "show"] }],
  }),
  commandSpec({
    commandName: "release-react",
    view: {
      kind: "action",
      summarize: (result, command) => summarizeRelease(result, command),
    },
    defaults: { bundler: true, deployment: "release-react", platform: true, serverUrl: true, team: "app-selector", app: "release-react" },
    execute: executeReleaseReact,
    kind: "release-react",
    help: [
      {
        description: "Build a React Native bundle and upload it.",
        examples: [
          "cmpatch release-react --deployment Staging --dry-run",
          "cmpatch release-react --deployment Staging --platform ios",
          "cmpatch release-react --deployment Production --mandatory",
        ],
        flags: [
          {
            flags: [
              ...deploymentSelectorFlagHelp,
              flagHelp.releasePlatform,
              {
                flag: flagHelp.targetBinaryVersion.flag,
                summary: "Targeted binary version (default: read from the native project)",
              },
              flagHelp.projectRoot,
              ...serverFlagHelp,
            ],
          },
          {
            flags: [
              {
                flag: "--bundler <auto|metro|expo>",
                summary: "Bundler to run (default: detect from the project)",
              },
              {
                flag: "--entry-file <path>",
                summary: "JS entry file (default: detected)",
              },
              {
                flag: "--bundler-args <arg>",
                summary: "Extra argument passed to the bundler (repeatable)",
              },
              {
                flag: "--hermes <auto|true|false>",
                summary: "Compile to Hermes bytecode (metro only)",
              },
              {
                flag: "--extra-hermes-flag <flag>",
                summary: "Extra hermesc argument (metro only, repeatable)",
              },
              {
                flag: "--base-bytecode <auto|off>",
                summary: "Fetch base bytecode for smaller Hermes patches",
              },
              {
                flag: "--sourcemap-output <path>",
                summary: "Also write the sourcemap here",
              },
            ],
            title: "Bundler flags",
          },
          {
            flags: [
              {
                flag: "--plist-file <path>",
                summary: "Info.plist to read the iOS version from",
              },
              {
                flag: "--plist-file-prefix <prefix>",
                summary: "Prefix for the default Info.plist filename",
              },
              {
                flag: "--gradle-file <path>",
                summary: "build.gradle to read the Android version from",
              },
              {
                flag: "--xcode-project-file <path>",
                summary: "Xcode project to read build settings from",
              },
              {
                flag: "--xcode-target-name <name>",
                summary: "Xcode target to read (default: the app target)",
              },
              {
                flag: "--build-configuration-name <name>",
                summary: "Xcode build configuration (default: all configurations must agree)",
              },
            ],
            title: "Version detection flags (when --target-binary-version is omitted)",
          },
          {
            flags: [
              flagHelp.releaseNotes,
              flagHelp.rolloutPercentage,
              flagHelp.mandatory,
              flagHelp.disabled,
              flagHelp.privateKeyPath,
              flagHelp.dryRun,
              flagHelp.noDuplicateReleaseError,
              flagHelp.allowFingerprintMismatch,
              flagHelp.yes,
              flagHelp.nonInteractive,
            ],
            title: "Release flags",
          },
        ],
        group: "release",
        usage: "cmpatch release-react --deployment <name> [flags]",
      }
    ],
    parse: parseReleaseReact,
    responseWarnings: true,
    routes: [{ path: ["release-react"] }],
  }),
  commandSpec({
    commandName: "bundle",
    view: {
      kind: "action",
      summarize: (result) =>
        isRecord(result) && typeof result.outputPath === "string"
          ? { summary: "Wrote " + result.outputPath }
          : null,
    },
    defaults: { bundler: true, platform: true },
    execute: executeBundle,
    kind: "bundle",
    help: [
      {
        description: "Build a .cmpatch artifact only (no upload).",
        examples: ["cmpatch bundle --platform ios --output MyApp.cmpatch"],
        flags: [
          {
            flags: [
              flagHelp.platform,
              {
                flag: flagHelp.targetBinaryVersion.flag,
                summary: "Targeted binary version (default: read from the native project)",
              },
              {
                flag: "--output <file.cmpatch>",
                summary: "Where to write the artifact",
              },
              flagHelp.projectRoot,
            ],
          },
          {
            flags: [
              {
                flag: "--bundler <auto|metro|expo>",
                summary: "Bundler to run (default: detect from the project)",
              },
              {
                flag: "--entry-file <path>",
                summary: "JS entry file (default: detected)",
              },
              {
                flag: "--hermes <auto|true|false>",
                summary: "Compile to Hermes bytecode (metro only)",
              },
              {
                flag: "--extra-hermes-flag <flag>",
                summary: "Extra hermesc argument (metro only, repeatable)",
              },
              {
                flag: "--base-bytecode <auto|off>",
                summary: "Fetch base bytecode for smaller Hermes patches",
              },
              {
                flag: "--sourcemap-output <path>",
                summary: "Also write the sourcemap here",
              },
              flagHelp.privateKeyPath,
            ],
            title: "Bundler flags",
          },
          {
            flags: [
              flagHelp.releaseNotes,
              flagHelp.rolloutPercentage,
              flagHelp.mandatory,
              flagHelp.disabled,
              flagHelp.noDuplicateReleaseError,
            ],
            title: "Release flags (stored in the artifact for release create)",
          },
        ],
        group: "release",
        usage: "cmpatch bundle --platform <ios|android> [flags]",
      },
    ],
    parse: parseBundle,
    routes: [{ path: ["bundle"] }],
  }),
  commandSpec({
    commandName: "token create",
    defaults: { prompt: ["name"], serverUrl: true },
    execute: executeTokenCreate,
    kind: "token-create",
    help: [
      {
        description:
          "Create a personal access token. Needs a browser login (not --token).",
        flags: [
          {
            flags: [
              { flag: "--name <name>", summary: "Display name for the token" },
              {
                flag: "--expires-in-days <days>",
                summary: "Token validity",
              },
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch token create --name <name> [flags]",
      }
    ],
    parse: parseTokenCreate,
    routes: [{ path: ["token", "create"] }],
  }),
  commandSpec({
    commandName: "token list",
    defaults: { serverUrl: true },
    execute: executeTokenList,
    kind: "token-list",
    help: [
      {
        description: "List personal access tokens.",
        flags: [{ flags: [...serverFlagHelp] }],
        group: "auth",
        usage: "cmpatch token list [flags]",
      }
    ],
    parse: parseTokenList,
    routes: [{ path: ["token", "list"] }],
  }),
  commandSpec({
    commandName: "token revoke",
    defaults: { prompt: ["tokenId"], serverUrl: true },
    execute: executeTokenRevoke,
    kind: "token-revoke",
    help: [
      {
        description: "Revoke a personal access token (confirms unless --yes).",
        examples: [
          "cmpatch token revoke --name ci-main",
          "cmpatch token revoke --token-id <id>",
        ],
        flags: [
          {
            flags: [
              {
                flag: "--token-id <id>",
                summary: "Token to revoke (see token list)",
              },
              {
                flag: "--name <name>",
                summary: "Token to revoke by its exact name (alternative to --token-id)",
              },
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "auth",
        usage: "cmpatch token revoke (--token-id <id> | --name <name>) [flags]",
      }
    ],
    parse: parseTokenRevoke,
    routes: [{ path: ["token", "revoke"] }],
  }),
  commandSpec({
    commandName: "webhook list",
    defaults: { serverUrl: true, team: "always" },
    execute: executeWebhookList,
    kind: "webhook-list",
    help: [
      {
        description:
          "List the team's webhooks. A webhook is a URL that receives a signed POST when a release goes live, changes or fails.",
        flags: [{ flags: [...teamSelectorFlagHelp, flagHelp.format, ...serverFlagHelp] }],
        group: "webhook",
        usage: "cmpatch webhook list [flags]",
      },
    ],
    parse: parseWebhookList,
    renderTable: (result) =>
      renderTableOrEmpty(
        result,
        "webhooks",
        "No webhooks found. Add one with `cmpatch webhook create --url <https-url>`.",
        ["ID", "URL", "EVENTS", "STATUS", "LAST DELIVERY"],
        (webhook) => [
          readCell(webhook, "id", ""),
          readCell(webhook, "url", ""),
          describeWebhookEvents(webhook),
          readCell(webhook, "status", ""),
          describeLastDelivery(webhook),
        ],
      ),
    routes: [{ path: ["webhook", "list"] }],
  }),
  commandSpec({
    commandName: "webhook show",
    view: { fields: WEBHOOK_FIELDS.map(([label, path]) => [label, `webhook.${path}`]), kind: "object" },
    defaults: { prompt: ["webhookId"], serverUrl: true },
    execute: executeWebhookShow,
    kind: "webhook-show",
    help: [
      {
        description: "Show a webhook and its latest delivery.",
        flags: [{ flags: [webhookIdFlagHelp, flagHelp.format, ...serverFlagHelp] }],
        group: "webhook",
        usage: "cmpatch webhook show --webhook-id <id> [flags]",
      },
    ],
    parse: parseWebhookShow,
    routes: [{ path: ["webhook", "show"] }],
  }),
  commandSpec({
    commandName: "webhook create",
    view: { kind: "action", summarize: summarizeWebhookSecret("Created") },
    defaults: { mutatesWithoutConfirm: true, prompt: ["url"], serverUrl: true, team: "always" },
    execute: executeWebhookCreate,
    kind: "webhook-create",
    help: [
      {
        description:
          "Register a URL for release events. Prints the signing secret once (`secret` in --format json). Needs a browser login (not --token).",
        examples: [
          "cmpatch webhook create --url https://example.com/hooks/patch",
          "cmpatch webhook create --url https://example.com/hooks/patch --event release.published --event release.failed",
        ],
        flags: [
          {
            flags: [
              { flag: "--url <https-url>", summary: "Where events are sent" },
              webhookEventFlagHelp,
              { flag: "--description <text>", summary: "A note for your team" },
              ...teamSelectorFlagHelp,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "webhook",
        usage: "cmpatch webhook create --url <https-url> [flags]",
      },
    ],
    parse: parseWebhookCreate,
    routes: [{ path: ["webhook", "create"] }],
  }),
  commandSpec({
    commandName: "webhook update",
    view: {
      kind: "action",
      summarize: (result) => {
        const webhook = isRecord(result) ? readRecord(result, "webhook") : {};
        return typeof webhook.id === "string" ? `Updated webhook ${webhook.id}` : null;
      },
    },
    defaults: { mutatesWithoutConfirm: true, prompt: ["webhookId"], serverUrl: true },
    execute: executeWebhookUpdate,
    kind: "webhook-update",
    help: [
      {
        description:
          "Change a webhook's URL, events or status. Also takes --description. Needs a browser login (not --token).",
        examples: [
          "cmpatch webhook update --webhook-id <id> --status disabled",
          "cmpatch webhook update --webhook-id <id> --all-events",
        ],
        flags: [
          {
            flags: [
              webhookIdFlagHelp,
              { flag: "--url <https-url>", summary: "New destination" },
              webhookEventFlagHelp,
              { flag: "--all-events", summary: "Send every event type again" },
              {
                flag: "--description <text>",
                summary: "New note; an empty value clears it",
              },
              { flag: "--status <active|disabled>", summary: "Turn delivery on or off" },
              ...serverFlagHelp,
            ],
          },
        ],
        group: "webhook",
        usage: "cmpatch webhook update --webhook-id <id> [flags]",
      },
    ],
    parse: parseWebhookUpdate,
    routes: [{ path: ["webhook", "update"] }],
  }),
  commandSpec({
    commandName: "webhook remove",
    view: { kind: "action", summarize: summarizeDeletion },
    defaults: { prompt: ["webhookId"], serverUrl: true },
    execute: executeWebhookRemove,
    kind: "webhook-remove",
    help: [
      {
        description:
          "Delete a webhook (confirms unless --yes). Its delivery history goes with it.",
        flags: [
          {
            flags: [
              webhookIdFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "webhook",
        usage: "cmpatch webhook remove --webhook-id <id> [flags]",
      },
    ],
    parse: parseWebhookRemove,
    routes: [{ path: ["webhook", "remove"] }],
  }),
  commandSpec({
    commandName: "webhook rotate-secret",
    view: { kind: "action", summarize: summarizeWebhookSecret("Rotated the secret of") },
    defaults: { prompt: ["webhookId"], serverUrl: true },
    execute: executeWebhookRotateSecret,
    kind: "webhook-rotate-secret",
    help: [
      {
        description:
          "Replace the signing secret (confirms unless --yes). The old secret stops verifying at once; prints the new one once (`secret` in --format json). Needs a browser login (not --token).",
        flags: [
          {
            flags: [
              webhookIdFlagHelp,
              flagHelp.yes,
              flagHelp.nonInteractive,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "webhook",
        usage: "cmpatch webhook rotate-secret --webhook-id <id> [flags]",
      },
    ],
    parse: parseWebhookRotateSecret,
    routes: [{ path: ["webhook", "rotate-secret"] }],
  }),
  commandSpec({
    commandName: "webhook test",
    view: { kind: "action", summarize: summarizeWebhookQueued("Queued a ping") },
    defaults: { mutatesWithoutConfirm: true, prompt: ["webhookId"], serverUrl: true },
    execute: executeWebhookTest,
    kind: "webhook-test",
    help: [
      {
        description:
          "Send a `ping` event to a webhook. It ignores the event filter, so it checks the receiver and its signature check.",
        flags: [{ flags: [webhookIdFlagHelp, ...serverFlagHelp] }],
        group: "webhook",
        usage: "cmpatch webhook test --webhook-id <id> [flags]",
      },
    ],
    parse: parseWebhookTest,
    routes: [{ path: ["webhook", "test"] }],
  }),
  commandSpec({
    commandName: "webhook deliveries",
    defaults: { prompt: ["webhookId"], serverUrl: true },
    execute: executeWebhookDeliveries,
    kind: "webhook-deliveries",
    help: [
      {
        description:
          "List a webhook's deliveries, newest first. One row per event, with its attempts and latest result.",
        flags: [
          {
            flags: [
              webhookIdFlagHelp,
              {
                flag: "--status <status>",
                summary: "Filter: pending, succeeded or failed",
              },
              flagHelp.limit,
              flagHelp.offset,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "webhook",
        usage: "cmpatch webhook deliveries --webhook-id <id> [flags]",
      },
    ],
    parse: parseWebhookDeliveries,
    renderTable: (result) =>
      renderTableOrEmpty(
        result,
        "deliveries",
        "No deliveries yet. Send one with `cmpatch webhook test --webhook-id <id>`.",
        ["ID", "EVENT", "STATUS", "ATTEMPTS", "RESULT", "LAST ATTEMPT", "NEXT ATTEMPT"],
        (delivery) => [
          readCell(delivery, "id", ""),
          readCell(delivery, "event_type", ""),
          describeDeliveryStatus(delivery),
          readCell(delivery, "attempt_count", "0"),
          describeDeliveryResult(delivery),
          readCell(delivery, "last_attempt_at", ""),
          readCell(delivery, "next_attempt_at", ""),
        ],
      ),
    routes: [{ path: ["webhook", "deliveries"] }],
  }),
  commandSpec({
    commandName: "webhook delivery",
    defaults: { prompt: ["webhookId", "deliveryId"], serverUrl: true },
    execute: executeWebhookDelivery,
    kind: "webhook-delivery",
    help: [
      {
        description: "Show a delivery and the body that was sent.",
        flags: [
          {
            flags: [
              webhookIdFlagHelp,
              deliveryIdFlagHelp,
              flagHelp.format,
              ...serverFlagHelp,
            ],
          },
        ],
        group: "webhook",
        usage: "cmpatch webhook delivery --webhook-id <id> --delivery-id <id> [flags]",
      },
    ],
    parse: parseWebhookDelivery,
    routes: [{ path: ["webhook", "delivery"] }],
  }),
  commandSpec({
    commandName: "webhook redeliver",
    view: { kind: "action", summarize: summarizeWebhookQueued("Queued the delivery again") },
    defaults: { mutatesWithoutConfirm: true, prompt: ["webhookId", "deliveryId"], serverUrl: true },
    execute: executeWebhookRedeliver,
    kind: "webhook-redeliver",
    help: [
      {
        description:
          "Send a finished delivery again. It keeps its event id; a delivery that is still pending is refused.",
        flags: [{ flags: [webhookIdFlagHelp, deliveryIdFlagHelp, ...serverFlagHelp] }],
        group: "webhook",
        usage: "cmpatch webhook redeliver --webhook-id <id> --delivery-id <id> [flags]",
      },
    ],
    parse: parseWebhookRedeliver,
    routes: [{ path: ["webhook", "redeliver"] }],
  }),
  commandSpec({
    commandName: "whoami",
    view: {
      fields: [
        ["Email", "user.email"],
        ["Name", "user.display_name"],
        ["User ID", "user.id"],
        {
          cell: (record) => {
            const user = isRecord(record.user) ? record.user : null;
            if (user === null || !("owner_team_id" in user)) {
              return undefined;
            }
            return typeof user.owner_team_id === "string" &&
              user.owner_team_id.length > 0
              ? `service account (${user.owner_team_id})`
              : "personal";
          },
          label: "Account type",
          reads: ["user.owner_team_id"],
        },
      ],
      kind: "object",
    },
    defaults: { serverUrl: true },
    execute: executeWhoami,
    kind: "whoami",
    help: [
      {
        description: "Show the authenticated user.",
        flags: [{ flags: [...serverFlagHelp] }],
        group: "auth",
        usage: "cmpatch whoami [flags]",
      }
    ],
    parse: parseWhoami,
    routes: [{ path: ["whoami"] }, { path: ["auth", "whoami"] }],
  }),
];

type RegisteredCommandKind = (typeof commandSpecs)[number]["kind"];
type MissingCommandSpec = Exclude<CommandKind, RegisteredCommandKind>;
const allCommandSpecsRegistered: Record<MissingCommandSpec, never> = {};
void allCommandSpecsRegistered;

const commandSpecsByKind = new Map<CommandKind, RunnableCommandSpec>(
  commandSpecs.map((spec) => [spec.kind, spec as RunnableCommandSpec]),
);

export async function executeCommandSpec(
  command: ExecutableCliCommand,
  deps: CommandSpecDeps,
): Promise<unknown> {
  const spec = commandSpecsByKind.get(command.kind);

  if (spec === undefined) {
    throw new Error(`No command spec registered for ${command.kind}`);
  }

  return spec.execute(command, deps);
}

export function getCommandSuggestionCandidates(): string[] {
  return Array.from(
    new Set([
      ...commandSpecs.flatMap((spec) => [
        spec.commandName,
        ...spec.aliases,
        ...spec.routes.map((route) => formatCommandPath(route.path)),
      ]),
    ]),
  );
}

export function findCommandSpecRoute(
  argv: string[],
): {
  args: string[];
  defaults: CommandDefaultPolicy | false;
  kind: CommandKind;
  parse: CommandParser;
  /** The matched route's path segments, e.g. `["deployment", "create"]`. */
  path: readonly string[];
} | null {
  for (const spec of commandSpecs) {
    const route = spec.routes.find((candidate) =>
      matchesCommandPath(argv, candidate.path),
    );

    if (route !== undefined) {
      return {
        args: argv.slice(route.path.length),
        defaults: route.defaults,
        kind: spec.kind,
        parse: route.parse,
        path: route.path,
      };
    }
  }

  return null;
}

/**
 * The help page of the command registered under exactly `path`, for a topic
 * that names a route alias rather than the command's canonical name
 * (`cmpatch help auth login` reads as `login`). Undefined when no route is
 * that path, or when the command has no help page.
 */
export function findCommandHelpByRoute(
  path: readonly string[],
): CommandHelpEntry | undefined {
  const spec = commandSpecs.find((candidate) =>
    candidate.routes.some(
      (route) =>
        route.path.length === path.length &&
        matchesCommandPath([...path], route.path),
    ),
  );

  return spec?.help.find((entry) => entry.commandName === spec.commandName) ??
    spec?.help[0];
}

/**
 * True when `token` is the first segment of any registered command route
 * (e.g. `release`, `app`, `auth`, `login`). Used to tell a mistyped top-level
 * command (`cmpatch frobnicate` -> "unknown command") apart from a known command
 * group with a bad/missing subcommand (`cmpatch release frob` -> "unknown
 * subcommand").
 */
export function isKnownCommandPrefix(token: string | undefined): boolean {
  if (token === undefined) {
    return false;
  }

  return commandSpecs.some((spec) =>
    spec.routes.some((route) => route.path[0] === token),
  );
}

export function renderCommandTable(
  command: CliCommand,
  result: unknown,
  palette: Palette = PLAIN_PALETTE,
  now: number = Date.now(),
): string | null {
  if (
    command.kind === "help" ||
    command.kind === "version" ||
    command.kind === "not-implemented"
  ) {
    return null;
  }

  const spec = commandSpecsByKind.get(command.kind);
  return spec?.renderTable?.(result, command, palette, now) ?? null;
}

/**
 * The delete commands answer with { deleted, id, resource }; anything else
 * means the server changed its contract, and the labelled record is a safer
 * thing to show than a sentence asserting something that may not be true.
 */
function describeWebhookEvents(webhook: Record<string, unknown>): string {
  const events = Array.isArray(webhook.event_types) ? webhook.event_types : [];

  return events.length === 0 ? "all" : events.join(", ");
}

/** A delivery's outcome in one cell: the HTTP status, the error, or both. */
function describeDeliveryResult(delivery: Record<string, unknown>): string {
  const status = readCell(delivery, "last_response_status", "");
  const error = readCell(delivery, "last_error", "");

  return [status, error].filter((part) => part.length > 0).join(" ");
}

function describeDeliveryStatus(delivery: Record<string, unknown>): string {
  const status = readCell(delivery, "status", "");
  return delivery.overdue === true && status === "pending" ? "pending (overdue)" : status;
}

function describeLastDelivery(webhook: Record<string, unknown>): string {
  const last = readRecord(webhook, "last_delivery");
  const overdue = readRecord(webhook, "overdue_deliveries");
  const overdueCount = typeof overdue.count === "number" ? overdue.count : 0;
  const status = readCell(last, "status", "");
  const result = describeDeliveryResult(last);
  const base =
    status.length === 0 ? "" : result.length === 0 ? status : `${status} (${result})`;

  if (overdueCount <= 0) {
    return base;
  }

  const overdueLabel = `${overdueCount} overdue, 0 attempts`;
  return base.length === 0 ? `overdue (${overdueLabel})` : `${base}; ${overdueLabel}`;
}

/**
 * Create and rotate-secret return the secret exactly once, so the summary
 * prints it and says so; nothing else in the CLI can show it again.
 */
function summarizeWebhookSecret(verb: string) {
  return (result: unknown): ActionSummary | null => {
    if (!isRecord(result) || typeof result.secret !== "string") {
      return null;
    }
    const webhook = readRecord(result, "webhook");
    if (typeof webhook.id !== "string") {
      return null;
    }

    return {
      details: [
        `Signing secret: ${result.secret}`,
        "Store it now: it is not shown again. Receivers verify the webhook-signature header with it.",
        `How to verify: ${WEBHOOKS_DOCS_URL}#verify-the-signature`,
      ],
      hint: `cmpatch webhook test --webhook-id ${webhook.id}`,
      summary: `${verb} webhook ${webhook.id} for ${readCell(webhook, "url", "")}`,
    };
  };
}

function summarizeWebhookQueued(what: string) {
  return (result: unknown, command: { webhookId: string }): ActionSummary | null => {
    const delivery = isRecord(result) ? readRecord(result, "delivery") : {};
    if (typeof delivery.id !== "string") {
      return null;
    }

    return {
      hint: `cmpatch webhook delivery --webhook-id ${command.webhookId} --delivery-id ${delivery.id}`,
      summary: `${what} (${delivery.id})`,
    };
  };
}

function readSlackConnection(result: unknown): Record<string, unknown> | null {
  return isRecord(result) && isRecord(result.slack) ? result.slack : null;
}

function summarizeSlackConnected(result: unknown): ActionSummary | null {
  const slack = readSlackConnection(result);
  if (slack === null || typeof slack.slack_app_id !== "string") {
    return null;
  }

  return {
    details: ["Type /patch in any channel of that workspace to see the team's latest releases."],
    hint: "cmpatch slack status",
    summary: `Connected Slack app ${slack.slack_app_id}${typeof slack.slack_team_id === "string" ? ` (workspace ${slack.slack_team_id})` : ""}`,
  };
}

function summarizeSlackStatus(result: unknown): ActionSummary | null {
  if (!isRecord(result) || !("slack" in result)) {
    return null;
  }
  const slack = readSlackConnection(result);
  if (slack === null) {
    return { hint: "cmpatch slack connect", summary: "Slack is not connected", tone: "warn" };
  }

  return {
    details: [
      `Slack app: ${readCell(slack, "slack_app_id", "-")}`,
      `Slack workspace: ${readCell(slack, "slack_team_id", "-")}`,
      `Connected: ${readCell(slack, "created_at", "-")}`,
      `Updated: ${readCell(slack, "updated_at", "-")}`,
    ],
    summary: "Slack is connected",
  };
}

function summarizeSlackDisconnected(result: unknown): ActionSummary | null {
  if (!isRecord(result) || result.deleted !== true) {
    return null;
  }

  return {
    details: [`Delete the Slack app itself at ${SLACK_APPS_SETTINGS_URL} if you no longer need it.`],
    summary: "Disconnected Slack",
  };
}

function summarizeSlackManifest(result: unknown): ActionSummary | null {
  if (!isRecord(result) || typeof result.create_url !== "string") {
    return null;
  }

  return {
    details: [
      `Request URL: ${readCell(result, "request_url", "")}`,
      `Create the app: ${result.create_url}`,
      "",
      ...JSON.stringify(result.manifest, null, 2).split("\n"),
    ],
    summary: `Slack app manifest for ${readCell(result, "api_url", "")}`,
  };
}

/**
 * Where a binding or invitation grants its role: `team`, or `app <name>`.
 * An older server sends no `app`; everything it lists is team-wide.
 */
function scopeCell(app: unknown): string {
  if (!isRecord(app)) {
    return "team";
  }

  const name =
    typeof app.name === "string"
      ? app.name
      : typeof app.id === "string"
        ? app.id
        : undefined;

  return name === undefined ? "team" : `app ${name}`;
}

/**
 * The server's restriction on a member-list binding, as what it blocks:
 * `last owner: remove, change role`. Empty for `null` (unrestricted) and for
 * an absent field (a server that does not say); the JSON keeps the detail.
 */
function restrictionCell(restriction: unknown): string {
  if (!isRecord(restriction) || typeof restriction.code !== "string") {
    return "";
  }

  const blocked = Array.isArray(restriction.blocked)
    ? restriction.blocked
        .filter((action): action is string => typeof action === "string")
        .map((action) => action.replace(/_/g, " "))
    : [];
  const code = restriction.code.replace(/_/g, " ");

  return blocked.length === 0 ? code : `${code}: ${blocked.join(", ")}`;
}

/** The created app's platform, as the server recorded it. */
function readAppResultPlatform(result: unknown): string | null {
  const app = isRecord(result) ? result.app : undefined;
  return isRecord(app) && (app.platform === "ios" || app.platform === "android")
    ? app.platform
    : null;
}

function summarizeDeletion(result: unknown): string | null {
  if (!isRecord(result) || result.deleted !== true) {
    return null;
  }

  const resource = typeof result.resource === "string" ? result.resource : "resource";
  const id = typeof result.id === "string" ? result.id : "";

  return `Deleted ${resource}${id.length === 0 ? "" : ` ${id}`}`;
}

/**
 * The transfer answers with the app as it now is. The destination's name is
 * the one the user typed; a picked or id-selected team reads as its id, since
 * the response carries only that.
 */
function summarizeTransfer(
  result: unknown,
  command: AppTransferCommand,
): string | null {
  const app = isRecord(result) ? result.app : undefined;

  if (
    !isRecord(app) ||
    typeof app.name !== "string" ||
    typeof app.team_id !== "string"
  ) {
    return null;
  }

  return `Transferred app ${app.name} to team ${command.destTeam.teamName ?? app.team_id}`;
}

/**
 * What the user called the deployment, falling back to the id they passed. The
 * name is what they typed and what they will recognise; the id is ours.
 */
function deploymentLabel(selector: DeploymentSelector): string {
  return selector.deploymentName ?? selector.deploymentId;
}

/**
 * The selector spelled back as flags, so a suggested command actually runs.
 * A deployment name alone is not a selector — the API scopes deployments to an
 * app — and suggesting "--deployment Staging" on its own sends the user
 * straight into a usage error.
 */
function deploymentSelectorFlags(selector: DeploymentSelector): string {
  if (selector.deploymentId !== undefined) {
    return renderCommand(["--deployment-id", selector.deploymentId]);
  }

  // Names come from the server and land in a line the user is invited to copy,
  // so every one of them is quoted rather than concatenated.
  return renderCommand([
    ...(selector.appId !== undefined
      ? ["--app-id", selector.appId]
      : [
          ...(selector.teamName === undefined
            ? []
            : ["--team", selector.teamName]),
          "--app",
          selector.appName,
        ]),
    "--deployment",
    selector.deploymentName,
  ]);
}

/**
 * An action says what changed and points at the command that shows the rest.
 * Release ids and job ids are deliberately absent: they are our identifiers,
 * they are not what the user asked about, and `--format json` still carries
 * them for anything that needs to script on them.
 */
function summarizeRelease(
  result: unknown,
  command: {
    deployment: DeploymentSelector;
    rolloutPercentage?: number;
    dryRun?: boolean;
    platform?: string;
  },
): ActionSummary {
  const target = deploymentLabel(command.deployment);
  // A release created from a prebuilt artifact carries its platform in the
  // artifact, not on the command line.
  const where =
    command.platform === undefined ? target : target + " (" + command.platform + ")";

  if (command.dryRun === true || (isRecord(result) && result.dryRun === true)) {
    const serverCheck = isRecord(result) && isRecord(result.serverCheck) ? result.serverCheck : null;
    const rollout = isRecord(result) && isRecord(result.uploadSettings)
      ? " Starting rollout is " + formatPreviewRollout(result.uploadSettings) + "."
      : "";
    const previewBlocked =
      serverCheck !== null &&
      (serverCheck.eligible === false || serverCheck.can_deploy === false);
    const gateWarnings =
      isRecord(result) && Array.isArray(result.warnings) ? result.warnings : [];
    if (previewBlocked) {
      const reason =
        serverCheck.can_deploy === false && typeof serverCheck.deploy_blocker_reason === "string"
          ? serverCheck.deploy_blocker_reason
          : typeof serverCheck.summary_reason === "string"
            ? serverCheck.summary_reason
            : "blocked";
      const hint =
        typeof serverCheck.hint === "string" && serverCheck.hint.length > 0
          ? serverCheck.hint
          : undefined;
      return {
        ...(hint !== undefined ? { hint } : {}),
        summary: `Dry run blocked for ${where} (${reason}). Nothing was uploaded.` + rollout,
      };
    }
    if (gateWarnings.length > 0) {
      return {
        summary: `Dry run blocked for ${where}. Nothing was uploaded.` + rollout,
      };
    }
    return {
      summary: "Dry run complete for " + where + ". Nothing was uploaded." + rollout,
    };
  }

  // `release show` requires --label, so the hint must carry the label of the
  // release just created — the response has it. Without one (an older server,
  // an unexpected shape) fall back to `release list`, which the selector flags
  // alone can run; a hint the user cannot paste is worse than a broader one.
  const label = createdReleaseLabel(result);
  const selector = deploymentSelectorFlags(command.deployment);

  return {
    hint:
      label === undefined
        ? "Run `cmpatch release list " + selector + "` for details."
        : "Run `cmpatch release show " +
          selector +
          " " +
          renderCommand(["--label", label]) +
          "` for details.",
    summary: "Released to " + where + rolloutSummary(result, command.rolloutPercentage),
  };
}

function rolloutSummary(result: unknown, explicit?: number): string {
  if (!isRecord(result) || !isRecord(result.release)) return "";
  const release = result.release;
  if (typeof release.rollout_percentage !== "number") return "";
  const start = " at " + release.rollout_percentage + "%";
  if (!release.phased_rollout || release.rollout_percentage === 100) return start;
  const reason = explicit === undefined ? " (first phased rollout step)" : " with phased rollout";
  return start + reason + ". Release to all devices with cmpatch release patch --release-id " + String(release.id) + " --rollout-percentage 100";
}

function createdReleaseLabel(result: unknown): string | undefined {
  if (!isRecord(result) || !isRecord(result.release)) {
    return undefined;
  }

  const label = result.release.release_label;
  return typeof label === "string" && label.length > 0 ? label : undefined;
}
export function getCommandView(command: CliCommand): CommandView<never> | null {
  if (
    command.kind === "help" ||
    command.kind === "version" ||
    command.kind === "not-implemented"
  ) {
    return null;
  }

  return commandSpecsByKind.get(command.kind)?.view ?? null;
}

export function hasCommandTableRenderer(command: CliCommand): boolean {
  if (
    command.kind === "help" ||
    command.kind === "version" ||
    command.kind === "not-implemented"
  ) {
    return false;
  }

  const spec = commandSpecsByKind.get(command.kind);
  return spec?.renderTable !== undefined;
}

export function commandEmitsResponseWarnings(command: CliCommand): boolean {
  if (
    command.kind === "help" ||
    command.kind === "version" ||
    command.kind === "not-implemented"
  ) {
    return false;
  }

  const spec = commandSpecsByKind.get(command.kind);
  return spec?.responseWarnings === true;
}

export function getCommandHelpGroups(): readonly CommandHelpGroup[] {
  return helpGroups;
}

export function getCommandHelpEntries(): CommandHelpEntry[] {
  return commandSpecs.flatMap((spec) => spec.help);
}

function commandSpec<
  K extends CommandKind,
  const R extends readonly CommandRouteInput[],
>(spec: CommandSpecInput<K, R>): RunnableCommandSpec<K> {
  return {
    aliases: spec.aliases ?? [],
    commandName: spec.commandName,
    defaults: spec.defaults,
    execute: spec.execute,
    help: (spec.help ?? []).map((help) => ({
      ...help,
      commandName: extractHelpCommandName(help.usage),
    })),
    kind: spec.kind,
    parse: spec.parse,
    ...(spec.renderTable !== undefined
      ? {
          renderTable: spec.renderTable as (
            result: unknown,
            command: ExecutableCliCommand,
          ) => string,
        }
      : {}),
    ...(spec.responseWarnings !== undefined
      ? { responseWarnings: spec.responseWarnings }
      : {}),
    ...(spec.view !== undefined
      ? { view: spec.view as CommandView<never> }
      : {}),
    routes: spec.routes.map((route) => ({
      defaults: route.defaults ?? spec.defaults,
      parse: route.parse ?? spec.parse,
      path: route.path,
    })),
  };
}

function extractHelpCommandName(usageLine: string): string {
  const tokens = usageLine.split(" ").filter(Boolean);
  const commandTokens: string[] = [];

  for (const token of tokens.slice(1)) {
    if (
      token.startsWith("-") ||
      token.startsWith("(") ||
      token.startsWith("[") ||
      token.startsWith("<")
    ) {
      break;
    }

    commandTokens.push(token);
    if (commandTokens.length === 2) {
      break;
    }
  }

  return commandTokens.join(" ");
}

function formatCommandPath(path: CommandPath): string {
  return path.join(" ");
}

function matchesCommandPath(argv: string[], path: CommandPath): boolean {
  return path.every((part, index) => argv[index] === part);
}

function renderTable(headers: string[], cells: string[][]): string {
  const rows = cells.map((row) => row.map(escapeControlCharacters));
  const widths = headers.map((header, index) =>
    Math.max(
      header.length,
      ...rows.map((row) => row[index]?.length ?? 0),
    ),
  );
  const renderRow = (row: string[]) =>
    row
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  const lines = [renderRow(headers), ...rows.map(renderRow)];

  return `${lines.join("\n")}\n`;
}

/**
 * `server auth`: a line each for the mode and the dashboard origin, when the
 * server sends them, then the providers. Warnings are not here: they go to
 * stderr (`responseWarnings`).
 */
function renderServerAuthTable(result: unknown): string {
  const lines: string[] = [];
  const record = isRecord(result) ? result : {};

  if (typeof record.mode === "string") {
    lines.push(`Mode: ${record.mode}`);
  }
  if (typeof record.dashboard_origin === "string") {
    lines.push(`Dashboard origin: ${record.dashboard_origin}`);
  }

  const providers = renderTableOrEmpty(
    result,
    "providers",
    "No sign-in providers.",
    ["PROVIDER", "CLIENT ID", "SCOPES"],
    (provider) => [
      readCell(provider, "provider", ""),
      readCell(provider, "client_id", ""),
      readCell(provider, "scopes"),
    ],
  );

  return lines.length === 0 ? providers : `${lines.join("\n")}\n\n${providers}`;
}

function renderTableOrEmpty(
  result: unknown,
  key: string,
  emptyMessage: string,
  headers: string[],
  mapRow: (row: Record<string, unknown>) => string[],
): string {
  const rows = readArray(result, key);

  if (rows.length === 0) {
    return `${emptyMessage}\n`;
  }

  return renderTable(headers, rows.map(mapRow));
}

/**
 * `deployment failures` / `release failures`. Without a code bucket the
 * response is the reason's codes; with one, it is that bucket's distribution:
 * two blocks (exit reasons, messages) and the bucket total. A null code is the
 * no-code bucket, which `--no-code` opens.
 */
function renderFailuresTable(
  result: unknown,
  command: FailureBucketFlags,
): string {
  if (command.codeBucket === undefined) {
    return renderTableOrEmpty(
      result,
      "codes",
      "No failures with this reason.",
      ["CODE", "COUNT", "FIRST_SEEN", "LAST_SEEN"],
      (code) => [
        readCell(code, "code", "(no code)"),
        readCell(code, "count", ""),
        readCell(code, "first_seen_at", ""),
        readCell(code, "last_seen_at", ""),
      ],
    );
  }

  const exitReasons = readArray(result, "exit_reasons");
  const messages = readArray(result, "messages");
  const total = isRecord(result) ? readCell(result, "total", "0") : "0";

  if (total === "0") {
    return "No events in this bucket.\n";
  }

  const block = (
    rows: Record<string, unknown>[],
    header: string,
    emptyMessage: string,
  ) =>
    rows.length === 0
      ? `${emptyMessage}\n`
      : renderTable(
          [header, "COUNT"],
          rows.map((row) => [
            readCell(row, "value", ""),
            readCell(row, "count", ""),
          ]),
        );

  return [
    block(exitReasons, "EXIT_REASON", "No exit reasons reported (Android only)."),
    block(messages, "MESSAGE", "No messages reported."),
    `Total: ${total}\n`,
  ].join("\n");
}

/**
 * `deployment failure-events` / `release failure-events`: one row per event,
 * and the --cursor for the next page under the table while one remains.
 */
function renderFailureEventsTable(result: unknown, palette: Palette): string {
  return `${renderTableOrEmpty(
    result,
    "events",
    "No events in this bucket.",
    ["TIME", "DEVICE", "EXIT", "MESSAGE"],
    (event) => [
      readCell(event, "emitted_at", ""),
      readCell(event, "device_id", ""),
      readCell(event, "android_previous_process_exit", ""),
      readCell(event, "message", ""),
    ],
  )}${renderFailureEventsCursorNote(result, palette)}`;
}

function readArray(value: unknown, key: string): Record<string, unknown>[] {
  if (!isRecord(value) || !Array.isArray(value[key])) {
    throw new UsageError(
      `Cannot render table output: expected response field "${key}" to be an array`,
    );
  }

  return value[key].filter(isRecord);
}

function readRecord(
  value: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const nested = value[key];
  return isRecord(nested) ? nested : {};
}

const NOTE_CELL_WIDTH = 40;

/** A release note as one table cell: its first line, cut where it gets long. */
function readNoteCell(notes: unknown): string {
  const firstLine =
    typeof notes === "string" ? (notes.trim().split("\n")[0] ?? "").trim() : "";
  // By code point: a UTF-16 slice can cut an emoji in half.
  const characters = [...firstLine];

  if (characters.length === 0) {
    return "-";
  }

  return characters.length > NOTE_CELL_WIDTH
    ? `${characters.slice(0, NOTE_CELL_WIDTH).join("")}…`
    : firstLine;
}

function readBooleanCell(value: Record<string, unknown>, key: string): string {
  const cell = value[key];
  if (typeof cell !== "boolean") {
    return "";
  }

  return cell ? "yes" : "no";
}

function formatDeploymentProtection(deployment: Record<string, unknown>): string {
  const gates: string[] = [];
  if (deployment.protected === true) {
    gates.push("protected");
  }
  if (deployment.require_promotion === true) {
    gates.push("promotion");
  }
  if (deployment.require_service_account === true) {
    gates.push("service account");
  }
  return gates.join(", ");
}
