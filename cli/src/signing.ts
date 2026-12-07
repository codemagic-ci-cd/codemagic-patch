import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import {
  ensureReadableFile,
  type CommandDeps,
  UsageError,
} from "./commands/shared";

export const SIGNATURE_HASH_ALGORITHM = "sha256";

export function signContentHashJwt(input: {
  contentHash: string;
  privateKeyPem: Buffer | string;
}): string {
  // The JWS header below is hardcoded to RS256, so only RSA keys yield a
  // verifiable signature. Node's createSign would otherwise happily emit an
  // ECDSA/Ed25519 signature under an "alg":"RS256" header — silently
  // unverifiable on every device. Fail fast on anything but RSA.
  const privateKey = loadRsaPrivateKey(input.privateKeyPem);
  const signingInput = [
    base64UrlJson({ alg: "RS256", typ: "JWT" }),
    base64UrlJson({ contentHash: input.contentHash }),
  ].join(".");
  const signature = createSign("RSA-SHA256")
    .update(signingInput)
    .end()
    .sign(privateKey);

  return `${signingInput}.${signature.toString("base64url")}`;
}

export function loadRsaPrivateKey(privateKeyPem: Buffer | string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey(privateKeyPem);
  } catch (error) {
    throw new UsageError(
      `--private-key-path could not be parsed as a private key: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (key.asymmetricKeyType !== "rsa") {
    throw new UsageError(
      `--private-key-path must be an RSA key (only RS256 signatures are currently verifiable). Got key type: ${
        key.asymmetricKeyType ?? "unknown"
      }.`,
    );
  }

  return key;
}

export async function readRsaPrivateKeyFile(
  deps: CommandDeps,
  inputPath: string,
): Promise<{ path: string; pem: Buffer }> {
  const resolvedPath = await ensureReadableFile(deps, inputPath, "private key");
  let pem: Buffer;
  try {
    pem = await deps.readFile(resolvedPath);
  } catch (error) {
    const suffix =
      error instanceof Error && error.message.length > 0
        ? ` (${error.message})`
        : "";
    throw new UsageError(
      `private key file could not be read: ${resolvedPath}${suffix}`,
    );
  }

  loadRsaPrivateKey(pem);
  return { path: resolvedPath, pem };
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}
