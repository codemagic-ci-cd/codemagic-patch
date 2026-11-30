/**
 * `cmpatch slack connect | status | disconnect | manifest`: the team's Slack
 * `/patch` app, registered with the server through `/v1/teams/:teamId/slack`.
 * Slack posts every team's slash command to the same Request URL; the server
 * tells teams apart by the app id, so the CLI only creates the app and hands
 * the server its id and signing secret. The bot token stays with Slack.
 */

import { isIP } from "node:net";

import { renderCommand } from "../argv";
import { authenticatedRequest, StoredAuthenticationError } from "../authenticatedRequest";
import { PRODUCT_NAME } from "../branding";
import type {
  SlackConnectCommand,
  SlackDisconnectCommand,
  SlackManifestCommand,
  SlackStatusCommand,
} from "../commandTypes";
import { loadStoredCredential } from "../credentialStore";
import { startLoopbackLoginServer } from "../loopbackLoginServer";
import { isRecord } from "../output";
import { HttpProblemError, NonReplayableHttpProblemError } from "../problem-details";
import {
  buildSlackInstallAuthorizeUrl,
  createSlackAppFromManifest,
  deleteSlackApp,
  exchangeSlackOAuthCode,
  readPackagedSlackAppIcon,
  setSlackAppIcon,
  SLACK_APPS_SETTINGS_URL,
  slackOAuthRedirectUri,
} from "../providers/slack";
import { publicIpv4OrNull } from "../selfhostRemote";
import { SESSION_REQUIRED_HINT } from "../serverProblemHints";
import { buildSlackAppCreateUrl, slackManifestForApiUrl, slackRequestUrl } from "../slackManifest";
import { assertMutationConfirmable, enforceMutationSafety } from "./mutationSafety";
import { resolveTeamId } from "./resolveNames";
import { askValue, notice, offerBrowserOpen } from "./selfhostInstall/ask";
import { buildApiUrl, canPromptOnStderr, type CommandDeps, UsageError, withRequiredServerRoute } from "./shared";

export const SLACK_UNSUPPORTED_MESSAGE =
  "This server does not support Slack connections (server too old). Upgrade the server to use `cmpatch slack`.";

const OAUTH_TIMEOUT_SECONDS = 300;

const SIGNING_SECRET_SOURCE = "<from api.slack.com/apps → Basic Information>";

type SlackConnection = { slack_app_id: string };

interface SlackRegistration {
  signingSecret: string;
  slackAppId: string;
  slackTeamId: string | null;
}

function slackPath(teamId: string): string {
  return `/v1/teams/${encodeURIComponent(teamId)}/slack`;
}

function request(
  deps: CommandDeps,
  command: { serverUrl: string; token?: string },
  teamId: string,
  init: { body?: string; headers?: Record<string, string>; method: string },
): Promise<unknown> {
  return withRequiredServerRoute(
    authenticatedRequest(deps, {
      init,
      serverUrl: command.serverUrl,
      token: command.token,
      url: buildApiUrl(command.serverUrl, slackPath(teamId)),
    }),
    SLACK_UNSUPPORTED_MESSAGE,
    command.serverUrl,
  );
}

export async function executeSlackStatus(
  command: SlackStatusCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const teamId = await resolveTeamId(command.team, command.serverUrl, command.token, deps);
  return request(deps, command, teamId, { method: "GET" });
}

export async function executeSlackDisconnect(
  command: SlackDisconnectCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const safety = {
    commandName: "slack disconnect",
    nonInteractive: command.nonInteractive === true,
    yes: command.yes === true,
  };
  assertMutationConfirmable(deps, safety);

  const teamId = await resolveTeamId(command.team, command.serverUrl, command.token, deps);
  await enforceMutationSafety(deps, {
    ...safety,
    fields: [
      ["serverUrl", command.serverUrl],
      ["teamId", teamId],
      ["effect", "/patch stops answering; the Slack app itself stays until you delete it"],
    ],
  });

  await request(deps, command, teamId, { method: "DELETE" });

  return { deleted: true, resource: "slack", team_id: teamId };
}

export function executeSlackManifest(
  command: SlackManifestCommand,
): Promise<unknown> {
  const apiUrl = assertPublicHttpsOrigin(command.serverUrl);
  return Promise.resolve({
    api_url: apiUrl,
    create_url: buildSlackAppCreateUrl(apiUrl),
    manifest: slackManifestForApiUrl(apiUrl),
    request_url: slackRequestUrl(apiUrl),
  });
}

export async function executeSlackConnect(
  command: SlackConnectCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const apiUrl = assertPublicHttpsOrigin(command.serverUrl);
  await assertSessionCredential(command, deps);
  const canAsk = canPromptOnStderr(deps, command.nonInteractive === true);
  const existingApp =
    command.slackAppId === undefined
      ? null
      : {
          signingSecret: requireSigningSecret(command, deps),
          slackAppId: command.slackAppId,
          slackTeamId: command.slackTeamId ?? null,
        };
  const configToken = existingApp === null ? requireConfigTokenSource(command, deps, canAsk) : null;

  const teamId = await resolveTeamId(command.team, command.serverUrl, command.token, deps);
  const existing = readConnection(await request(deps, command, teamId, { method: "GET" }));
  assertMayReplace(command, existing);

  const registration =
    existingApp ??
    (await createAndInstallSlackApp(deps, {
      apiUrl,
      canAsk,
      configToken: configToken ?? (await askConfigToken(deps)),
    }));

  let response: unknown;
  try {
    response = await request(deps, command, teamId, {
      body: JSON.stringify({
        signing_secret: registration.signingSecret,
        slack_app_id: registration.slackAppId,
        // Left out rather than null, so the server keeps the workspace pin of the same app.
        ...(registration.slackTeamId === null ? {} : { slack_team_id: registration.slackTeamId }),
      }),
      headers: { "content-type": "application/json" },
      method: "PUT",
    });
  } catch (error) {
    if (existingApp !== null) {
      throw error;
    }
    throw withRecovery(error, {
      ...registration,
      recreate: existing !== null,
      serverUrl: command.serverUrl,
      teamId,
    });
  }

  if (existing !== null && existing.slack_app_id !== registration.slackAppId) {
    notice(
      deps,
      `The previous Slack app ${existing.slack_app_id} no longer answers /patch but is still in your workspace. Delete it at ${SLACK_APPS_SETTINGS_URL}.`,
    );
  }
  return response;
}

/** Slack calls the Request URL from the internet, and only over HTTPS. */
function assertPublicHttpsOrigin(serverUrl: string): string {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    throw new UsageError(`--server-url ${serverUrl} is not a URL.`);
  }

  const problem =
    url.protocol !== "https:"
      ? "it is not https://"
      : isPrivateHost(url.hostname)
        ? `${url.hostname} is not reachable from the internet`
        : null;
  if (problem !== null) {
    throw new UsageError(
      `Slack cannot reach ${serverUrl}: ${problem}. Slack sends /patch to a public https:// address, so sign in to the server at its public HTTPS URL (\`cmpatch login --server-url https://…\`).`,
    );
  }

  return serverUrl.replace(/\/+$/, "");
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  if (isIP(host) === 4) {
    return publicIpv4OrNull(host) === null;
  }
  if (isIP(host) === 6) {
    return (
      host === "::" ||
      host === "::1" ||
      /^f[cd]/.test(host) ||
      /^fe[89ab]/.test(host) ||
      (host.startsWith("::ffff:") && publicIpv4OrNull(host.slice(7)) === null)
    );
  }
  return false;
}

/** The PUT is session-only; refuse an API token before anything is made in Slack. */
async function assertSessionCredential(
  command: SlackConnectCommand,
  deps: CommandDeps,
): Promise<void> {
  const givenToken =
    nonBlank(command.token) ?? nonBlank(deps.env.CODEMAGIC_PATCH_TOKEN);
  const stored =
    givenToken === undefined
      ? await loadStoredCredential(command.serverUrl, { env: deps.env })
      : null;
  if (givenToken !== undefined || stored?.kind === "token") {
    throw new UsageError(
      `cmpatch slack connect registers the app with a browser sign-in only (the server refuses an API token: session_required). ${SESSION_REQUIRED_HINT}`,
    );
  }
}

function requireSigningSecret(command: SlackConnectCommand, deps: CommandDeps): string {
  const secret = command.signingSecret ?? nonBlank(deps.env.SLACK_SIGNING_SECRET);
  if (secret === undefined) {
    throw new UsageError(
      "--slack-app-id needs --signing-secret or SLACK_SIGNING_SECRET (api.slack.com/apps → your app → Basic Information → Signing Secret).",
    );
  }
  return secret;
}

/** The token from the flag or env; `null` when it will be asked for. Refuses before any request otherwise. */
function requireConfigTokenSource(
  command: SlackConnectCommand,
  deps: CommandDeps,
  canAsk: boolean,
): string | null {
  const token = nonBlank(command.configToken ?? deps.env.SLACK_CONFIG_TOKEN);
  if (token !== undefined) {
    return token;
  }
  if (canAsk && deps.prompt !== undefined) {
    return null;
  }

  throw new UsageError(
    [
      "Missing --config-token (or SLACK_CONFIG_TOKEN): creating the Slack app needs a Slack App Configuration token.",
      `On ${SLACK_APPS_SETTINGS_URL}, under Your App Configuration Tokens, choose Generate Token and copy the Access Token.`,
      "To register an app you already have instead, pass --slack-app-id with --signing-secret (or SLACK_SIGNING_SECRET).",
    ].join("\n"),
  );
}

function readConnection(response: unknown): SlackConnection | null {
  const slack = isRecord(response) && isRecord(response.slack) ? response.slack : null;
  return slack !== null && typeof slack.slack_app_id === "string"
    ? { slack_app_id: slack.slack_app_id }
    : null;
}

function assertMayReplace(
  command: SlackConnectCommand,
  existing: SlackConnection | null,
): void {
  if (existing === null || command.recreate === true) {
    return;
  }
  // Registering the connected app again is how its signing secret is rotated.
  if (command.slackAppId !== undefined && command.slackAppId === existing.slack_app_id) {
    return;
  }

  throw new UsageError(
    command.slackAppId === undefined
      ? `This team already has Slack app ${existing.slack_app_id} connected. Pass --recreate to create a new Slack app and replace it, or see \`cmpatch slack status\`.`
      : `This team has Slack app ${existing.slack_app_id} connected, not ${command.slackAppId}. Pass --recreate to replace it, or see \`cmpatch slack status\`.`,
  );
}

/**
 * Waits for the browser approval whether or not the run can ask: approving the
 * install is a person's consent step, like sign-in. Everything else is unattended.
 */
async function createAndInstallSlackApp(
  deps: CommandDeps,
  { apiUrl, canAsk, configToken }: { apiUrl: string; canAsk: boolean; configToken: string },
): Promise<SlackRegistration> {
  const state = deps.randomUUID();
  const loopback = await (deps.startLoopbackLoginServer ?? startLoopbackLoginServer)({
    copy: {
      completeMessage:
        "You can close this tab and return to the terminal. Patch is finishing Slack setup.",
      completeTitle: "Slack app installed",
      deniedMessage:
        "The Slack install was denied. You can close this tab and return to the terminal.",
      deniedTitle: "Slack install denied",
      mismatchMessage:
        "This callback does not match the Slack install waiting in your terminal. Re-run cmpatch slack connect and use the newest browser tab.",
      mismatchTitle: "Slack install mismatch",
    },
    expectedState: state,
  });

  try {
    const redirectUri = slackOAuthRedirectUri(loopback.port);
    notice(deps, "Creating the Slack app…");
    const created = await createSlackAppFromManifest({
      fetch: deps.fetch,
      manifest: slackManifestForApiUrl(apiUrl, { redirectUrls: [redirectUri] }),
      token: configToken,
    });

    try {
      await setSlackAppIcon({
        appId: created.appId,
        fetch: deps.fetch,
        image: await readPackagedSlackAppIcon(),
        token: configToken,
      });
      notice(deps, `Created Slack app ${created.appId} (Patch logo set).`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "icon upload failed";
      notice(deps, [
        `Created Slack app ${created.appId}.`,
        `Could not set the app icon (${detail}). You can upload one later under Basic Information → Display Information.`,
      ]);
    }

    const authorizeUrl = buildSlackInstallAuthorizeUrl({
      oauthAuthorizeUrl: created.oauthAuthorizeUrl,
      redirectUri,
      state,
    });
    notice(deps, ["Approve the install in your browser to add /patch to your workspace.", authorizeUrl]);
    if (canAsk) {
      await offerBrowserOpen(deps, { message: "Open Slack to install the app?", url: authorizeUrl });
    }

    notice(deps, `Waiting for the Slack install (times out after ${OAUTH_TIMEOUT_SECONDS}s)…`);
    const callback = await loopback.waitForCallback(OAUTH_TIMEOUT_SECONDS * 1000);
    if (callback.kind !== "code") {
      throw new UsageError(
        [
          callback.kind === "timeout"
            ? `Timed out after ${OAUTH_TIMEOUT_SECONDS}s waiting for the Slack install.`
            : "The Slack install was denied.",
          await discardCreatedApp(deps, created.appId, configToken),
        ].join("\n"),
      );
    }

    let installed;
    try {
      installed = await exchangeSlackOAuthCode({
        clientId: created.clientId,
        clientSecret: created.clientSecret,
        code: callback.code,
        fetch: deps.fetch,
        redirectUri,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `The Slack install did not finish: ${detail}\n${await discardCreatedApp(deps, created.appId, configToken)}`,
        { cause: error },
      );
    }
    const workspace = installed.teamName ?? installed.teamId;
    notice(
      deps,
      `Slack app installed${workspace === null ? "" : ` (${workspace})`}. Registering it with ${PRODUCT_NAME}…`,
    );

    return {
      signingSecret: created.signingSecret,
      slackAppId: created.appId,
      slackTeamId: installed.teamId,
    };
  } finally {
    await loopback.close();
  }
}

/** Deletes an app that was created but never installed, and says what happened. */
async function discardCreatedApp(
  deps: CommandDeps,
  slackAppId: string,
  configToken: string,
): Promise<string> {
  try {
    await deleteSlackApp({ appId: slackAppId, fetch: deps.fetch, token: configToken });
    return `Deleted Slack app ${slackAppId}, which this run created. Run \`cmpatch slack connect\` again when you are ready to approve the install.`;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `Could not delete Slack app ${slackAppId} (${detail}), so it is left behind. Delete it at ${SLACK_APPS_SETTINGS_URL}, then run \`cmpatch slack connect\` again.`;
  }
}

/**
 * The app exists in Slack now, so the failure has to say how to finish
 * without creating a second one, and must not be replayed after a sign-in.
 * The signing secret is never printed.
 */
function withRecovery(
  error: unknown,
  input: {
    recreate: boolean;
    serverUrl: string;
    slackAppId: string;
    slackTeamId: string | null;
    teamId: string;
  },
): unknown {
  // Names the server and team this run resolved, so the command reaches them
  // whatever the defaults are where it is pasted.
  const finish = `SLACK_SIGNING_SECRET=${SIGNING_SECRET_SOURCE} ${renderCommand([
    "cmpatch",
    "slack",
    "connect",
    "--server-url",
    input.serverUrl,
    "--team-id",
    input.teamId,
    "--slack-app-id",
    input.slackAppId,
    ...(input.slackTeamId === null ? [] : ["--slack-team-id", input.slackTeamId]),
    ...(input.recreate ? ["--recreate"] : []),
  ])}`;
  const recovery = `Slack app ${input.slackAppId} was created and installed, but ${PRODUCT_NAME} did not register it. Finish without creating another app: \`${finish}\` (the signing secret is on ${SLACK_APPS_SETTINGS_URL}).`;

  if (error instanceof HttpProblemError) {
    const next =
      typeof error.problem.hint === "string" && error.problem.hint.length > 0
        ? ` ${error.problem.hint}`
        : error.responseStatus === 401
          ? ` Sign in first: \`cmpatch login --server-url ${input.serverUrl}\`.`
          : "";
    return new NonReplayableHttpProblemError(
      { ...error.problem, hint: `${recovery}${next}` },
      error.responseStatus,
      error.serverUrl,
    );
  }

  if (error instanceof StoredAuthenticationError) {
    return new StoredAuthenticationError({
      credential: error.credential,
      hint: `${error.hint} ${recovery}`,
      message: error.message.endsWith(` ${error.hint}`)
        ? error.message.slice(0, -(error.hint.length + 1))
        : error.message,
      serverUrl: error.serverUrl,
    });
  }

  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${message}\n${recovery}`, { cause: error });
}

async function askConfigToken(deps: CommandDeps): Promise<string> {
  notice(deps, [
    "On api.slack.com/apps, under Your App Configuration Tokens, choose Generate Token.",
    "Then choose Copy under Access Token and paste it here.",
    SLACK_APPS_SETTINGS_URL,
  ]);
  await offerBrowserOpen(deps, { message: "Open Slack app settings?", url: SLACK_APPS_SETTINGS_URL });

  const token = await askValue(deps, { message: "Access Token (from Copy)", type: "password" });
  if (token.length === 0) {
    throw new UsageError("--config-token cannot be empty.");
  }
  return token;
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}
