// The one description of every flag the CLI can obtain by asking.
//
// Three separate stages need the same facts about these flags — the parser, to
// name what is missing; the defaults stage, to notice it is missing; and the
// resolver, to ask for it and to echo the equivalent command line. They used to
// keep private copies, which is how the resolver ended up understanding only
// half the flag syntax the parser accepts. Nothing here may import prompt or
// UI code: the parser is pure and must stay that way.

import { hasOption } from "./argv";
import type { PromptableFlag } from "./commandTypes";

export type PromptableFlagIdentity = {
  /** Boolean flags replay as a bare `--flag` token rather than `--flag <value>`. */
  boolean?: true;
  /** The name used in "Missing required flag --<label>". */
  label: string;
  /** Every spelling that supplies this flag, including id-shaped aliases. */
  options: string[];
};

/**
 * Declaration order is resolution order, and the order matters: apps belong to
 * a team and deployments belong to an app, so the server URL has to be known
 * before any of them can be listed.
 */
export const PROMPTABLE_FLAGS: Record<PromptableFlag, PromptableFlagIdentity> = {
  name: { label: "name", options: ["--name"] },
  newName: { label: "new-name", options: ["--new-name"] },
  bundlePath: { label: "bundle-path", options: ["--bundle-path"] },
  url: { label: "url", options: ["--url"] },
  email: { label: "email", options: ["--email", "--user-id"] },
  githubHandle: { label: "github-handle", options: ["--github-handle"] },
  role: { label: "role", options: ["--role"] },
  fromRole: { label: "from-role", options: ["--from-role"] },
  serverUrl: { label: "server-url", options: ["--server-url"] },
  team: { label: "team", options: ["--team", "--team-id"] },
  app: { label: "app", options: ["--app", "--app-id"] },
  deployment: {
    label: "deployment",
    options: ["--deployment", "--deployment-id"],
  },
  // Listing releases needs the deployment resolved first, so this stays last
  // of the server-side selectors.
  // Promote scopes its two ends with their own flags, so neither can be filled
  // by --deployment; both are still picked from the app's deployment list.
  sourceDeployment: {
    label: "source-deployment",
    options: ["--source-deployment", "--source-deployment-id"],
  },
  destDeployment: {
    label: "dest-deployment",
    options: ["--dest-deployment", "--dest-deployment-id"],
  },
  label: { label: "label", options: ["--label"] },
  targetBinaryVersion: {
    label: "target-binary-version",
    options: ["--target-binary-version"],
  },
  tokenId: { label: "token-id", options: ["--token-id", "--name"] },
  webhookId: { label: "webhook-id", options: ["--webhook-id"] },
  deliveryId: { label: "delivery-id", options: ["--delivery-id"] },
  invitationId: { label: "invitation-id", options: ["--invitation-id"] },
  reason: { label: "reason", options: ["--reason"] },
  code: { label: "code", options: ["--code", "--no-code"] },
  noCode: {
    boolean: true,
    label: "no-code",
    options: ["--no-code"],
  },
  // Promote, release-react and release create ask for this interactively.
  rolloutPercentage: {
    label: "rollout-percentage",
    options: ["--rollout-percentage"],
  },
  platform: { label: "platform", options: ["--platform"] },
  bundler: { label: "bundler", options: ["--bundler"] },
};

/**
 * The subset that stored configuration can also supply — the key set of
 * CommandDefaultPolicy. The rest are prompt-only: a name for something being
 * created, a role, a release label, an email address. Nothing remembers those
 * for the user, which is exactly why asking is the only way to get them.
 */
export const CONFIG_DEFAULTED_FLAGS: readonly PromptableFlag[] = [
  "app",
  "bundler",
  "deployment",
  "platform",
  "serverUrl",
  "team",
];

export const PROMPTABLE_FLAG_ORDER = Object.keys(
  PROMPTABLE_FLAGS,
) as PromptableFlag[];

/** The flag a "Missing required flag --x" message is about, if it is one. */
export function promptableFlagForLabel(
  label: string,
): PromptableFlag | undefined {
  return PROMPTABLE_FLAG_ORDER.find(
    (flag) => PROMPTABLE_FLAGS[flag].label === label,
  );
}

/** The primary spelling, for showing the user what they could have typed. */
export function primaryOptionFor(flag: PromptableFlag): string {
  return PROMPTABLE_FLAGS[flag].options[0] ?? `--${flag}`;
}

/**
 * The argv tokens that would supply this flag with this value. Value flags
 * replay as `[--flag, value]`; boolean flags (such as `--no-code`) replay as
 * a single `[--flag]` token because a following `true` would be rejected as a
 * stray positional.
 */
export function formatFlagAssignment(
  flag: PromptableFlag,
  value: string,
): string[] {
  if (PROMPTABLE_FLAGS[flag].boolean === true) {
    return value === "true" ? [primaryOptionFor(flag)] : [];
  }

  return [primaryOptionFor(flag), value];
}

/** Whether any spelling of this flag appears in argv, in either value form. */
export function hasFlagOption(argv: string[], flag: PromptableFlag): boolean {
  return PROMPTABLE_FLAGS[flag].options.some((option) =>
    hasOption(argv, option),
  );
}
