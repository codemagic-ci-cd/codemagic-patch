import type { AppSettingCommand } from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord, writeLine } from "../output";
import {
  getProblemTypeSuffix,
  HttpProblemError,
  ServerFeatureUnavailableError,
} from "../problem-details";
import { resolveAppId } from "./resolveNames";
import { buildApiUrl, type CommandDeps } from "./shared";

const PLATFORM_UNSUPPORTED_MESSAGE =
  "This server does not record an app's platform (server too old). Upgrade the server to set it.";

/**
 * Without a setting flag this is a read of the app; with one it is the update.
 * Both routes answer `{ app }`, so one view renders either result.
 */
export async function executeAppSetting(
  command: AppSettingCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const appId = await resolveAppId(
    command.app,
    command.serverUrl,
    command.token,
    deps,
  );
  const url = buildApiUrl(
    command.serverUrl,
    `/v1/apps/${encodeURIComponent(appId)}`,
  );

  if (command.requireCodeSigning === undefined && command.platform === undefined) {
    return authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl: command.serverUrl,
      token: command.token,
      url,
    });
  }

  let response: unknown;
  try {
    response = await authenticatedRequest(deps, {
      init: {
        body: JSON.stringify({
          ...(command.platform !== undefined ? { platform: command.platform } : {}),
          ...(command.requireCodeSigning !== undefined
            ? { require_code_signing: command.requireCodeSigning }
            : {}),
        }),
        headers: {
          "content-type": "application/json",
        },
        method: "PATCH",
      },
      serverUrl: command.serverUrl,
      token: command.token,
      url,
    });
  } catch (error) {
    throw command.requireCodeSigning === undefined &&
      isPlatformOnlyUpdateRefusedByOlderServer(error)
      ? // The hint carries the diagnosis into `--format json`.
        new ServerFeatureUnavailableError(
          new HttpProblemError(
            { ...error.problem, hint: PLATFORM_UNSUPPORTED_MESSAGE },
            error.responseStatus,
            error.serverUrl,
          ),
          PLATFORM_UNSUPPORTED_MESSAGE,
        )
      : error;
  }

  // Sent alongside another setting, an older server applies that one and
  // ignores the platform.
  const app = isRecord(response) ? response.app : undefined;
  if (
    command.platform !== undefined &&
    isRecord(app) &&
    !("platform" in app) &&
    deps.stderr !== undefined
  ) {
    writeLine(deps.stderr, `Warning: ${PLATFORM_UNSUPPORTED_MESSAGE}`);
  }

  return response;
}

/**
 * An older server reads a body without `name`, `require_code_signing` or
 * `framework` as empty and refuses it as a validation error naming no field;
 * a server that records platforms names `platform` when it refuses one.
 */
function isPlatformOnlyUpdateRefusedByOlderServer(
  error: unknown,
): error is HttpProblemError {
  if (
    !(error instanceof HttpProblemError) ||
    error.responseStatus !== 400 ||
    getProblemTypeSuffix(error.problem.type) !== "validation-error"
  ) {
    return false;
  }
  const fieldErrors = Array.isArray(error.problem.errors) ? error.problem.errors : [];
  return !fieldErrors.some(
    (fieldError) => isRecord(fieldError) && fieldError.field === "platform",
  );
}
