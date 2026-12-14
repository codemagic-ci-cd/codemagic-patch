// GitLab OAuth + REST helpers. Provider-specific contracts (checked
// against GitLab docs 2026-09-17):
// - Authorize endpoint is `{base}/oauth/authorize`; the token endpoint is
//   `{base}/oauth/token` and speaks `application/x-www-form-urlencoded`.
// - The confidential web code exchange sends `client_id` + `client_secret` in
//   the form body with `grant_type=authorization_code`, plus `redirect_uri`
//   and the PKCE `code_verifier`.
// - Grant failures surface as HTTP 400/401 with an `error` body
//   (`invalid_grant` for bad/expired codes) — read the body before keying on
//   status, like the Bitbucket adapter does.
// - Identity comes from `GET {apiBase}/user` (subject = immutable numeric
//   `id`). Its `email` is the primary address and its `confirmed_at` is the
//   account's confirmation time, which is the primary address's confirmation.
//   `GET {apiBase}/user/emails` lists only *secondary* addresses (the primary
//   is excluded), each carrying `confirmed_at` (non-null = confirmed).
// - Minimum scope is `read_user`. Scopes live on the GitLab application;
//   the token response echoes the granted set as a space-separated `scope`
//   string when present.

import { providerError, readJsonObject } from "./githubApi";

export const DEFAULT_GITLAB_OAUTH_BASE_URL = "https://gitlab.com";

export function defaultGitlabApiBaseUrl(oauthBaseUrl: string): string {
  return `${oauthBaseUrl.replace(/\/+$/, "")}/api/v4`;
}

export interface GitlabUserResponse {
  confirmed_at?: unknown;
  email?: unknown;
  id?: unknown;
  name?: unknown;
  username?: unknown;
}

export interface GitlabEmailResponse {
  confirmed_at?: unknown;
  email?: unknown;
}

export async function getGitlabJson(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  accessToken: string,
): Promise<Response> {
  return fetchImpl(url, {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${accessToken}`,
    },
    method: "GET",
  });
}

export async function fetchGitlabUser(
  fetchImpl: typeof globalThis.fetch,
  apiBaseUrl: string,
  accessToken: string,
): Promise<
  | {
      outcome: "success";
      displayName: string | null;
      email: string | null;
      /** Whether the primary `email` is confirmed (`/user.confirmed_at`). */
      emailConfirmed: boolean;
      subject: string;
    }
  | {
      outcome: "provider_error";
      message: string;
    }
> {
  const response = await getGitlabJson(
    fetchImpl,
    `${apiBaseUrl}/user`,
    accessToken,
  );
  if (!response.ok) {
    return providerError(
      `GitLab user lookup failed with HTTP ${response.status}`,
    );
  }

  const body = await readJsonObject<GitlabUserResponse>(response);
  if (
    !body ||
    (typeof body.id !== "number" && typeof body.id !== "string") ||
    String(body.id).length === 0
  ) {
    return providerError("GitLab user lookup returned an invalid response");
  }

  const displayName =
    typeof body.name === "string" && body.name.length > 0
      ? body.name
      : typeof body.username === "string" && body.username.length > 0
        ? body.username
        : null;
  const email =
    typeof body.email === "string" && body.email.length > 0 ? body.email : null;
  const emailConfirmed =
    email !== null &&
    typeof body.confirmed_at === "string" &&
    body.confirmed_at.length > 0;

  return {
    displayName,
    email,
    emailConfirmed,
    outcome: "success",
    subject: String(body.id),
  };
}

/**
 * Confirmed addresses for this sign-in. `/user/emails` lists secondaries
 * only, so a confirmed primary from `/user` is unioned with that list. The
 * account email is the confirmed primary when there is one. Otherwise it is
 * a confirmed secondary that matches the primary address, or the first
 * confirmed secondary. No confirmed address resolves to
 * `verified_email_required`.
 */
export async function fetchGitlabVerifiedEmails(
  fetchImpl: typeof globalThis.fetch,
  apiBaseUrl: string,
  accessToken: string,
  primary: { email: string | null; confirmed: boolean },
): Promise<
  | {
      outcome: "success";
      /** Confirmed primary, or a confirmed secondary when the primary is not. */
      email: string;
      /** Every confirmed address on the account (includes `email`). */
      verifiedEmails: string[];
    }
  | {
      outcome: "email_scope_required";
    }
  | {
      outcome: "verified_email_required";
    }
  | {
      outcome: "provider_error";
      message: string;
    }
> {
  const response = await getGitlabJson(
    fetchImpl,
    `${apiBaseUrl}/user/emails?per_page=100`,
    accessToken,
  );

  if (response.status === 401 || response.status === 403) {
    return {
      outcome: "email_scope_required",
    };
  }

  if (!response.ok) {
    return providerError(
      `GitLab email lookup failed with HTTP ${response.status}`,
    );
  }

  const body = await readJsonObject<GitlabEmailResponse[]>(response);
  if (!Array.isArray(body)) {
    return providerError("GitLab email lookup returned an invalid response");
  }

  const confirmedSecondaries = body.filter(
    (entry): entry is { email: string; confirmed_at: string } =>
      typeof entry.email === "string" &&
      entry.email.length > 0 &&
      typeof entry.confirmed_at === "string" &&
      entry.confirmed_at.length > 0,
  );

  const confirmedPrimary =
    primary.email !== null && primary.confirmed ? primary.email : null;
  let accountEmail = confirmedPrimary;
  if (accountEmail === null && primary.email !== null) {
    const preferred = primary.email;
    accountEmail =
      confirmedSecondaries.find(
        (entry) => entry.email.toLowerCase() === preferred.toLowerCase(),
      )?.email ?? null;
  }
  if (accountEmail === null) {
    accountEmail = confirmedSecondaries[0]?.email ?? null;
  }
  if (accountEmail === null) {
    return {
      outcome: "verified_email_required",
    };
  }

  const verifiedEmails = [
    ...(confirmedPrimary !== null ? [confirmedPrimary] : []),
    ...confirmedSecondaries
      .map((entry) => entry.email)
      .filter(
        (email) =>
          confirmedPrimary === null ||
          email.toLowerCase() !== confirmedPrimary.toLowerCase(),
      ),
  ];

  return {
    email: accountEmail,
    outcome: "success",
    verifiedEmails,
  };
}

/**
 * The token response's granted-scope report. `read_user` is what the user +
 * emails endpoints need; broader scopes (`api`, `read_api`) imply it.
 */
export function hasGitlabReadUserScope(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }

  const scopes = value.split(/[,\s]+/).filter((part) => part.length > 0);
  return (
    scopes.includes("read_user") ||
    scopes.includes("read_api") ||
    scopes.includes("api")
  );
}
