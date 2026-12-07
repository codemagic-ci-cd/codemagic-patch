export interface InteractionContext {
  mode: "interactive" | "non-interactive";
  explicitYes: boolean;
  /**
   * The run's effective stdout is machine-parsed JSON (explicit --format json,
   * or the piped-stdout default). Machine-output runs never stop on a
   * publication prompt, and their response body must stay verbatim. Mutation
   * confirms are deliberately not gated on this: they stay available to piped
   * runs (see runCli's execution-deps note).
   */
  machineOutput: boolean;
}

import type { DryRunGateWarning } from "./releaseGatePreflight";
import type { ServerCheckResult } from "./releasePreview";

export interface ReleaseExecutionContext {
  dryRunServerCheck?: ServerCheckResult;
  mutationSafety: "required" | "already-satisfied";
  preflightWarnings?: DryRunGateWarning[];
  /**
   * Optional interactive rollout resolver called after local file/artifact and
   * deployment validation and before mutation confirmation.
   */
  resolveRollout?: (initial: string) => Promise<number>;
  skipGatePreflight?: true;
  skipServerPreview?: true;
  suppressActiveJobWarning?: true;
  suppressFingerprintWarning?: true;
}

export function interactionContextFromCommand(command: {
  machineOutput?: true;
  nonInteractive?: true;
  yes?: true;
}): InteractionContext {
  return {
    explicitYes: command.yes === true,
    machineOutput: command.machineOutput === true,
    mode: command.nonInteractive === true ? "non-interactive" : "interactive",
  };
}
