import { isRecord } from "../output";
import {
  HttpProblemError,
  ServerFeatureUnavailableError,
} from "../problem-details";

// `protected` arrived after the release gates; a server without it ignores
// the field, so `--protected` checks for it rather than trusting the 2xx.
export const PROTECTED_UNSUPPORTED_NO_CHANGE_MESSAGE =
  "This server does not support protected deployments (server too old). Upgrade the server and re-run; nothing was changed.";

export const PROTECTED_UNSUPPORTED_IGNORED_MESSAGE =
  "This server does not support protected deployments (server too old), so --protected was not applied. Upgrade the server and set it with `cmpatch deployment setting --protected=true`.";

export const PROTECTED_UNSUPPORTED_FALSE_WARNING = {
  code: "protected-deployments-unsupported",
  detail:
    "This server does not support protected deployments (server too old); --protected=false had no effect.",
};

/** False when a deployment record from the server lacks `protected`, i.e. the server predates it. */
export function deploymentHasProtectedField(deployment: unknown): boolean {
  return isRecord(deployment) && "protected" in deployment;
}

export function protectedUnsupportedError(
  serverUrl: string,
  message: string,
): ServerFeatureUnavailableError {
  return new ServerFeatureUnavailableError(
    new HttpProblemError(
      {
        detail: message,
        reason: "protected_deployments_unsupported",
        status: 501,
        title: "Not supported by this server",
      },
      501,
      serverUrl,
    ),
    message,
  );
}
