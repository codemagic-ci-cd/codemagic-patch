/**
 * Slack App Manifest + OAuth helpers for `cmpatch slack connect`.
 * No prompting and no user-facing copy.
 */

import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

import { isRecord } from "../output";
import { ProviderHttpError } from "./providerError";

export const SLACK_API_BASE_URL = "https://slack.com/api";
export const SLACK_APPS_SETTINGS_URL = "https://api.slack.com/apps";
export const SLACK_APP_ICON_FILENAME = "slack-app-icon.png";

export interface SlackCreatedApp {
  appId: string;
  clientId: string;
  clientSecret: string;
  oauthAuthorizeUrl: string;
  signingSecret: string;
}

export interface SlackOAuthInstall {
  botToken: string;
  teamId: string | null;
  teamName: string | null;
}

export async function createSlackAppFromManifest(input: {
  fetch: typeof globalThis.fetch;
  manifest: Record<string, unknown>;
  token: string;
}): Promise<SlackCreatedApp> {
  const body = await slackApi(input.fetch, "apps.manifest.create", {
    manifest: JSON.stringify(input.manifest),
    token: input.token,
  });
  const credentials = isRecord(body.credentials) ? body.credentials : {};
  const appId = stringField(body, "app_id");
  const clientId = stringField(credentials, "client_id");
  const clientSecret = stringField(credentials, "client_secret");
  const signingSecret = stringField(credentials, "signing_secret");
  const oauthAuthorizeUrl = stringField(body, "oauth_authorize_url");
  if (
    appId === undefined ||
    clientId === undefined ||
    clientSecret === undefined ||
    signingSecret === undefined ||
    oauthAuthorizeUrl === undefined
  ) {
    throw new ProviderHttpError("Slack apps.manifest.create", 200);
  }
  return {
    appId,
    clientId,
    clientSecret,
    oauthAuthorizeUrl,
    signingSecret,
  };
}

export async function exchangeSlackOAuthCode(input: {
  clientId: string;
  clientSecret: string;
  code: string;
  fetch: typeof globalThis.fetch;
  redirectUri: string;
}): Promise<SlackOAuthInstall> {
  const body = await slackApi(input.fetch, "oauth.v2.access", {
    client_id: input.clientId,
    client_secret: input.clientSecret,
    code: input.code,
    redirect_uri: input.redirectUri,
  });
  const botToken = stringField(body, "access_token");
  if (botToken === undefined || !botToken.startsWith("xoxb-")) {
    throw new ProviderHttpError("Slack oauth.v2.access", 200, "missing_bot_token");
  }
  const team = isRecord(body.team) ? body.team : {};
  return {
    botToken,
    teamId: stringField(team, "id") ?? null,
    teamName: stringField(team, "name") ?? null,
  };
}

/** Deletes an app made with `apps.manifest.create`, with the same App Configuration token. */
export async function deleteSlackApp(input: {
  appId: string;
  fetch: typeof globalThis.fetch;
  token: string;
}): Promise<void> {
  await slackApi(input.fetch, "apps.manifest.delete", {
    app_id: input.appId,
    token: input.token,
  });
}

/** Authorize URL with redirect_uri + state for the loopback install. */
export function buildSlackInstallAuthorizeUrl(input: {
  oauthAuthorizeUrl: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(input.oauthAuthorizeUrl);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  return url.toString();
}

export function slackOAuthRedirectUri(port: number): string {
  return `http://127.0.0.1:${port}/callback`;
}

/**
 * Sets the app icon via apps.icon.set (not part of the manifest). Same App
 * Configuration token as create. Icon must be 512–2000 px square.
 */
export async function setSlackAppIcon(input: {
  appId: string;
  fetch: typeof globalThis.fetch;
  image: Buffer;
  token: string;
}): Promise<void> {
  const form = new FormData();
  form.append("token", input.token);
  form.append("app_id", input.appId);
  form.append(
    "file",
    new Blob([new Uint8Array(input.image)], { type: "image/png" }),
    SLACK_APP_ICON_FILENAME,
  );
  const response = await input.fetch(`${SLACK_API_BASE_URL}/apps.icon.set`, {
    body: form,
    method: "POST",
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ProviderHttpError("Slack apps.icon.set", response.status);
  }
  if (!response.ok || !isRecord(body) || body.ok !== true) {
    const error =
      isRecord(body) && typeof body.error === "string"
        ? body.error
        : "unknown_error";
    throw new ProviderHttpError("Slack apps.icon.set", response.status, error);
  }
}

/**
 * Patch logo shipped next to the CLI package (`assets/slack-app-icon.png`),
 * same 512×512 PNG the dashboard offered for manual upload.
 *
 * `__dirname` is `dist/` for the published esbuild bundle and
 * `src/providers/` under `tsx`, so both layouts are tried.
 */
export async function readPackagedSlackAppIcon(): Promise<Buffer> {
  const candidates = [
    join(__dirname, "..", "assets", SLACK_APP_ICON_FILENAME),
    join(__dirname, "..", "..", "assets", SLACK_APP_ICON_FILENAME),
  ];
  for (const path of candidates) {
    try {
      await access(path);
      return await readFile(path);
    } catch {
      // try next
    }
  }
  throw new Error(
    `Packaged Slack app icon not found (looked in ${candidates.join(", ")})`,
  );
}

async function slackApi(
  fetchImpl: typeof globalThis.fetch,
  method: string,
  fields: Record<string, string>,
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(`${SLACK_API_BASE_URL}/${method}`, {
    body: new URLSearchParams(fields),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ProviderHttpError(`Slack ${method}`, response.status);
  }
  if (!response.ok) {
    throw new ProviderHttpError(`Slack ${method}`, response.status);
  }
  if (!isRecord(body)) {
    throw new ProviderHttpError(`Slack ${method}`, response.status);
  }
  if (body.ok !== true) {
    const error =
      typeof body.error === "string" ? body.error : "unknown_error";
    const detail = formatManifestErrors(body);
    throw new ProviderHttpError(
      detail.length > 0 ? `Slack ${method} (${detail})` : `Slack ${method}`,
      response.status,
      error,
    );
  }
  return body;
}

function formatManifestErrors(body: Record<string, unknown>): string {
  if (!Array.isArray(body.errors)) {
    return "";
  }
  return body.errors
    .map((entry) => {
      if (!isRecord(entry)) {
        return null;
      }
      const message =
        typeof entry.message === "string" ? entry.message : null;
      const pointer =
        typeof entry.pointer === "string" ? entry.pointer : null;
      if (message === null) {
        return null;
      }
      return pointer !== null ? `${pointer}: ${message}` : message;
    })
    .filter((line): line is string => line !== null)
    .join("; ");
}

function stringField(
  body: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = body[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
