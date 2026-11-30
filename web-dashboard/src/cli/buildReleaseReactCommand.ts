// Assembles a `cmpatch release-react` snippet for the dashboard CLI builder.
// Mirrors flag names from cli/src/commandParsers.ts — string only, no CLI import.

import { pushBooleanFlag, pushFlag, pushPathFlag } from "./commandFlags";

export type ReleaseReactPlatform = "android" | "ios";

export interface ReleaseReactCommandInput {
  serverUrl: string;
  appName: string;
  deploymentName: string;
  platform: ReleaseReactPlatform;
  targetBinaryVersion?: string;
  releaseNotes?: string;
  rolloutPercentage?: number;
  mandatory?: boolean;
  disabled?: boolean;
  dryRun?: boolean;
  privateKeyPath?: string;
}

export function buildReleaseReactCommand(
  input: ReleaseReactCommandInput,
): string {
  const parts: string[] = [];
  pushFlag(parts, "server-url", input.serverUrl);
  pushFlag(parts, "app", input.appName);
  pushFlag(parts, "deployment", input.deploymentName);
  pushFlag(parts, "platform", input.platform);

  if (input.targetBinaryVersion !== undefined) {
    pushFlag(parts, "target-binary-version", input.targetBinaryVersion);
  }

  if (input.releaseNotes !== undefined) {
    pushFlag(parts, "release-notes", input.releaseNotes);
  }

  const rollout = input.rolloutPercentage ?? 100;
  if (rollout !== 100) {
    pushFlag(parts, "rollout-percentage", String(rollout));
  }

  if (input.mandatory === true) {
    pushBooleanFlag(parts, "mandatory");
  }
  if (input.disabled === true) {
    pushBooleanFlag(parts, "disabled");
  }
  if (input.dryRun === true) {
    pushBooleanFlag(parts, "dry-run");
  }

  if (input.privateKeyPath !== undefined) {
    pushPathFlag(parts, "private-key-path", input.privateKeyPath);
  }

  // No --yes: release-react mutates server state, so the pasted command should
  // still stop at the CLI's interactive confirmation.
  return ["cmpatch release-react", ...parts].join(" ");
}
