// `cmpatch logout --all`: sign the account out everywhere. `POST
// /v1/auth/credentials/revoke-all` ends every session of the signed-in user,
// this one included, and revokes every API token. It is its own branch, not a
// variant of plain logout: plain logout reads only the stored credential,
// forgets a stored token without asking the server, and forgets the credential
// even when revocation fails. This one authenticates as any command does
// (`--token`, then CODEMAGIC_PATCH_TOKEN, then the stored sign-in), confirms,
// returns the server's counts, and forgets the stored credential only once the
// server has confirmed.
//
// The route takes a session only: an API token is refused with 403
// `session_required`, and nothing is removed.

import { authenticatedRequest } from "../authenticatedRequest";
import type { LogoutCommand } from "../commandTypes";
import {
  loadStoredCredential,
  removeStoredCredentialOfUser,
} from "../credentialStore";
import { isRecord } from "../output";
import { enforceMutationSafety } from "./mutationSafety";
import {
  buildApiUrl,
  type CommandDeps,
  UsageError,
  withRequiredServerRoute,
  withUnavailableFeatureMessage,
} from "./shared";

export type LogoutAllResult = {
  revoked_api_token_count: number;
  revoked_session_count: number;
  server_url: string;
  /**
   * Whether this run forgot a stored credential: false when a token was given,
   * or when another account's sign-in replaced it during the request.
   */
  stored_credential_removed: boolean;
};

export const LOGOUT_ALL_UNSUPPORTED_MESSAGE =
  "This server cannot sign an account out everywhere (server too old). Upgrade the server to use `cmpatch logout --all`.";

export async function executeLogoutAll(
  command: LogoutCommand,
  deps: CommandDeps,
): Promise<LogoutAllResult> {
  const { serverUrl } = command;
  // The precedence authenticatedRequest applies. A token given by flag or
  // environment is what the request sends, and there is no stored credential
  // of this run's to forget.
  const givenToken = nonBlank(command.token) ?? nonBlank(deps.env.CODEMAGIC_PATCH_TOKEN);
  const stored =
    givenToken === undefined
      ? await loadStoredCredential(serverUrl, { env: deps.env })
      : null;

  if (givenToken === undefined && stored === null) {
    throw new UsageError(
      `Not signed in to ${serverUrl}: there is no session to sign out. Run \`cmpatch login --server-url ${serverUrl}\` first.`,
    );
  }

  await enforceMutationSafety(deps, {
    commandName: "logout --all",
    fields: [
      ["serverUrl", serverUrl],
      ["account", stored?.user.email ?? "the account of the given token"],
      ["revokes", "every session (this one included) and every API token"],
    ],
    nonInteractive: command.nonInteractive === true,
    yes: command.yes === true,
  });

  const response = await withRequiredServerRoute(
    withUnavailableFeatureMessage(
      // The request reads the store again, and a refresh on a 401 reads it once
      // more. Another run can sign in to a different account meanwhile, and
      // revoking that account is not what was confirmed: the stored sign-in
      // must still be the confirmed user's at each read, or nothing is sent.
      // User ids, not tokens, are compared, since a refresh in another run
      // legitimately rotates tokens.
      authenticatedRequest(deps, {
        ...(stored !== null
          ? { expectedUser: { email: stored.user.email, id: stored.user.id } }
          : {}),
        init: { method: "POST" },
        serverUrl,
        token: command.token,
        url: buildApiUrl(serverUrl, "/v1/auth/credentials/revoke-all"),
      }),
      "This server cannot sign an account out everywhere (credential revocation is not enabled).",
    ),
    LOGOUT_ALL_UNSUPPORTED_MESSAGE,
    serverUrl,
  );

  // Success is only what the server confirmed. An answer without both counts
  // says nothing about what was revoked, so nothing is reported as done and
  // the stored credential stays: the next command finds out whether it still
  // works, and asks for a new sign-in if not.
  const counts = readRevokedCounts(response);
  if (counts === null) {
    throw new Error(
      `${serverUrl} answered the sign-out with a response this CLI cannot read, so it is not known what was revoked. Run \`cmpatch whoami --server-url ${serverUrl}\` to check whether this sign-in still works.`,
    );
  }

  // Forget the stored sign-in only while it is still the confirmed account's,
  // under the store's lock: a sign-in to another account made meanwhile is not
  // one this run revoked, and is kept.
  const removed =
    stored !== null &&
    (await removeStoredCredentialOfUser(serverUrl, stored.user.id, { env: deps.env }));

  return {
    ...counts,
    server_url: serverUrl,
    stored_credential_removed: removed,
  };
}

/** The action line table output prints for a confirmed sign-out. */
export function summarizeLogoutAll(result: unknown): string | null {
  if (!isRecord(result) || typeof result.server_url !== "string") {
    return null;
  }

  const sessions = plural(result.revoked_session_count, "session");
  const tokens = plural(result.revoked_api_token_count, "API token");
  const local =
    result.stored_credential_removed === true
      ? " Removed the stored sign-in."
      : "";

  return `Signed out everywhere on ${result.server_url}: revoked ${sessions} and ${tokens}.${local} Every other sign-in to this account, on this machine or elsewhere, needs a new login.`;
}

function readRevokedCounts(
  value: unknown,
): Pick<LogoutAllResult, "revoked_api_token_count" | "revoked_session_count"> | null {
  if (
    !isRecord(value) ||
    !isCount(value.revoked_api_token_count) ||
    !isCount(value.revoked_session_count)
  ) {
    return null;
  }

  return {
    revoked_api_token_count: value.revoked_api_token_count,
    revoked_session_count: value.revoked_session_count,
  };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function plural(count: unknown, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}
