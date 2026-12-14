// Prompt primitives shared by `init` and the interactive resolution of missing
// required flags. Both ask the same questions about the same things, so they
// must ask them the same way — the wording and the shape of every choice list
// live here rather than in either caller.

import { authenticatedRequest } from "./authenticatedRequest";
import { HOSTED_SERVER_URL } from "./branding";
import {
  assertHttpUrl,
  buildApiUrl,
  buildApiUrlWithQuery,
  UsageError,
  ValidationError,
  type CommandDeps,
} from "./commands/shared";
import { isRecord, writeLine } from "./output";
import {
  HttpProblemError,
  ServerFeatureUnavailableError,
} from "./problem-details";
import type { PromptFn, SelectChoice } from "./prompt";
import { assertExplicitBinaryVersion } from "./targetBinaryVersion";

export type NamedResource = {
  id: string;
  name: string;
  /** Listed for an app: `null` when none is recorded, absent from an older server. */
  platform?: "android" | "ios" | null;
};

export type ResourceLabel = "app" | "deployment" | "team";

/**
 * Re-asked rather than rejected: a URL typed without its scheme used to end
 * the run with the same message this now prints above the next question, and
 * the mistyped value stays in the field so the fix is an edit, not a retype.
 * A non-empty answer always comes back passing `assertHttpUrl`, which callers
 * still apply to flag and environment values that never went through a prompt.
 *
 * An empty answer is handed back as it is, not re-asked: the prompt layer
 * refuses one before it gets here, so an empty answer only ever comes from a
 * caller's own prompt double, and the flag resolver's contract is that an
 * answer which does not unblock its parse ends the round rather than looping.
 */
export async function promptServerUrl(
  deps: Pick<CommandDeps, "stderr">,
  prompt: PromptFn,
  initial: string | undefined,
): Promise<string> {
  for (;;) {
    const value = String(
      await prompt({ initial, message: "Server URL", type: "text" }),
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

      if (deps.stderr !== undefined) {
        writeLine(deps.stderr, error.message);
      }
      initial = value;
    }
  }
}

/**
 * `login` with nothing naming a server. Hosted has one address. A server the
 * user hosts still has to be typed, the same way every other command asks.
 * Anything other than the hosted choice falls through to that prompt, so a
 * stray answer cannot sign in to the hosted service.
 */
export async function promptLoginServerUrl(
  deps: Pick<CommandDeps, "stderr">,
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
  const value = Array.isArray(answer) ? answer[0] : answer;
  if (value === "hosted") {
    return HOSTED_SERVER_URL;
  }
  return promptServerUrl(deps, prompt, undefined);
}

export async function promptResource(
  prompt: PromptFn,
  message: string,
  resources: NamedResource[],
  label: ResourceLabel,
): Promise<NamedResource> {
  if (resources.length === 0) {
    throw new UsageError(`No ${label}s are available. Create one first.`);
  }

  const value = await prompt({
    choices: resources.map((resource) => ({
      title: resource.name,
      value: resource.id,
    })),
    message,
    type: "select",
  });
  const selectedId = Array.isArray(value) ? value[0] : value;
  const chosen = resources.find((resource) => resource.id === selectedId);
  if (chosen === undefined) {
    throw new UsageError(`Invalid ${label} selection.`);
  }

  return chosen;
}

/**
 * Not an id any server issues, so it cannot collide with a real selection.
 */
const CREATE_NEW = "__create_new__";

/**
 * The same picker, plus a way out of it: choose an existing resource, or say
 * that none of them is the one and it should be created.
 *
 * Offered where a list that is missing what the user needs would otherwise be
 * a dead end they can only leave by running another command — a team that
 * holds another project's apps, or one where a previous run created some of
 * this project's and stopped.
 */
export async function promptResourceOrCreate(
  prompt: PromptFn,
  message: string,
  resources: NamedResource[],
  label: ResourceLabel,
  createTitle: string,
): Promise<NamedResource | "create"> {
  const value = await prompt({
    choices: [
      ...resources.map((resource) => ({
        title: resource.name,
        value: resource.id,
      })),
      { title: createTitle, value: CREATE_NEW },
    ],
    message,
    type: "select",
  });

  const selectedId = Array.isArray(value) ? value[0] : value;
  if (selectedId === CREATE_NEW) {
    return "create";
  }

  const chosen = resources.find((resource) => resource.id === selectedId);
  if (chosen === undefined) {
    throw new UsageError(`Invalid ${label} selection.`);
  }

  return chosen;
}

/**
 * A name for something about to be created. Free text, so unlike the selects
 * there is nothing to constrain it to — the parser still validates what comes
 * back, and an unusable answer ends the round rather than looping.
 */
export async function promptName(
  prompt: PromptFn,
  noun: string,
  initial?: string,
): Promise<string> {
  const value = await prompt({
    ...(initial !== undefined ? { initial } : {}),
    message: `Name for the new ${noun}`,
    type: "text",
  });

  return String(value).trim();
}

/** Free text the user has to supply, with the flag it stands for as the ask. */
export async function promptValue(
  prompt: PromptFn,
  message: string,
): Promise<string> {
  const value = await prompt({ message, type: "text" });

  return String(value).trim();
}

/**
 * Whole percent 1–100. Re-asked rather than rejected, same as a mistyped
 * server URL: the default stays in the field so accepting it is one Enter.
 */
export async function promptRolloutPercentage(
  deps: Pick<CommandDeps, "stderr">,
  prompt: PromptFn,
  initial = "100",
): Promise<number> {
  for (;;) {
    const raw = String(
      await prompt({
        initial,
        message: "Rollout percentage",
        type: "text",
      }),
    ).trim();

    if (/^\d+$/u.test(raw)) {
      const value = Number(raw);
      if (value >= 1 && value <= 100) {
        return value;
      }
    }

    if (deps.stderr !== undefined) {
      writeLine(
        deps.stderr,
        "--rollout-percentage must be an integer between 1 and 100",
      );
    }
    initial = raw.length > 0 ? raw : initial;
  }
}

/** One of a fixed set — a role, a yes/no setting. */
export async function promptChoice(
  prompt: PromptFn,
  message: string,
  choices: readonly string[],
): Promise<string> {
  return promptSelect(
    prompt,
    message,
    choices.map((choice) => ({ title: choice, value: choice })),
  );
}

/** `promptChoice` for choices that carry their own title or hint. */
export async function promptSelect(
  prompt: PromptFn,
  message: string,
  choices: SelectChoice[],
): Promise<string> {
  const value = await prompt({ choices, message, type: "select" });

  return Array.isArray(value) ? (value[0] ?? "") : value;
}

export const TEAM_ROLES = ["viewer", "developer", "admin", "owner"] as const;

/**
 * Release labels live on the server and nobody memorises them, so the list is
 * fetched rather than typed. Newest first: a rollback or a promote is almost
 * always about something recent.
 */
const RELEASE_LABEL_PAGE_SIZE = 100;

export async function listReleaseLabels(
  deps: CommandDeps,
  serverUrl: string,
  deploymentId: string,
  token: string | undefined,
): Promise<string[]> {
  const releases = await listReleaseChoices(deps, serverUrl, deploymentId, token);

  return releases.map((release) => release.value);
}

/**
 * The same list as `listReleaseLabels`, each label carrying its status and
 * target binary version as a hint: enough to tell a disabled or
 * other-version release apart before picking it.
 */
export async function listReleaseChoices(
  deps: CommandDeps,
  serverUrl: string,
  deploymentId: string,
  token: string | undefined,
): Promise<SelectChoice[]> {
  const labels: SelectChoice[] = [];
  let rows = 0;
  let offset = 0;

  // The server pages this listing, and execution's release resolver walks
  // every page — a picker that stopped at the first page would silently hide
  // the very release the user came to promote or roll back to.
  while (true) {
    const response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url: buildApiUrlWithQuery(
        serverUrl,
        "/v1/deployments/" + encodeURIComponent(deploymentId) + "/releases",
        { limit: RELEASE_LABEL_PAGE_SIZE, offset },
      ),
    });

    if (!isRecord(response) || !Array.isArray(response.releases)) {
      throw new UsageError("Malformed releases response");
    }

    // Each entry nests the release under its own key, the same shape
    // `release list` renders from. Reading the label off the wrapper yields
    // undefined for every row, which is indistinguishable from an empty
    // deployment unless it is caught here.
    rows += response.releases.length;
    labels.push(
      ...response.releases.filter(isRecord).flatMap((entry) => {
        const release = isRecord(entry.release) ? entry.release : undefined;

        if (typeof release?.release_label !== "string") {
          return [];
        }

        const hint = [release.status, release.target_binary_version]
          .filter((part): part is string => typeof part === "string")
          .join(" · ");

        return [
          {
            ...(hint.length > 0 ? { hint } : {}),
            title: release.release_label,
            value: release.release_label,
          },
        ];
      }),
    );

    // A server that does not page (no well-formed pagination block) has sent
    // everything it has; otherwise walk forward until the total is covered,
    // refusing to loop on a page that fails to advance.
    const pagination = isRecord(response.pagination)
      ? response.pagination
      : undefined;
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

  if (labels.length === 0 && rows > 0) {
    throw new UsageError(
      "Could not read release labels from the server response. Pass --label explicitly.",
    );
  }

  return labels;
}

export async function promptBundler(
  prompt: PromptFn,
  detected: "expo" | "metro",
): Promise<"expo" | "metro"> {
  const value = await prompt({
    choices: [
      { title: "metro", value: "metro" },
      { title: "expo", value: "expo" },
    ],
    initial: detected === "expo" ? 1 : 0,
    message: "Select bundler",
    type: "select",
  });

  return value === "expo" ? "expo" : "metro";
}

/**
 * Single-platform variant of the multiselect `init` uses: release-react and
 * bundle each publish for exactly one platform, so offering a checkbox list
 * would let the user pick a combination the command cannot honour.
 */
export async function promptPlatform(
  prompt: PromptFn,
  detected: Array<"android" | "ios">,
): Promise<"android" | "ios"> {
  const ordered: Array<"android" | "ios"> =
    detected.length > 0 ? detected : ["ios", "android"];
  const value = await prompt({
    choices: ordered.map((platform) => ({ title: platform, value: platform })),
    message: "Select platform",
    type: "select",
  });

  return value === "android" ? "android" : "ios";
}

export async function listNamedResources(
  deps: CommandDeps,
  serverUrl: string,
  pathname: string,
  token: string | undefined,
  wrapperKey: "apps" | "deployments" | "teams",
): Promise<NamedResource[]> {
  const response = await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl,
    token,
    url: buildApiUrl(serverUrl, pathname),
  });

  if (!isRecord(response) || !Array.isArray(response[wrapperKey])) {
    throw new UsageError(`Malformed ${wrapperKey} response`);
  }

  return response[wrapperKey].map((resource) => {
    if (
      !isRecord(resource) ||
      typeof resource.id !== "string" ||
      typeof resource.name !== "string"
    ) {
      throw new UsageError(`Malformed ${wrapperKey} response`);
    }

    return {
      id: resource.id,
      name: resource.name,
      ...(wrapperKey === "apps" && "platform" in resource
        ? {
            platform:
              resource.platform === "ios" || resource.platform === "android"
                ? resource.platform
                : null,
          }
        : {}),
    };
  });
}

export const CUSTOM_CHOICE_SENTINEL = "__custom_choice__";
export const NO_CODE_CHOICE_SENTINEL = "__no_code__";

export async function promptWebhookUrl(
  deps: Pick<CommandDeps, "stderr">,
  prompt: PromptFn,
  initial?: string,
): Promise<string> {
  for (;;) {
    const value = String(
      await prompt({ initial, message: "Webhook URL", type: "text" }),
    ).trim();
    if (value.length === 0) {
      return value;
    }

    try {
      return assertHttpUrl(value, "Webhook URL");
    } catch (error) {
      if (!(error instanceof ValidationError)) {
        throw error;
      }

      if (deps.stderr !== undefined) {
        writeLine(deps.stderr, error.message);
      }
      initial = value;
    }
  }
}

export async function promptTargetBinaryVersion(
  deps: Pick<CommandDeps, "stderr">,
  prompt: PromptFn,
  initial?: string,
): Promise<string> {
  for (;;) {
    const value = String(
      await prompt({ initial, message: "Target binary version", type: "text" }),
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

      if (deps.stderr !== undefined) {
        writeLine(deps.stderr, error.message);
      }
      initial = value;
    }
  }
}

export async function listTokenChoices(
  deps: CommandDeps,
  serverUrl: string,
  token: string | undefined,
): Promise<SelectChoice[]> {
  const response = await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl,
    token,
    url: buildApiUrl(serverUrl, "/v1/auth/tokens"),
  });

  if (!isRecord(response) || !Array.isArray(response.api_tokens)) {
    throw new UsageError("Malformed tokens response");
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

export async function listWebhookChoices(
  deps: CommandDeps,
  serverUrl: string,
  teamId: string,
  token: string | undefined,
): Promise<SelectChoice[]> {
  const response = await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl,
    token,
    url: buildApiUrl(
      serverUrl,
      `/v1/teams/${encodeURIComponent(teamId)}/webhooks`,
    ),
  });

  if (!isRecord(response) || !Array.isArray(response.webhooks)) {
    throw new UsageError("Malformed webhooks response");
  }

  return response.webhooks.filter(isRecord).flatMap((entry) => {
    if (typeof entry.id !== "string" || typeof entry.url !== "string") {
      return [];
    }

    const hint = [
      typeof entry.status === "string" ? entry.status : undefined,
      typeof entry.description === "string" && entry.description.length > 0
        ? entry.description
        : undefined,
    ]
      .filter((part): part is string => part !== undefined)
      .join(" · ");

    return [
      {
        ...(hint.length > 0 ? { hint } : {}),
        title: entry.url,
        value: entry.id,
      },
    ];
  });
}

const WEBHOOK_DELIVERY_PICKER_LIMIT = 50;

export async function listWebhookDeliveryChoices(
  deps: CommandDeps,
  serverUrl: string,
  webhookId: string,
  token: string | undefined,
): Promise<SelectChoice[]> {
  const response = await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl,
    token,
    url: buildApiUrlWithQuery(
      serverUrl,
      `/v1/webhooks/${encodeURIComponent(webhookId)}/deliveries`,
      { limit: WEBHOOK_DELIVERY_PICKER_LIMIT },
    ),
  });

  if (!isRecord(response) || !Array.isArray(response.deliveries)) {
    throw new UsageError("Malformed webhook deliveries response");
  }

  return response.deliveries.filter(isRecord).flatMap((entry) => {
    if (typeof entry.id !== "string") {
      return [];
    }

    const eventType =
      typeof entry.event_type === "string" ? entry.event_type : "delivery";
    const status = typeof entry.status === "string" ? entry.status : undefined;
    const title = status !== undefined ? `${eventType} (${status})` : eventType;
    const hint = [
      typeof entry.last_response_status === "number"
        ? `HTTP ${entry.last_response_status}`
        : undefined,
      typeof entry.created_at === "string" ? entry.created_at : undefined,
      entry.id,
    ]
      .filter((part): part is string => part !== undefined)
      .join(" · ");

    return [{ hint, title, value: entry.id }];
  });
}

export async function listPendingInvitationChoices(
  deps: CommandDeps,
  serverUrl: string,
  teamId: string,
  token: string | undefined,
): Promise<SelectChoice[]> {
  const response = await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl,
    token,
    url: buildApiUrlWithQuery(serverUrl, "/v1/iam/invitations", {
      status: "pending",
      team_id: teamId,
    }),
  });

  if (!isRecord(response) || !Array.isArray(response.invitations)) {
    throw new UsageError("Malformed invitations response");
  }

  return response.invitations.filter(isRecord).flatMap((entry) => {
    if (typeof entry.id !== "string") {
      return [];
    }

    const target =
      typeof entry.email === "string" && entry.email.length > 0
        ? entry.email
        : typeof entry.github_handle === "string" && entry.github_handle.length > 0
          ? `@${entry.github_handle}`
          : entry.id;
    const roleKey =
      isRecord(entry.role) && typeof entry.role.key === "string"
        ? entry.role.key
        : undefined;
    const hint = [roleKey, entry.id]
      .filter((part): part is string => part !== undefined)
      .join(" · ");

    return [{ hint, title: target, value: entry.id }];
  });
}

export async function listBinaryVersionChoices(
  deps: CommandDeps,
  serverUrl: string,
  deploymentId: string,
  token: string | undefined,
): Promise<SelectChoice[]> {
  const response = await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl,
    token,
    url: buildApiUrl(
      serverUrl,
      `/v1/deployments/${encodeURIComponent(deploymentId)}/binary-versions`,
    ),
  });

  if (!isRecord(response) || !Array.isArray(response.binary_versions)) {
    throw new UsageError("Malformed binary versions response");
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

/**
 * Lists failure reason keys from page 1 of deployment metrics or a release's
 * metrics. Counts across deployment pages are not additive (hashes recur across
 * pages), so deployment scope surfaces keys only and callers offer a custom
 * text escape hatch.
 */
export async function listFailureReasonChoices(
  deps: CommandDeps,
  serverUrl: string,
  scope: { kind: "deployment"; id: string } | { kind: "release"; id: string },
  token: string | undefined,
): Promise<SelectChoice[]> {
  try {
    const url =
      scope.kind === "deployment"
        ? buildApiUrlWithQuery(
            serverUrl,
            `/v1/metrics/deployments/${encodeURIComponent(scope.id)}`,
            { limit: 100 },
          )
        : buildApiUrl(
            serverUrl,
            `/v1/metrics/releases/${encodeURIComponent(scope.id)}`,
          );
    const response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url,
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
  deps: CommandDeps,
  serverUrl: string,
  scope: { kind: "deployment"; id: string } | { kind: "release"; id: string },
  reason: string,
  token: string | undefined,
): Promise<SelectChoice[]> {
  try {
    const scopePath =
      scope.kind === "deployment"
        ? `deployments/${encodeURIComponent(scope.id)}`
        : `releases/${encodeURIComponent(scope.id)}`;
    const response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url: buildApiUrlWithQuery(serverUrl, `/v1/metrics/${scopePath}/failures`, {
        reason,
      }),
    });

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
