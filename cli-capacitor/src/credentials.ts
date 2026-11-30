// The credential store as the rest of this CLI uses it: credentialStore.ts with one
// thing added around it. An unreadable store surfaces there as a bare SyntaxError, or as
// "Invalid credential store file", and stops every command that would authenticate with
// it. So every failure to read it is turned into a message that names the file and says
// what to do. Nothing is ever deleted or overwritten on the user's behalf: a store this
// version cannot read may be one a newer cmpatch-capacitor reads perfectly well.

import { CLI_NAME } from "./branding";
import {
  loadStoredCredential as loadRaw,
  removeStoredCredential as removeRaw,
  resolveCredentialStorePath,
  saveStoredCredential as saveRaw,
  withCredentialStoreLock,
  type CredentialStoreOptions,
  type StoredCredential,
} from "./credentialStore";
import { ValidationError } from "./errors";

export type {
  OAuthStoredCredential,
  StoredCredential,
} from "./credentialStore";

// It reads no credentials, so there is no unreadable store to explain.
export { withCredentialStoreLock };

export async function loadStoredCredential(
  serverUrl: string,
  options: CredentialStoreOptions = {},
): Promise<StoredCredential | null> {
  return explainingStoreFailures(options, () => loadRaw(serverUrl, options));
}

export async function saveStoredCredential(
  serverUrl: string,
  credential: StoredCredential,
  options: CredentialStoreOptions = {},
): Promise<void> {
  return explainingStoreFailures(options, () => saveRaw(serverUrl, credential, options));
}

export async function removeStoredCredential(
  serverUrl: string,
  options: CredentialStoreOptions = {},
): Promise<void> {
  return explainingStoreFailures(options, () => removeRaw(serverUrl, options));
}

/**
 * Save under the store's lock. A save rewrites the whole file, so an unlocked
 * one can undo another run's refresh-token rotation for another server, or land
 * between another run's check and removal. Not for use inside
 * withCredentialStoreLock, which is not reentrant.
 */
export async function saveStoredCredentialLocked(
  serverUrl: string,
  credential: StoredCredential,
  options: CredentialStoreOptions = {},
): Promise<void> {
  await withCredentialStoreLock(options, () =>
    saveStoredCredential(serverUrl, credential, options),
  );
}

/**
 * Forget the stored credential for `serverUrl` only while it still belongs to
 * `userId`, under the store's lock: another account's sign-in saved meanwhile
 * was not the one being forgotten. Not for use inside withCredentialStoreLock.
 */
export async function removeStoredCredentialOfUser(
  serverUrl: string,
  userId: string,
  options: CredentialStoreOptions = {},
): Promise<boolean> {
  return withCredentialStoreLock(options, async () => {
    const current = await loadStoredCredential(serverUrl, options);
    if (current?.user.id !== userId) {
      return false;
    }
    await removeStoredCredential(serverUrl, options);
    return true;
  });
}

async function explainingStoreFailures<T>(
  options: CredentialStoreOptions,
  action: () => Promise<T>,
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    const storePath = resolveCredentialStorePath(options.env);
    const remedy =
      `Delete ${storePath} and sign in again (that signs you out of every server), ` +
      `or authenticate this run with --token / CODEMAGIC_PATCH_TOKEN, which never reads the store.`;

    if (error instanceof SyntaxError) {
      throw new ValidationError(
        `The credential store ${storePath} is not valid JSON (${error.message}).\n${remedy}`,
      );
    }

    if (error instanceof Error && error.message.startsWith("Invalid credential store file")) {
      throw new ValidationError(
        `The credential store ${storePath} is not in the format this version of ${CLI_NAME} reads (version 1) — a newer ${CLI_NAME} may have written it.\n` +
          `Upgrade ${CLI_NAME}. Failing that: ${remedy.charAt(0).toLowerCase()}${remedy.slice(1)}`,
      );
    }

    throw error;
  }
}
