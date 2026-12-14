import { assertHttpUrl, buildApiUrlWithQuery } from "./api";
import { HOSTED_SERVER_URL } from "./branding";
import { teamAppsPath } from "./appFramework";
import { authenticatedRequest, type ApiTarget } from "./authenticatedRequest";
import { assertExplicitBinaryVersion } from "./binaryVersion";
import type { CliDeps } from "./deps";
import { UsageError, ValidationError } from "./errors";
import { isRecord, writeLine } from "./output";
import {
  HttpProblemError,
  ServerFeatureUnavailableError,
} from "./problem-details";
import type { PromptFn, SelectChoice } from "./prompt";

export type NamedResource = {
  id: string;
  name: string;
};

export const CUSTOM_CHOICE_SENTINEL = "__custom_choice__";
export const NO_CODE_CHOICE_SENTINEL = "__no_code__";

const RELEASE_LABEL_PAGE_SIZE = 100;

export async function promptServerUrl(
  deps: Pick<CliDeps, "stderr">,
  prompt: PromptFn,
  initial?: string,
): Promise<string> {
  for (;;) {
    const value = (
      await prompt({ initial, message: "Server URL", type: "text" })
    ).trim();
    if (value.length === 0) {
      return value;
    }

    try {
      return assertHttpUrl(value);
    } catch (error) {
      if (!(error instanceof ValidationError)) {
        throw error;
      }

      writeLine(deps.stderr, error.message);
      initial = value;
    }
  }
}

/**
 * `login` with nothing naming a server. Hosted has one address. A server the
 * user hosts still has to be typed. Anything other than the hosted choice
 * falls through to that prompt, so a stray answer cannot sign in to the
 * hosted service.
 */
export async function promptLoginServerUrl(
  deps: Pick<CliDeps, "stderr">,
  prompt: PromptFn,
): Promise<string> {
  const answer = await prompt({
    choices: [
      { title: `Codemagic hosted (${HOSTED_SERVER_URL})`, value: "hosted" },
      { title: "A server I host myself", value: "self-hosted" },
    ],
    message: "Where do you want to sign in?",
    type: "select",
  });
  if (answer === "hosted") {
    return HOSTED_SERVER_URL;
  }
  return promptServerUrl(deps, prompt);
}

export async function promptTargetBinaryVersion(
  deps: Pick<CliDeps, "stderr">,
  prompt: PromptFn,
  initial?: string,
): Promise<string> {
  for (;;) {
    const value = (
      await prompt({ initial, message: "Target binary version", type: "text" })
    ).trim();
    if (value.length === 0) {
      return value;
    }

    try {
      assertExplicitBinaryVersion(value);
      return value;
    } catch (error) {
      if (!(error instanceof UsageError) && !(error instanceof ValidationError)) {
        throw error;
      }

      writeLine(deps.stderr, error.message);
      initial = value;
    }
  }
}

export async function promptRolloutPercentage(
  deps: Pick<CliDeps, "stderr">,
  prompt: PromptFn,
  initial = "100",
): Promise<number> {
  for (;;) {
    const raw = (
      await prompt({ initial, message: "Rollout percentage", type: "text" })
    ).trim();

    if (/^\d+$/u.test(raw)) {
      const value = Number(raw);
      if (value >= 1 && value <= 100) {
        return value;
      }
    }

    writeLine(
      deps.stderr,
      "--rollout-percentage must be an integer between 1 and 100",
    );
    initial = raw.length > 0 ? raw : initial;
  }
}

export async function promptValue(
  prompt: PromptFn,
  message: string,
): Promise<string> {
  return (await prompt({ message, type: "text" })).trim();
}

export async function promptSelect(
  prompt: PromptFn,
  message: string,
  choices: SelectChoice[],
): Promise<string> {
  return prompt({ choices, message, type: "select" });
}

export async function promptNamedResource(
  prompt: PromptFn,
  message: string,
  resources: ReadonlyArray<NamedResource>,
  label: "app" | "deployment" | "team",
  inferSoleEntry: boolean,
): Promise<NamedResource> {
  if (resources.length === 0) {
    throw new UsageError(`No ${label}s are available. Create one first.`);
  }

  const [only] = resources;
  if (inferSoleEntry && resources.length === 1 && only !== undefined) {
    return only;
  }

  const selectedId = await promptSelect(
    prompt,
    message,
    resources.map((resource) => ({ title: resource.name, value: resource.id })),
  );
  const chosen = resources.find((resource) => resource.id === selectedId);
  if (chosen === undefined) {
    throw new UsageError(`Invalid ${label} selection.`);
  }

  return chosen;
}

export async function listTeams(
  deps: CliDeps,
  target: ApiTarget,
): Promise<NamedResource[]> {
  return listNamedResources(deps, target, "/v1/teams", "teams");
}

export async function listApps(
  deps: CliDeps,
  target: ApiTarget,
  teamId: string,
): Promise<NamedResource[]> {
  return listNamedResources(deps, target, teamAppsPath(teamId), "apps");
}

export async function listDeployments(
  deps: CliDeps,
  target: ApiTarget,
  appId: string,
): Promise<NamedResource[]> {
  return listNamedResources(
    deps,
    target,
    `/v1/apps/${encodeURIComponent(appId)}/deployments`,
    "deployments",
  );
}

async function listNamedResources(
  deps: CliDeps,
  target: ApiTarget,
  pathname: string,
  wrapperKey: "apps" | "deployments" | "teams",
): Promise<NamedResource[]> {
  const response = await authenticatedRequest(deps, target, pathname, {
    method: "GET",
  });
  if (!isRecord(response) || !Array.isArray(response[wrapperKey])) {
    throw new UsageError(`Malformed ${wrapperKey} response.`);
  }

  return response[wrapperKey].filter(isRecord).flatMap((entry) =>
    typeof entry.id === "string" && typeof entry.name === "string"
      ? [{ id: entry.id, name: entry.name }]
      : [],
  );
}

export async function listReleaseChoices(
  deps: CliDeps,
  target: ApiTarget,
  deploymentId: string,
): Promise<SelectChoice[]> {
  const choices: SelectChoice[] = [];
  let offset = 0;

  for (;;) {
    const response = await authenticatedRequest(
      deps,
      target,
      relativePathWithQuery(
        `/v1/deployments/${encodeURIComponent(deploymentId)}/releases`,
        { limit: RELEASE_LABEL_PAGE_SIZE, offset },
      ),
      { method: "GET" },
    );
    if (!isRecord(response) || !Array.isArray(response.releases)) {
      throw new UsageError("Malformed releases response.");
    }

    for (const entry of response.releases) {
      const release = isRecord(entry) && isRecord(entry.release) ? entry.release : undefined;
      if (typeof release?.release_label !== "string") {
        continue;
      }

      const hint = [release.status, release.target_binary_version]
        .filter((part): part is string => typeof part === "string")
        .join(" · ");

      choices.push({
        ...(hint.length > 0 ? { hint } : {}),
        title: release.release_label,
        value: release.release_label,
      });
    }

    const pagination = isRecord(response.pagination) ? response.pagination : undefined;
    if (
      pagination === undefined ||
      typeof pagination.limit !== "number" ||
      typeof pagination.offset !== "number" ||
      typeof pagination.total !== "number"
    ) {
      break;
    }

    const nextOffset = pagination.offset + pagination.limit;
    if (nextOffset >= pagination.total || nextOffset <= offset) {
      break;
    }
    offset = nextOffset;
  }

  return choices;
}

export async function listTokenChoices(
  deps: CliDeps,
  target: ApiTarget,
): Promise<SelectChoice[]> {
  const response = await authenticatedRequest(deps, target, "/v1/auth/tokens", {
    method: "GET",
  });
  if (!isRecord(response) || !Array.isArray(response.api_tokens)) {
    throw new UsageError("Malformed tokens response.");
  }

  return response.api_tokens.filter(isRecord).flatMap((entry) => {
    if (typeof entry.id !== "string" || typeof entry.display_name !== "string") {
      return [];
    }

    const hint = [
      typeof entry.masked_prefix === "string" ? entry.masked_prefix : undefined,
      entry.id,
    ]
      .filter((part): part is string => part !== undefined && part.length > 0)
      .join(" · ");

    return [{ hint, title: entry.display_name, value: entry.id }];
  });
}

export async function listBinaryVersionChoices(
  deps: CliDeps,
  target: ApiTarget,
  deploymentId: string,
): Promise<SelectChoice[]> {
  const response = await authenticatedRequest(
    deps,
    target,
    `/v1/deployments/${encodeURIComponent(deploymentId)}/binary-versions`,
    { method: "GET" },
  );
  if (!isRecord(response) || !Array.isArray(response.binary_versions)) {
    throw new UsageError("Malformed binary versions response.");
  }

  return response.binary_versions.filter(isRecord).flatMap((entry) => {
    if (typeof entry.binary_version !== "string") {
      return [];
    }

    const currentLabel =
      isRecord(entry.current_release) &&
      typeof entry.current_release.release_label === "string"
        ? entry.current_release.release_label
        : undefined;
    const hint = [
      typeof entry.source === "string" ? entry.source : undefined,
      typeof entry.embedded_package_hash === "string" ? "embedded bundle" : undefined,
      currentLabel,
    ]
      .filter((part): part is string => part !== undefined)
      .join(" · ");

    return [
      {
        ...(hint.length > 0 ? { hint } : {}),
        title: entry.binary_version,
        value: entry.binary_version,
      },
    ];
  });
}

function isFeatureUnavailable(error: unknown): boolean {
  return (
    error instanceof ServerFeatureUnavailableError ||
    (error instanceof HttpProblemError && error.responseStatus === 501)
  );
}

function extractFailureReasonKeys(reasons: unknown): string[] {
  if (!isRecord(reasons)) {
    return [];
  }

  return Object.entries(reasons)
    .filter(([, count]) => typeof count !== "number" || count > 0)
    .map(([reason]) => reason);
}

export async function listFailureReasonChoices(
  deps: CliDeps,
  target: ApiTarget,
  scope: { id: string; kind: "deployment" | "release" },
): Promise<SelectChoice[]> {
  try {
    const pathname =
      scope.kind === "deployment"
        ? relativePathWithQuery(
            `/v1/metrics/deployments/${encodeURIComponent(scope.id)}`,
            { limit: 100 },
          )
        : `/v1/metrics/releases/${encodeURIComponent(scope.id)}`;
    const response = await authenticatedRequest(deps, target, pathname, {
      method: "GET",
    });
    if (!isRecord(response)) {
      return [];
    }

    if (scope.kind === "release") {
      const metrics =
        isRecord(response.release) && isRecord(response.release.metrics)
          ? response.release.metrics
          : undefined;
      const reasons = isRecord(metrics?.failure_reasons)
        ? metrics.failure_reasons
        : undefined;
      if (reasons === undefined) {
        return [];
      }

      return Object.entries(reasons)
        .filter(([, count]) => typeof count !== "number" || count > 0)
        .map(([reason, count]) => ({
          ...(typeof count === "number" ? { hint: String(count) } : {}),
          title: reason,
          value: reason,
        }));
    }

    const keys = new Set<string>();
    const summaryMetrics =
      isRecord(response.summary) && isRecord(response.summary.metrics)
        ? response.summary.metrics
        : undefined;
    for (const key of extractFailureReasonKeys(summaryMetrics?.failure_reasons)) {
      keys.add(key);
    }
    if (keys.size === 0 && Array.isArray(response.releases)) {
      for (const row of response.releases) {
        if (isRecord(row) && isRecord(row.metrics)) {
          for (const key of extractFailureReasonKeys(row.metrics.failure_reasons)) {
            keys.add(key);
          }
        }
      }
    }

    return [...keys].map((reason) => ({ title: reason, value: reason }));
  } catch (error) {
    if (isFeatureUnavailable(error)) {
      return [];
    }
    throw error;
  }
}

export async function listFailureCodeChoices(
  deps: CliDeps,
  target: ApiTarget,
  scope: { id: string; kind: "deployment" | "release" },
  reason: string,
): Promise<SelectChoice[]> {
  try {
    const scopePath =
      scope.kind === "deployment"
        ? `deployments/${encodeURIComponent(scope.id)}`
        : `releases/${encodeURIComponent(scope.id)}`;
    const response = await authenticatedRequest(
      deps,
      target,
      relativePathWithQuery(`/v1/metrics/${scopePath}/failures`, { reason }),
      { method: "GET" },
    );
    if (!isRecord(response) || !Array.isArray(response.codes)) {
      return [];
    }

    return response.codes.filter(isRecord).flatMap((entry) => {
      const countHint =
        typeof entry.count === "number" ? String(entry.count) : undefined;
      if (entry.code === null) {
        return [
          {
            ...(countHint !== undefined ? { hint: countHint } : {}),
            title: "(no code)",
            value: NO_CODE_CHOICE_SENTINEL,
          },
        ];
      }
      if (typeof entry.code === "string" && entry.code.length > 0) {
        return [
          {
            ...(countHint !== undefined ? { hint: countHint } : {}),
            title: entry.code,
            value: entry.code,
          },
        ];
      }
      return [];
    });
  } catch (error) {
    if (isFeatureUnavailable(error)) {
      return [];
    }
    throw error;
  }
}

function relativePathWithQuery(
  pathname: string,
  query: Record<string, number | string | undefined>,
): string {
  const url = new URL(
    buildApiUrlWithQuery("http://placeholder.invalid", pathname, query),
  );
  return `${url.pathname}${url.search}`;
}
