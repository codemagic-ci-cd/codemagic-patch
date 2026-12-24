// Ported from cli/src/credentialStore.ts (0.4.0). Separate files keep sign-ins independent.
// This store never used credentials without a kind.

import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface StoredUser {
  displayName: string | null;
  email: string;
  id: string;
}

export interface OAuthStoredCredential {
  accessToken: string;
  accessTokenExpiresAt: string;
  kind: "oauth";
  refreshToken: string;
  refreshTokenExpiresAt: string;
  user: StoredUser;
}

export interface TokenStoredCredential {
  accessToken: string;
  kind: "token";
  user: StoredUser;
}

export type StoredCredential = OAuthStoredCredential | TokenStoredCredential;

interface CredentialStoreFile {
  servers: Record<string, StoredCredential>;
  version: 1;
}

export interface CredentialStoreOptions {
  env?: Record<string, string | undefined>;
}

export function normalizeServerUrl(serverUrl: string): string {
  const url = new URL(serverUrl.trim());
  url.hash = "";
  url.search = "";

  return url.toString().replace(/\/+$/, "");
}

/** Not `credentials.json`: that one is `cmpatch`'s. */
export const CREDENTIAL_STORE_FILE_NAME = "credentials-capacitor.json";

export function resolveCredentialStorePath(
  env: Record<string, string | undefined> = process.env,
): string {
  const codemagicPatchHome = resolveOptionalString(env.CODEMAGIC_PATCH_HOME);
  const home = codemagicPatchHome ?? join(resolveOptionalString(env.HOME) ?? homedir(), ".codemagic-patch");

  return join(home, CREDENTIAL_STORE_FILE_NAME);
}

export async function loadStoredCredential(
  serverUrl: string,
  options: CredentialStoreOptions = {},
): Promise<StoredCredential | null> {
  const store = await readCredentialStore(options);
  return store.servers[normalizeServerUrl(serverUrl)] ?? null;
}

export async function saveStoredCredential(
  serverUrl: string,
  credential: StoredCredential,
  options: CredentialStoreOptions = {},
): Promise<void> {
  const store = await readCredentialStore(options);
  store.servers[normalizeServerUrl(serverUrl)] = credential;
  await writeCredentialStore(store, options);
}

export async function removeStoredCredential(
  serverUrl: string,
  options: CredentialStoreOptions = {},
): Promise<void> {
  const store = await readCredentialStore(options);
  delete store.servers[normalizeServerUrl(serverUrl)];
  await writeCredentialStore(store, options);
}

async function readCredentialStore(
  options: CredentialStoreOptions,
): Promise<CredentialStoreFile> {
  const path = resolveCredentialStorePath(options.env);

  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return {
        servers: {},
        version: 1,
      };
    }

    throw error;
  }

  const parsed = JSON.parse(raw) as unknown;
  if (!isCredentialStoreFile(parsed)) {
    throw new Error(`Invalid credential store file: ${path}`);
  }

  return parsed;
}

async function writeCredentialStore(
  store: CredentialStoreFile,
  options: CredentialStoreOptions,
): Promise<void> {
  const path = resolveCredentialStorePath(options.env);
  await mkdir(dirname(path), {
    mode: 0o700,
    recursive: true,
  });

  const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(store, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(tempPath, path);
}

// How long a run waits for another run's refresh, and when it breaks a lock that
// a crashed run left behind.
const LOCK_WAIT_MS = 15_000;
const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_MS = 50;

/**
 * Serialize refreshes because reusing a rotated token revokes the session. After the lock
 * timeout the command proceeds unlocked.
 */
export async function withCredentialStoreLock<T>(
  options: CredentialStoreOptions,
  task: () => Promise<T>,
): Promise<T> {
  const lockPath = `${resolveCredentialStorePath(options.env)}.lock`;
  await mkdir(dirname(lockPath), {
    mode: 0o700,
    recursive: true,
  });

  const deadline = Date.now() + LOCK_WAIT_MS;
  let held = false;
  while (!held && Date.now() < deadline) {
    try {
      await (await open(lockPath, "wx", 0o600)).close();
      held = true;
    } catch (error) {
      if (!isNodeError(error) || error.code !== "EEXIST") {
        throw error;
      }

      if (await isStaleLock(lockPath)) {
        await rm(lockPath, { force: true });
      } else {
        await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
      }
    }
  }

  try {
    return await task();
  } finally {
    if (held) {
      await rm(lockPath, { force: true });
    }
  }
}

async function isStaleLock(lockPath: string): Promise<boolean> {
  try {
    return Date.now() - (await stat(lockPath)).mtimeMs > LOCK_STALE_MS;
  } catch {
    // Released between our attempt and this check: not stale, just try again.
    return false;
  }
}

function isCredentialStoreFile(value: unknown): value is CredentialStoreFile {
  return (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    value.version === 1 &&
    "servers" in value &&
    typeof value.servers === "object" &&
    value.servers !== null &&
    !Array.isArray(value.servers)
  );
}

function resolveOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isNodeError(error: unknown): error is { code: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  );
}
