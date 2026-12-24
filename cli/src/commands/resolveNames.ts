import type {
  AppPlatform,
  AppSelector,
  DeploymentSelector,
  ReleaseSelector,
  TeamSelector,
} from "../commandTypes";
import { teamAppsPath } from "../appFramework";
import { authenticatedRequest } from "../authenticatedRequest";
import { promptResource } from "../flagPrompts";
import { isRecord } from "../output";
import {
  extractDeploymentGateSnapshot,
  type DeploymentGateSnapshot,
} from "./releaseGatePreflight";
import {
  buildApiUrl,
  buildApiUrlWithQuery,
  canPromptOnStderr,
  type CommandDeps,
  UsageError,
} from "./shared";

type NamedResource = {
  /** Listed for a deployment. */
  deploymentKey?: string;
  id: string;
  name: string;
  /** Listed for an app; see {@link TargetApp.platform}. */
  platform?: AppPlatform | null;
};

/** The app a deployment selector names, as the release commands need it. */
export type TargetApp = {
  id: string;
  name: string;
  /**
   * `null`: the app has no platform recorded. Absent: the server predates the
   * field and records none.
   */
  platform?: AppPlatform | null;
};

type ReleaseResource = {
  id: string;
  releaseLabel: string;
};

const RELEASE_RESOLUTION_PAGE_SIZE = 100;

/**
 * Human-readable rendering of a deployment selector for prompts and errors:
 * the raw id when selected by id, otherwise the full `team/app/deployment`
 * path so name-based targets stay unambiguous across apps.
 */
export function formatDeploymentSelector(
  deployment: DeploymentSelector,
): string {
  if (deployment.deploymentId !== undefined) {
    return deployment.deploymentId;
  }

  return [
    deployment.teamId ?? deployment.teamName ?? deployment.appId,
    deployment.appName,
    deployment.deploymentName,
  ]
    .filter((value): value is string => value !== undefined)
    .join("/");
}

/** Sibling of formatDeploymentSelector for app selectors (`team/app`). */
export function formatAppSelector(app: AppSelector): string {
  if (app.appId !== undefined) {
    return app.appId;
  }

  return [app.teamId ?? app.teamName, app.appName]
    .filter((value): value is string => value !== undefined)
    .join("/");
}

export async function resolveDeploymentId(
  deployment: DeploymentSelector,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<string> {
  return (await resolveDeployment(deployment, serverUrl, token, deps, options)).id;
}

/**
 * Resolves a deployment selector to its id and, when resolved by name from
 * `GET /v1/apps/:appId/deployments`, preserves the deployment's release-gate
 * fields so callers can preflight without an extra round-trip.
 */
export async function resolveDeploymentTarget(
  deployment: DeploymentSelector,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<{
  deploymentId: string;
  deploymentKey?: string;
  phasedStart?: number | null;
  gateSnapshot: DeploymentGateSnapshot | null;
}> {
  const resolved = await resolveDeployment(
    deployment,
    serverUrl,
    token,
    deps,
    options,
  );
  return {
    deploymentId: resolved.id,
    ...(resolved.deploymentKey !== undefined
      ? { deploymentKey: resolved.deploymentKey }
      : {}),
    phasedStart: resolved.phasedStart,
    gateSnapshot: resolved.gateSnapshot,
  };
}

/**
 * The deployment's id, plus its key and release-gate snapshot when looked up
 * by name (not for `--deployment-id`).
 */
export async function resolveDeployment(
  deployment: DeploymentSelector,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<{
  deploymentKey?: string;
  phasedStart?: number | null;
  gateSnapshot: DeploymentGateSnapshot | null;
  id: string;
}> {
  if (deployment.deploymentId !== undefined) {
    return { gateSnapshot: null, id: deployment.deploymentId };
  }

  const appId = await resolveAppId(
    deployment.appId !== undefined
      ? { appId: deployment.appId }
      : deployment.teamId !== undefined
        ? { appName: deployment.appName, teamId: deployment.teamId }
        : deployment.teamName !== undefined
          ? { appName: deployment.appName, teamName: deployment.teamName }
          : { appName: deployment.appName },
    serverUrl,
    token,
    deps,
    options,
  );

  const response = await authenticatedRequest(deps, {
    init: {
      method: "GET",
    },
    serverUrl,
    token,
    url: buildApiUrl(
      serverUrl,
      `/v1/apps/${encodeURIComponent(appId)}/deployments`,
    ),
  });
  const deployments = parseNamedResourceList(response, "deployments");
  const resolvedDeployment = matchNamedResource(
    deployments,
    deployment.deploymentName,
    "Deployment",
  );

  if (!resolvedDeployment) {
    const appDescription = deployment.appId ?? deployment.appName;
    throw new UsageError(
      [
        `Deployment "${deployment.deploymentName}" not found for app "${appDescription}" (${appId}).`,
        `Context: server ${serverUrl}; app ${appId}; deployment source: --deployment/project config value "${deployment.deploymentName}".`,
        `Next: run \`cmpatch deployment list --server-url ${serverUrl} --app-id ${appId}\` or update codemagic-patch.config.json.`,
      ].join("\n"),
    );
  }

  const rawDeployments =
    isRecord(response) && Array.isArray(response.deployments)
      ? response.deployments
      : [];
  const rawMatch = rawDeployments.find(
    (entry) => isRecord(entry) && entry.id === resolvedDeployment.id,
  );

  return {
    phasedStart: phasedStart(rawMatch),
    gateSnapshot: extractDeploymentGateSnapshot(rawMatch),
    id: resolvedDeployment.id,
    ...(resolvedDeployment.deploymentKey !== undefined
      ? { deploymentKey: resolvedDeployment.deploymentKey }
      : {}),
  };
}

/** Options threaded down the resolver chain to the team prompt gate. */
export type ResolveOptions = {
  /**
   * True when the command was told not to ask (--non-interactive, or --yes,
   * which promises a run with no interactive stops). Resolution then falls
   * back to the flag-spelling error instead of a select prompt.
   */
  nonInteractive?: boolean;
};

export function noTeamsAvailableError(serverUrl: string): UsageError {
  return new UsageError(
    [
      "No teams are available.",
      `Context: server ${serverUrl}.`,
      "Next: ask an admin to confirm the server provisioned its default team (default-team).",
    ].join("\n"),
  );
}

/**
 * The team this run operates on when none was named. A sole team is taken
 * silently — it is not a choice. Several teams are a real choice: ask when
 * there is a person on the other end, otherwise spell out the flags that make
 * the run unambiguous. Shared with the interactive picker so both paths agree
 * on what a multi-team server means.
 */
export async function resolveDefaultTeam(
  teams: NamedResource[],
  serverUrl: string,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<NamedResource> {
  const [only] = teams;

  if (teams.length === 1 && only !== undefined) {
    return only;
  }

  if (teams.length === 0) {
    throw noTeamsAvailableError(serverUrl);
  }

  if (
    deps.prompt !== undefined &&
    canPromptOnStderr(deps, options.nonInteractive === true)
  ) {
    return promptResource(deps.prompt, "Select team", teams, "team");
  }

  throw new UsageError(
    [
      `The server has ${teams.length} teams and no team was selected. Available teams: ${formatNamedResources(teams)}`,
      `Context: server ${serverUrl}.`,
      "Next: pass --team <name> or --team-id <id>, or run `cmpatch config set team <name>` to store a default.",
    ].join("\n"),
  );
}

export async function resolveTeamId(
  team: TeamSelector,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<string> {
  if (team.teamId !== undefined) {
    return team.teamId;
  }

  const teams = await requestNamedResourceList(
    deps,
    serverUrl,
    "/v1/teams",
    token,
    "teams",
  );

  if (team.teamName === undefined) {
    const resolved = await resolveDefaultTeam(teams, serverUrl, deps, options);
    return resolved.id;
  }

  // A team id in the name slot is accepted: ids are prefixed and unambiguous,
  // and stored configs from the single-team era hold the id under `team`.
  const resolvedTeam =
    matchNamedResource(teams, team.teamName, "Team") ??
    teams.find((candidate) => candidate.id === team.teamName) ??
    null;

  if (!resolvedTeam) {
    throw new UsageError(
      [
        `Team "${team.teamName}" not found. Available teams: ${formatNamedResources(teams)}`,
        `Context: server ${serverUrl}; team source: --team/config value "${team.teamName}".`,
        "Next: pass --team with one of the teams above, or run `cmpatch config unset team` to clear a stored override.",
      ].join("\n"),
    );
  }

  return resolvedTeam.id;
}

/** A team as a transfer names it: the name only when a list supplied one. */
export type TransferTeam = {
  id: string;
  name?: string;
};

/**
 * Whether the destination of `app transfer` may be picked rather than named.
 * The same gate as every execution-time picker: deps.prompt is withdrawn for
 * JSON output, --non-interactive and --yes, and both streams must be a
 * terminal.
 */
export function canPickDestinationTeam(
  deps: CommandDeps,
  options: ResolveOptions = {},
): boolean {
  return (
    deps.prompt !== undefined &&
    canPromptOnStderr(deps, options.nonInteractive === true)
  );
}

export function missingDestinationTeamError(serverUrl: string): UsageError {
  return new UsageError(
    [
      "No destination team was selected.",
      `Context: server ${serverUrl}.`,
      "Next: pass --dest-team <name> or --dest-team-id <id>; `cmpatch team list` shows the teams you can see.",
    ].join("\n"),
  );
}

/** Leave explicit IDs to the server so a transfer does not require listing both teams. */
export async function resolveDestinationTeam(
  destination: TeamSelector,
  app: { name: string; teamId: string },
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<{ from: TransferTeam; to: TransferTeam }> {
  if (destination.teamId !== undefined) {
    return { from: { id: app.teamId }, to: { id: destination.teamId } };
  }

  const teams = await requestNamedResourceList(
    deps,
    serverUrl,
    "/v1/teams",
    token,
    "teams",
  );
  const current = teams.find((team) => team.id === app.teamId);
  const from: TransferTeam = current ?? { id: app.teamId };
  const others = teams.filter((team) => team.id !== app.teamId);

  if (destination.teamName !== undefined) {
    const requestedName = destination.teamName;
    const resolved =
      matchNamedResource(teams, requestedName, "Team", "--dest-team-id") ??
      teams.find((team) => team.id === requestedName) ??
      null;

    if (resolved !== null && resolved.id !== app.teamId) {
      return { from, to: resolved };
    }

    throw new UsageError(
      [
        resolved !== null
          ? `App "${app.name}" is already in team "${resolved.name}".`
          : `Team "${requestedName}" not found.`,
        others.length === 0
          ? `Context: server ${serverUrl}; app ${app.name} is in the only team you can see.`
          : `Context: server ${serverUrl}; other teams: ${formatNamedResources(others)}.`,
        others.length === 0
          ? "Next: ask an admin of the destination team to add you to it."
          : "Next: pass --dest-team with one of the other teams above.",
      ].join("\n"),
    );
  }

  if (others.length === 0) {
    throw noOtherTeamError(serverUrl, app.name, from);
  }

  if (!canPickDestinationTeam(deps, options)) {
    throw missingDestinationTeamError(serverUrl);
  }

  const [only] = others;
  if (others.length === 1 && only !== undefined) {
    return { from, to: only };
  }

  // canPickDestinationTeam checked deps.prompt.
  const picked = await promptResource(
    deps.prompt!,
    "Select destination team",
    others,
    "team",
  );

  return { from, to: picked };
}

function noOtherTeamError(
  serverUrl: string,
  appName: string,
  from: TransferTeam,
): UsageError {
  return new UsageError(
    [
      `No other team is available to transfer app "${appName}" to.`,
      `Context: server ${serverUrl}; the app is in team ${from.name ?? from.id}, the only team you can see.`,
      "Next: ask an admin of the destination team to add you to it, then run `cmpatch team list`.",
    ].join("\n"),
  );
}

export async function resolveAppId(
  app: AppSelector,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<string> {
  if (app.appId !== undefined) {
    return app.appId;
  }

  return (await resolveAppByName(app, serverUrl, token, deps, options)).id;
}

/**
 * The app a deployment selector names, with its platform: from the team's
 * list when named, from `GET /v1/apps/:appId` when given by id. `null` for a
 * bare `--deployment-id`: no route leads from a deployment to its app.
 */
export async function resolveTargetApp(
  deployment: DeploymentSelector,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<TargetApp | null> {
  if (deployment.deploymentId !== undefined) {
    return null;
  }

  if (deployment.appId !== undefined) {
    const response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url: buildApiUrl(
        serverUrl,
        `/v1/apps/${encodeURIComponent(deployment.appId)}`,
      ),
    });
    const app = isRecord(response) ? response.app : undefined;
    if (!isRecord(app) || typeof app.id !== "string" || typeof app.name !== "string") {
      throw new UsageError(
        'Malformed app response: expected { "app": { "id": string, "name": string } }',
      );
    }
    return { id: app.id, name: app.name, ...readListedPlatform(app) };
  }

  const resolved = await resolveAppByName(
    deployment.teamId !== undefined
      ? { appName: deployment.appName, teamId: deployment.teamId }
      : deployment.teamName !== undefined
        ? { appName: deployment.appName, teamName: deployment.teamName }
        : { appName: deployment.appName },
    serverUrl,
    token,
    deps,
    options,
  );

  return {
    id: resolved.id,
    name: resolved.name,
    ...("platform" in resolved ? { platform: resolved.platform } : {}),
  };
}

async function resolveAppByName(
  app: Extract<AppSelector, { appName: string }>,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions,
): Promise<NamedResource> {
  const teamId =
    app.teamId !== undefined
      ? app.teamId
      : await resolveTeamId(
          app.teamName !== undefined ? { teamName: app.teamName } : {},
          serverUrl,
          token,
          deps,
          options,
        );
  const apps = await requestNamedResourceList(
    deps,
    serverUrl,
    teamAppsPath(teamId),
    token,
    "apps",
  );
  const resolvedApp = matchNamedResource(apps, app.appName, "App");

  if (!resolvedApp) {
    const teamDescription =
      app.teamId !== undefined
        ? app.teamId
        : app.teamName !== undefined
          ? app.teamName
          : teamId;
    throw new UsageError(
      [
        `App "${app.appName}" not found in team "${teamDescription}" (${teamId}).`,
        `Context: server ${serverUrl}; team ${teamId}; app source: --app/project config value "${app.appName}".`,
        `Next: run \`cmpatch app list --server-url ${serverUrl}\` or update codemagic-patch.config.json.`,
      ].join("\n"),
    );
  }

  return resolvedApp;
}

export async function resolveReleaseId(
  release: ReleaseSelector,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
  options: ResolveOptions = {},
): Promise<string> {
  if (release.releaseId !== undefined) {
    return release.releaseId;
  }

  const deploymentId = await resolveDeploymentId(
    release.deployment,
    serverUrl,
    token,
    deps,
    options,
  );
  let offset = 0;

  while (true) {
    const response = await authenticatedRequest(deps, {
      init: {
        method: "GET",
      },
      serverUrl,
      token,
      url: buildApiUrlWithQuery(
        serverUrl,
        `/v1/deployments/${encodeURIComponent(deploymentId)}/releases`,
        {
          limit: RELEASE_RESOLUTION_PAGE_SIZE,
          offset,
        },
      ),
    });
    const page = parseReleaseListResponse(response);
    const matches = page.releases.filter(
      (candidate) => candidate.releaseLabel === release.releaseLabel,
    );

    if (matches.length === 1) {
      return matches[0].id;
    }

    if (matches.length > 1) {
      throw new UsageError(
        `Release label "${release.releaseLabel}" is ambiguous. Matching IDs: ${matches
          .map((match) => match.id)
          .join(", ")}`,
      );
    }

    const nextOffset = page.pagination.offset + page.pagination.limit;

    if (nextOffset >= page.pagination.total) {
      break;
    }

    if (nextOffset <= offset) {
      throw new UsageError(
        "Malformed releases response: pagination did not advance",
      );
    }

    offset = nextOffset;
  }

  throw new UsageError(
    [
      `Release label "${release.releaseLabel}" not found.`,
      `Context: server ${serverUrl}; deployment ${deploymentId}; label "${release.releaseLabel}".`,
      `Next: run \`cmpatch release list --server-url ${serverUrl} --deployment-id ${deploymentId}\` to see available releases.`,
    ].join("\n"),
  );
}

async function requestNamedResourceList(
  deps: CommandDeps,
  serverUrl: string,
  pathname: string,
  token: string | undefined,
  wrapperKey: "apps" | "deployments" | "teams",
): Promise<NamedResource[]> {
  const response = await authenticatedRequest(deps, {
    init: {
      method: "GET",
    },
    serverUrl,
    token,
    url: buildApiUrl(serverUrl, pathname),
  });

  return parseNamedResourceList(response, wrapperKey);
}

function parseNamedResourceList(
  response: unknown,
  wrapperKey: "apps" | "deployments" | "teams",
): NamedResource[] {
  if (!isRecord(response) || !Array.isArray(response[wrapperKey])) {
    throw new UsageError(
      `Malformed ${wrapperKey} response: expected { "${wrapperKey}": [{ "id": string, "name": string }] }`,
    );
  }

  return response[wrapperKey].map((resource, index) => {
    if (
      !isRecord(resource) ||
      typeof resource.id !== "string" ||
      resource.id.length === 0 ||
      typeof resource.name !== "string" ||
      resource.name.length === 0
    ) {
      throw new UsageError(
        `Malformed ${wrapperKey} response: item ${index} must include string id and name`,
      );
    }

    return {
      ...(typeof resource.deployment_key === "string" &&
      resource.deployment_key.length > 0
        ? { deploymentKey: resource.deployment_key }
        : {}),
      id: resource.id,
      name: resource.name,
      ...(wrapperKey === "apps" ? readListedPlatform(resource) : {}),
    };
  });
}

/** An unknown value reads as no platform; an absent key stays absent. */
function readListedPlatform(
  app: Record<string, unknown>,
): { platform?: AppPlatform | null } {
  if (!("platform" in app)) {
    return {};
  }
  return {
    platform:
      app.platform === "ios" || app.platform === "android" ? app.platform : null,
  };
}

function parseReleaseListResponse(response: unknown): {
  pagination: {
    limit: number;
    offset: number;
    total: number;
  };
  releases: ReleaseResource[];
} {
  if (
    !isRecord(response) ||
    !Array.isArray(response.releases) ||
    !isRecord(response.pagination) ||
    typeof response.pagination.limit !== "number" ||
    typeof response.pagination.offset !== "number" ||
    typeof response.pagination.total !== "number"
  ) {
    throw new UsageError(
      'Malformed releases response: expected { "pagination": { "limit": number, "offset": number, "total": number }, "releases": [{ "release": { "id": string, "release_label": string } }] }',
    );
  }

  return {
    pagination: {
      limit: response.pagination.limit,
      offset: response.pagination.offset,
      total: response.pagination.total,
    },
    releases: response.releases.map((item, index) => {
      if (
        !isRecord(item) ||
        !isRecord(item.release) ||
        typeof item.release.id !== "string" ||
        item.release.id.length === 0 ||
        typeof item.release.release_label !== "string" ||
        item.release.release_label.length === 0
      ) {
        throw new UsageError(
          `Malformed releases response: item ${index} must include release.id and release.release_label`,
        );
      }

      return {
        id: item.release.id,
        releaseLabel: item.release.release_label,
      };
    }),
  };
}

/**
 * `idFlag` is the flag the ambiguity error tells the user to pass instead;
 * it defaults to `--<label>-id` and differs only where the command's id flag
 * for this resource is named otherwise (app transfer's `--dest-team-id`).
 */
function matchNamedResource(
  resources: NamedResource[],
  requestedName: string,
  label: "App" | "Deployment" | "Team",
  idFlag = `--${label.toLowerCase()}-id`,
): NamedResource | null {
  const exactMatches = resources.filter(
    (resource) => resource.name === requestedName,
  );

  if (exactMatches.length === 1) {
    return exactMatches[0];
  }

  if (exactMatches.length > 1) {
    throw ambiguousResourceError(label, requestedName, exactMatches, idFlag);
  }

  const normalizedName = requestedName.toLocaleLowerCase();
  const caseInsensitiveMatches = resources.filter(
    (resource) => resource.name.toLocaleLowerCase() === normalizedName,
  );

  if (caseInsensitiveMatches.length === 0) {
    return null;
  }

  if (caseInsensitiveMatches.length > 1) {
    throw ambiguousResourceError(
      label,
      requestedName,
      caseInsensitiveMatches,
      idFlag,
    );
  }

  return caseInsensitiveMatches[0];
}

function ambiguousResourceError(
  label: "App" | "Deployment" | "Team",
  requestedName: string,
  matches: NamedResource[],
  idFlag: string,
): UsageError {
  return new UsageError(
    [
      `${label} "${requestedName}" is ambiguous. Matching resources: ${matches
        .map((match) => `${match.name} (${match.id})`)
        .join(", ")}`,
      `Context: matched ${matches.length} ${label.toLowerCase()} resources by name.`,
      `Next: choose an ID explicitly with ${idFlag} where this command supports it.`,
    ].join("\n"),
  );
}

function formatNamedResources(resources: NamedResource[]): string {
  return resources
    .map((resource) => `${resource.name} (${resource.id})`)
    .join(", ");
}

function phasedStart(deployment: unknown): number | null {
  const policy = isRecord(deployment) ? deployment.phased_rollout : null;
  return isRecord(policy) && policy.enabled && Array.isArray(policy.steps) && typeof policy.steps[0] === "number"
    ? policy.steps[0] : null;
}

export async function readPhasedStart(
  deploymentId: string,
  command: { serverUrl: string; token?: string },
  deps: CommandDeps,
): Promise<number | null> {
  const result = await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl: command.serverUrl, token: command.token,
    url: buildApiUrl(command.serverUrl, "/v1/deployments/" + encodeURIComponent(deploymentId)),
  });
  return phasedStart(isRecord(result) ? result.deployment : null);
}
