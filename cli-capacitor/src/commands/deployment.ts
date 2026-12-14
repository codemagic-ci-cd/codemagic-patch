// deployment create | list | rename | remove | clear | metrics | history —
// cli/src/commands/deployment*.ts (@codemagic/patch-cli 0.4.0): the same endpoints and
// bodies, and the same rule for what needs confirmation (`remove` and `clear`).
// See cli-capacitor-tech-spec › Provenance.

import { authenticatedRequest } from "../authenticatedRequest";
import {
  APP_SELECTOR_FLAGS,
  APP_USAGE,
  CONNECTION_FLAGS,
  DEPLOYMENT_SELECTOR_FLAGS,
  DEPLOYMENT_USAGE,
  deletedOutput,
  describeSelector,
  FORMAT_FLAG,
  PAGINATION_FLAGS,
  paginationFooter,
  readApiTarget,
  readAppSelector,
  readBoolean,
  readDeploymentSelector,
  readFormat,
  readPagination,
  readValidatedInputs,
  requireString,
  YES_FLAG,
  type CommandDefinition,
  type CommandOutput,
} from "../command";
import { assertConsentPossible, enforceMutationSafety } from "../mutation";
import { isRecord } from "../output";
import { HttpProblemError, ServerFeatureUnavailableError } from "../problem-details";
import { pathWithQuery, resolveAppId, resolveDeploymentId } from "../resolveNames";
import { releaseListOutput } from "./releaseManage";

const DEPLOYMENT_FIELDS = [
  ["name", "name"],
  ["id", "id"],
  ["deployment key", "deployment_key"],
  ["protected", "protected"],
  ["app", "app_id"],
  ["created", "created_at"],
] as const;

function deploymentRecord(result: unknown): CommandOutput {
  return {
    fields: DEPLOYMENT_FIELDS,
    json: result,
    kind: "record",
    record: isRecord(result) ? result.deployment : result,
  };
}

const deploymentCreate: CommandDefinition = {
  flags: [
    { help: "Name of the new deployment, e.g. Beta", name: "name", type: "string", value: "name" },
    {
      help: "Only a team admin or owner can rename or delete it (Staging and Production are)",
      name: "protected",
      type: "boolean",
    },
    ...APP_SELECTOR_FLAGS,
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  mutatesWithoutConfirm: true,
  path: ["deployment", "create"],
  run: async (values, deps) => {
    const { name, selector, target } = readValidatedInputs({
      name: () => requireString(values, "name"),
      selector: () => readAppSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const appId = await resolveAppId(deps, target, selector);
    const path = `/v1/apps/${encodeURIComponent(appId)}/deployments`;
    const isProtected = readBoolean(values, "protected");

    // A server that predates `protected` ignores it: check its deployments
    // first, and the created one in case the app had none.
    if (isProtected) {
      const listed = await authenticatedRequest(deps, target, path, { method: "GET" });
      const deployments = isRecord(listed) ? listed.deployments : undefined;
      if (Array.isArray(deployments) && deployments.some((row) => !hasProtectedField(row))) {
        throw protectedUnsupportedError(target.serverUrl, PROTECTED_UNSUPPORTED_NO_CHANGE_MESSAGE);
      }
    }

    const result = await authenticatedRequest(deps, target, path, {
      body: JSON.stringify({ name, ...(isProtected ? { protected: true } : {}) }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": deps.randomUUID(),
      },
      method: "POST",
    });
    const created = isRecord(result) ? result.deployment : undefined;
    if (isProtected && isRecord(created) && !hasProtectedField(created)) {
      throw protectedUnsupportedError(target.serverUrl, PROTECTED_UNSUPPORTED_IGNORED_MESSAGE);
    }

    return deploymentRecord(result);
  },
  summary: "Add a deployment to an app",
  usage: `${APP_USAGE} --name <name> [--protected] [flags]`,
};

const PROTECTED_UNSUPPORTED_NO_CHANGE_MESSAGE =
  "This server does not support protected deployments (server too old). Upgrade the server and re-run; no deployment was created.";

const PROTECTED_UNSUPPORTED_IGNORED_MESSAGE =
  "This server does not support protected deployments (server too old), so the deployment was created unprotected. Upgrade the server, then have a team admin protect it.";

function hasProtectedField(deployment: unknown): boolean {
  return isRecord(deployment) && "protected" in deployment;
}

function protectedUnsupportedError(serverUrl: string, message: string): ServerFeatureUnavailableError {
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

const deploymentList: CommandDefinition = {
  flags: [...APP_SELECTOR_FLAGS, ...CONNECTION_FLAGS, FORMAT_FLAG],
  notes: [
    "The DEPLOYMENT KEY column is what the SDK's `deploymentKey` setting takes — one key",
    "per platform, from that platform's own app.",
  ],
  path: ["deployment", "list"],
  run: async (values, deps) => {
    const { selector, target } = readValidatedInputs({
      selector: () => readAppSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const appId = await resolveAppId(deps, target, selector);
    const result = await authenticatedRequest(
      deps,
      target,
      `/v1/apps/${encodeURIComponent(appId)}/deployments`,
      { method: "GET" },
    );

    return {
      columns: [
        { header: "NAME", path: "name" },
        { header: "ID", path: "id" },
        { header: "PROTECTION", path: "protection" },
        { header: "DEPLOYMENT KEY", path: "deployment_key" },
      ],
      empty: "This app has no deployments.",
      json: result,
      kind: "list",
      rows:
        isRecord(result) && Array.isArray(result.deployments)
          ? result.deployments
              .filter(isRecord)
              .map((deployment) => ({
                ...deployment,
                protection: formatDeploymentProtection(deployment),
              }))
          : [],
    };
  },
  summary: "List an app's deployments and their deployment keys",
  usage: `${APP_USAGE} [flags]`,
};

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

const deploymentRename: CommandDefinition = {
  flags: [
    { help: "The deployment's new name", name: "new-name", type: "string", value: "name" },
    ...DEPLOYMENT_SELECTOR_FLAGS,
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  mutatesWithoutConfirm: true,
  notes: ["The deployment key does not change, so installed apps are unaffected."],
  path: ["deployment", "rename"],
  run: async (values, deps) => {
    const { name, selector, target } = readValidatedInputs({
      name: () => requireString(values, "new-name"),
      selector: () => readDeploymentSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const deploymentId = await resolveDeploymentId(deps, target, selector);

    return deploymentRecord(
      await authenticatedRequest(
        deps,
        target,
        `/v1/deployments/${encodeURIComponent(deploymentId)}`,
        {
          body: JSON.stringify({ name }),
          headers: { "content-type": "application/json" },
          method: "PATCH",
        },
      ),
    );
  },
  summary: "Rename a deployment",
  usage: `${DEPLOYMENT_USAGE} --new-name <name> [flags]`,
};

const deploymentRemove: CommandDefinition = {
  flags: [...DEPLOYMENT_SELECTOR_FLAGS, YES_FLAG, ...CONNECTION_FLAGS, FORMAT_FLAG],
  notes: [
    "Deletes the deployment and its releases. Apps built with its deployment key stop",
    "receiving updates. This cannot be undone.",
  ],
  path: ["deployment", "remove"],
  run: async (values, deps) => {
    const { selector, target } = readValidatedInputs({
      selector: () => readDeploymentSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const consent = {
      commandName: "deployment remove",
      format: readFormat(values),
      nonInteractive: readBoolean(values, "non-interactive"),
      yes: readBoolean(values, "yes"),
    };
    // As in `app remove`: fail fast on a missing --yes, but ask about the resolved id.
    assertConsentPossible(deps, consent);
    const deploymentId = await resolveDeploymentId(deps, target, selector);
    await enforceMutationSafety(deps, {
      ...consent,
      fields: [
        ["serverUrl", target.serverUrl],
        ["deployment", describeSelector(selector)],
        ["deploymentId", deploymentId],
      ],
    });
    await authenticatedRequest(
      deps,
      target,
      `/v1/deployments/${encodeURIComponent(deploymentId)}`,
      { method: "DELETE" },
    );

    return deletedOutput("deployment", deploymentId, `Removed deployment ${deploymentId}.`);
  },
  summary: "Delete a deployment and its releases",
  usage: `${DEPLOYMENT_USAGE} [--yes] [flags]`,
};

const deploymentClear: CommandDefinition = {
  flags: [...DEPLOYMENT_SELECTOR_FLAGS, YES_FLAG, ...CONNECTION_FLAGS, FORMAT_FLAG],
  notes: [
    "Removes the deployment's release history, registered binary versions and their",
    "embedded bundles; the deployment and its key remain. Devices fall back to the",
    "bundle built into the app.",
  ],
  path: ["deployment", "clear"],
  run: async (values, deps) => {
    const { selector, target } = readValidatedInputs({
      selector: () => readDeploymentSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const deploymentId = await resolveDeploymentId(deps, target, selector);
    await enforceMutationSafety(deps, {
      commandName: "deployment clear",
      fields: [
        ["serverUrl", target.serverUrl],
        ["deploymentId", deploymentId],
        ["removes", "release history, registered binary versions and their embedded bundles"],
      ],
      format: readFormat(values),
      nonInteractive: readBoolean(values, "non-interactive"),
      yes: readBoolean(values, "yes"),
    });
    const result = await authenticatedRequest(
      deps,
      target,
      `/v1/deployments/${encodeURIComponent(deploymentId)}/clear`,
      { method: "POST" },
    );

    return {
      json: result,
      kind: "action",
      summary: `Cleared the release history, registered binary versions and their embedded bundles of deployment ${deploymentId}.`,
    };
  },
  summary: "Remove a deployment's releases, registered binary versions and embedded bundles",
  usage: `${DEPLOYMENT_USAGE} [--yes] [flags]`,
};

const deploymentMetrics: CommandDefinition = {
  flags: [...DEPLOYMENT_SELECTOR_FLAGS, ...PAGINATION_FLAGS, ...CONNECTION_FLAGS, FORMAT_FLAG],
  path: ["deployment", "metrics"],
  run: async (values, deps) => {
    const { pagination, selector, target } = readValidatedInputs({
      selector: () => readDeploymentSelector(values),
      pagination: () => readPagination(values),
      target: () => readApiTarget(values, deps),
    });
    const deploymentId = await resolveDeploymentId(deps, target, selector);
    const result = await authenticatedRequest(
      deps,
      target,
      pathWithQuery(`/v1/metrics/deployments/${encodeURIComponent(deploymentId)}`, pagination),
      { method: "GET" },
    );
    const rows =
      isRecord(result) && Array.isArray(result.releases) ? result.releases.filter(isRecord) : [];

    return {
      columns: [
        { header: "LABEL", path: "release_label" },
        { header: "TARGET", path: "target_binary_version" },
        { header: "ACTIVE", path: "metrics.active" },
        { header: "DOWNLOADED", path: "metrics.downloaded" },
        { header: "READY", path: "metrics.installed" },
        { header: "APPLIED", path: "metrics.success" },
        { header: "FAILED", path: "metrics.failed" },
      ],
      empty: "No release of this deployment has reported metrics yet.",
      ...paginationFooter(result, rows.length, "releases"),
      json: result,
      kind: "list",
      rows,
    };
  },
  summary: "Show adoption numbers for each release of a deployment",
  usage: `${DEPLOYMENT_USAGE} [--limit <n>] [--offset <n>] [flags]`,
};

const deploymentHistory: CommandDefinition = {
  flags: [...DEPLOYMENT_SELECTOR_FLAGS, ...PAGINATION_FLAGS, ...CONNECTION_FLAGS, FORMAT_FLAG],
  notes: ["The same as `release list --include metrics`."],
  path: ["deployment", "history"],
  run: async (values, deps) => releaseListOutput(values, deps, true),
  summary: "List a deployment's releases with their metrics",
  usage: `${DEPLOYMENT_USAGE} [--limit <n>] [--offset <n>] [flags]`,
};

export const deploymentCommands: readonly CommandDefinition[] = [
  deploymentCreate,
  deploymentList,
  deploymentRename,
  deploymentRemove,
  deploymentClear,
  deploymentMetrics,
  deploymentHistory,
];
