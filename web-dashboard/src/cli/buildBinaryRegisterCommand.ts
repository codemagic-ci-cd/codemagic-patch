// Assembles a `binary register` snippet for the deployment detail Binary
// versions card, for the CLI of the app's framework — string only, no CLI
// import.

import type { KnownFramework } from "../model/framework";
import { pushBooleanFlag, pushFlag, pushPathFlag } from "./commandFlags";

export interface BinaryRegisterCommandInput {
  framework: KnownFramework;
  serverUrl: string;
  deploymentId: string;
  artifactPath?: string;
  force?: boolean;
  dryRun?: boolean;
}

const ARTIFACT_PLACEHOLDER = "<path-to-ipa-apk-aab-or-xcarchive>";

export function buildBinaryRegisterCommand(
  input: BinaryRegisterCommandInput,
): string {
  const artifact =
    input.artifactPath && input.artifactPath.trim().length > 0
      ? input.artifactPath.trim()
      : ARTIFACT_PLACEHOLDER;
  const options: string[] = [];
  if (input.force === true) {
    pushBooleanFlag(options, "force");
  }
  if (input.dryRun === true) {
    pushBooleanFlag(options, "dry-run");
  }

  const parts: string[] = [];
  if (input.framework === "capacitor") {
    // Flag order of `cmpatch-capacitor`'s usage line, `--server-url` last as in
    // its release command.
    pushPathFlag(parts, "artifact", artifact);
    pushFlag(parts, "deployment-id", input.deploymentId);
    parts.push(...options);
    pushFlag(parts, "server-url", input.serverUrl);
    return ["cmpatch-capacitor binary register", ...parts].join(" ");
  }

  pushFlag(parts, "server-url", input.serverUrl);
  pushFlag(parts, "deployment-id", input.deploymentId);
  pushPathFlag(parts, "artifact", artifact);
  parts.push(...options);
  return ["cmpatch binary register", ...parts].join(" ");
}
