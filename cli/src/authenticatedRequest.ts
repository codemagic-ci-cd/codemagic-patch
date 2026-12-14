import { observeServerUpdateFetch } from "@codemagic/patch-shared";

import {
  loadStoredCredential,
  removeStoredCredential,
  saveStoredCredential,
  withCredentialStoreLock,
  type OAuthStoredCredential,
  type StoredCredential,
} from "./credentialStore";
import { PRODUCT_NAME } from "./branding";
import { request, type ResponseType } from "./http";
import { isRecord } from "./output";
import { HttpProblemError } from "./problem-details";
import {
  buildApiUrl,
  normalizeBearerToken,
  ValidationError,
  type CommandDeps,
} from "./commands/shared";

type RequestInitLike = NonNullable<Parameters<typeof globalThis.fetch>[1]>;

// `sleep` is optional so callers that never issue idempotent requests (and the
// auth-only unit tests) need not provide it; when present it enables the
// idempotent retry policy in `request()` (gated on the `Idempotency-Key` header).
type AuthenticatedRequestDeps = Pick<CommandDeps, "env" | "fetch"> & {
  onServerUpdate?: CommandDeps["onServerUpdate"];
  sleep?: CommandDeps["sleep"];
};

export type AuthenticatedRequestInit = Omit<RequestInitLike, "headers"> & {
  headers?: Record<string, string>;
};

export type AuthenticatedRequestOptions = {
  /**
   * The account the stored sign-in must belong to, for a request confirmed for
   * that account (`logout --all`). Another run can sign in to a different
   * account between the confirmation and the request, or while a refresh
   * waits; a stored sign-in of any other user is then never sent, and the
   * request fails with {@link StoredCredentialChangedError}. It applies only
   * when the stored sign-in is the credential: a given token is sent as is.
   */
  expectedUser?: { email: string; id: string };
  init?: AuthenticatedRequestInit;
  responseType?: ResponseType;
  serverUrl: string;
  token?: string;
  url: string;
};

/** The stored sign-in no longer belongs to the expected user; nothing was sent with it. */
export class StoredCredentialChangedError extends ValidationError {
  constructor(
    serverUrl: string,
    expected: { email: string },
    current: StoredCredential | null,
  ) {
    super(
      `The stored sign-in for ${serverUrl} changed to another account while this command ran (${expected.email} was expected, ${current?.user.email ?? "none"} is stored now). Nothing was sent as that account; run the command again.`,
    );
    this.name = "StoredCredentialChangedError";
  }
}

type AuthSource =
  | {
      kind: "none";
    }
  | {
      accessToken: string;
      kind: "explicit";
    }
  | {
      credential: StoredCredential;
      kind: "stored";
    };

type RefreshResponse = {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
};

export async function hasCredentials(
  deps: Pick<CommandDeps, "env">,
  options: { serverUrl: string; token?: string },
): Promise<boolean> {
  const explicitToken = resolveOptionalString(options.token);
  if (explicitToken) {
    return true;
  }

  const envToken = resolveOptionalString(deps.env.CODEMAGIC_PATCH_TOKEN);
  if (envToken) {
    return true;
  }

  const stored = await loadStoredCredential(options.serverUrl, { env: deps.env });
  return stored !== null;
}

export async function authenticatedRequest(
  deps: AuthenticatedRequestDeps,
  options: AuthenticatedRequestOptions,
): Promise<unknown> {
  const authSource = await resolveAuthSource(deps, options);

  try {
    return await performAuthenticatedRequest(
      deps,
      options,
      accessTokenForSource(authSource),
    );
  } catch (error) {
    if (authSource.kind !== "stored" || !isAuthenticationRequired(error)) {
      throw error;
    }

    // Token logins persist a personal access token with no refresh token, so a
    // 401 means the token was revoked or expired — clear it and ask to re-login.
    if (authSource.credential.kind === "token") {
      const rejected = authSource.credential;
      await withCredentialStoreLock({ env: deps.env }, () =>
        removeRejectedCredential(deps, options, rejected),
      );
      throw new StoredAuthenticationError({
        credential: "token",
        hint: `Run \`cmpatch login --server-url ${options.serverUrl} --token <token>\` to sign in again.`,
        message: `Stored ${PRODUCT_NAME} token was rejected.`,
        serverUrl: options.serverUrl,
      });
    }

    // Refresh tokens rotate, and presenting a used one makes the server revoke the
    // whole session. Two cmpatch runs can overlap (a terminal and a CI step, two jobs
    // on one machine), so refreshes take turns under the store's lock, and each first
    // checks whether another run has already refreshed the session it read.
    const credential = authSource.credential;
    const refreshed = await withCredentialStoreLock({ env: deps.env }, async () => {
      const current = await loadStoredCredential(options.serverUrl, { env: deps.env });
      // A different access token is usually another run's refresh, but it can
      // also be a sign-in to another account: never retry as that one.
      assertExpectedUser(options, current);
      if (current && current.accessToken !== credential.accessToken) {
        return current;
      }

      try {
        return await refreshStoredCredential(deps, options, credential);
      } catch (refreshError) {
        if (!isAuthenticationRequired(refreshError)) {
          throw refreshError;
        }

        await removeRejectedCredential(deps, options, credential);
        throw new StoredAuthenticationError({
          credential: "session",
          hint: `Run \`cmpatch login --server-url ${options.serverUrl}\` to sign in again.`,
          message: `Stored ${PRODUCT_NAME} session expired or was revoked.`,
          serverUrl: options.serverUrl,
        });
      }
    });

    return performAuthenticatedRequest(deps, options, refreshed.accessToken);
  }
}

async function performAuthenticatedRequest(
  deps: AuthenticatedRequestDeps,
  options: AuthenticatedRequestOptions,
  accessToken: string | undefined,
): Promise<unknown> {
  const fetchImpl =
    accessToken && deps.onServerUpdate
      ? observeServerUpdateFetch(deps.fetch, {
          expectedOrigin: options.serverUrl,
          onUpdate: deps.onServerUpdate,
        })
      : deps.fetch;
  try {
    return await request(
      fetchImpl,
      options.url,
      withAuthorizationHeader(options.init, accessToken),
      deps.sleep ? { sleep: deps.sleep } : undefined,
      options.responseType,
    );
  } catch (error) {
    if (error instanceof HttpProblemError) {
      throw new HttpProblemError(
        error.problem,
        error.responseStatus,
        options.serverUrl,
      );
    }
    throw error;
  }
}

async function resolveAuthSource(
  deps: AuthenticatedRequestDeps,
  options: AuthenticatedRequestOptions,
): Promise<AuthSource> {
  const explicitToken = resolveOptionalString(options.token);
  if (explicitToken) {
    return {
      accessToken: normalizeBearerToken(explicitToken),
      kind: "explicit",
    };
  }

  const envToken = resolveOptionalString(deps.env.CODEMAGIC_PATCH_TOKEN);
  if (envToken) {
    return {
      accessToken: normalizeBearerToken(envToken),
      kind: "explicit",
    };
  }

  const stored = await loadStoredCredential(options.serverUrl, { env: deps.env });
  assertExpectedUser(options, stored);
  if (stored) {
    return {
      credential: stored,
      kind: "stored",
    };
  }

  return {
    kind: "none",
  };
}

function assertExpectedUser(
  options: AuthenticatedRequestOptions,
  current: StoredCredential | null,
): void {
  const expected = options.expectedUser;
  if (expected !== undefined && current?.user.id !== expected.id) {
    throw new StoredCredentialChangedError(options.serverUrl, expected, current);
  }
}

/**
 * Forget the stored credential the server rejected, only while the store still
 * holds a sign-in of the same user: another account's sign-in made meanwhile
 * was not the one rejected. Callers hold the store's lock (it is not reentrant,
 * so the lock is taken at the call site, not here).
 */
async function removeRejectedCredential(
  deps: AuthenticatedRequestDeps,
  options: AuthenticatedRequestOptions,
  rejected: StoredCredential,
): Promise<void> {
  const current = await loadStoredCredential(options.serverUrl, { env: deps.env });
  if (current?.user.id !== rejected.user.id) {
    return;
  }
  await removeStoredCredential(options.serverUrl, { env: deps.env });
}

async function refreshStoredCredential(
  deps: AuthenticatedRequestDeps,
  options: AuthenticatedRequestOptions,
  credential: OAuthStoredCredential,
): Promise<StoredCredential> {
  const response = parseRefreshResponse(
    await request(
      deps.fetch,
      buildApiUrl(options.serverUrl, "/v1/auth/refresh"),
      {
        body: JSON.stringify({ refresh_token: credential.refreshToken }),
        headers: {
          "content-type": "application/json",
        },
        method: "POST",
        // The caller's limit covers the refresh its request waits for.
        ...(options.init?.signal ? { signal: options.init.signal } : {}),
      },
    ),
  );
  const refreshed = {
    ...credential,
    ...response,
  };

  await saveStoredCredential(options.serverUrl, refreshed, { env: deps.env });
  return refreshed;
}

function parseRefreshResponse(value: unknown): RefreshResponse {
  if (!isRecord(value)) {
    throw new Error("OAuth refresh returned an invalid response");
  }

  const accessToken = value.access_token;
  const accessTokenExpiresAt = value.access_token_expires_at;
  const refreshToken = value.refresh_token;
  const refreshTokenExpiresAt = value.refresh_token_expires_at;

  if (
    !isNonEmptyString(accessToken) ||
    !isNonEmptyString(accessTokenExpiresAt) ||
    !isNonEmptyString(refreshToken) ||
    !isNonEmptyString(refreshTokenExpiresAt)
  ) {
    throw new Error("OAuth refresh returned an invalid response");
  }

  return {
    accessToken,
    accessTokenExpiresAt,
    refreshToken,
    refreshTokenExpiresAt,
  };
}

function accessTokenForSource(authSource: AuthSource): string | undefined {
  if (authSource.kind === "stored") {
    return authSource.credential.accessToken;
  }

  if (authSource.kind === "explicit") {
    return authSource.accessToken;
  }

  return undefined;
}

function withAuthorizationHeader(
  init: AuthenticatedRequestInit | undefined,
  accessToken: string | undefined,
): AuthenticatedRequestInit | undefined {
  const headers = {
    ...(init?.headers ?? {}),
    ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
  };

  return {
    ...init,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

function resolveOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isAuthenticationRequired(error: unknown): boolean {
  if (!(error instanceof HttpProblemError) || error.responseStatus !== 401) {
    return false;
  }

  return getProblemTypeSuffix(error.problem.type) === "authentication-required";
}

function getProblemTypeSuffix(type: unknown): string | undefined {
  if (typeof type !== "string" || type === "about:blank") {
    return undefined;
  }

  const normalized = type.replace(/\/+$/, "");
  const slashIndex = normalized.lastIndexOf("/");

  return slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * A stored credential the server rejected: an expired or revoked session, or a
 * revoked or expired stored token. The CLI has already removed it. It stays a
 * ValidationError (exit 3), and under JSON output it is printed as `{ "error":
 * … }` with these details (`toJson`) rather than as stderr text: it is not a
 * usage error, and a caller reading only stdout needs the remedy.
 */
export class StoredAuthenticationError extends ValidationError {
  readonly credential: "session" | "token";
  readonly hint: string;
  readonly serverUrl: string;

  constructor(details: {
    credential: "session" | "token";
    hint: string;
    message: string;
    serverUrl: string;
  }) {
    super(`${details.message} ${details.hint}`);
    this.name = "StoredAuthenticationError";
    this.credential = details.credential;
    this.hint = details.hint;
    this.serverUrl = details.serverUrl;
  }

  toJson(): Record<string, string> {
    return {
      credential: this.credential,
      detail: this.message,
      hint: this.hint,
      reason:
        this.credential === "token"
          ? "stored_token_rejected"
          : "stored_session_rejected",
      server_url: this.serverUrl,
      title: "Stored credential rejected",
    };
  }
}

export function isAuthenticationFailure(error: unknown): boolean {
  return error instanceof StoredAuthenticationError ||
    (error instanceof HttpProblemError && (error.responseStatus === 401 || error.responseStatus === 403));
}
