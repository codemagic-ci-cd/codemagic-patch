/**
 * CloudFront setup uses explicit credentials only. Never fall back to the local AWS
 * credential chain.
 */

import { randomBytes } from "node:crypto";

/** The header the origin Caddy site checks. Fixed by the deployment contract. */
export const ORIGIN_VERIFY_HEADER = "X-Codemagic-Patch-Origin-Verify";

/**
 * A path that cannot exist, for the bare-origin probe: the only correct
 * answer to it is a refusal, and asking for a real manifest would make the
 * check depend on a release having been published first.
 */
export const SYNTHETIC_PROBE_PATH = "/codemagic-patch/.cmpatch-origin-check";

/** MinIO readiness is publicly reachable through the origin without a signed object URL. */
export const DISTRIBUTION_PROBE_PATH = "/minio/health/ready";

export const CONSOLE_URLS = {
  acmRequest:
    "https://us-east-1.console.aws.amazon.com/acm/home?region=us-east-1#/certificates/request",
  distributionCreate:
    "https://console.aws.amazon.com/cloudfront/v4/home#/distributions/create",
  iamPolicyCreate:
    "https://console.aws.amazon.com/iam/home#/policies/create",
} as const;

/** 32 bytes of hex, matching what the guide's `openssl rand -hex 32` produces. */
export function generateOriginVerifySecret(
  random: (size: number) => Buffer = randomBytes,
): string {
  return random(32).toString("hex");
}

/** The scoped purge policy, ready to paste into the IAM console. */
export function buildPurgePolicy(distributionArn: string): string {
  return JSON.stringify(
    {
      Statement: [
        {
          Action: "cloudfront:CreateInvalidation",
          Effect: "Allow",
          Resource: distributionArn,
        },
      ],
      Version: "2012-10-17",
    },
    null,
    2,
  );
}

// Shape validation catches copy errors. Live probes still have to verify access.

export function checkDistributionId(value: string): string | null {
  return /^E[A-Z0-9]{9,}$/u.test(value)
    ? null
    : 'That does not look like a distribution ID. It starts with a capital E and is shown as "ID" on the distribution\'s page, for example E1A2B3C4D5E6F7.';
}

export function checkDistributionDomain(value: string): string | null {
  return /^[a-z0-9]+\.cloudfront\.net$/u.test(value)
    ? null
    : 'That does not look like a distribution domain. It ends in .cloudfront.net and is shown as "Distribution domain name", for example d111111abcdef8.cloudfront.net.';
}

/**
 * ASIA keys require a session token. Only long-lived IAM keys work with the two stored
 * fields.
 */
export function checkAccessKeyId(value: string): string | null {
  if (/^ASIA[A-Z0-9]{16}$/u.test(value)) {
    return "That is a temporary access key. Keys that start with ASIA come from AWS SSO, an assumed role, or CloudShell, and they work only alongside a session token that expires within hours — nothing here can carry one, so the install's own CloudFront check fails after the build. Use a permanent key from the scoped IAM user with the cache-clearing policy — the CloudFront walkthrough's IAM step walks you through creating it. That key starts with AKIA.";
  }

  return /^AKIA[A-Z0-9]{16}$/u.test(value)
    ? null
    : "That does not look like an access key ID. It starts with AKIA and is 20 characters long, all capitals and digits — for example AKIAIOSFODNN7EXAMPLE.";
}

export function checkSecretAccessKey(value: string): string | null {
  return value.length >= 30 && !/\s/u.test(value)
    ? null
    : "That does not look like a secret access key. It is the long value shown once when the key is created.";
}

/**
 * Existing distributions may use base64 secrets. Accept the installer's full character set,
 * excluding single quotes that would break the env file.
 */
export function checkOriginVerifySecret(value: string): string | null {
  const printable = /^[!-~]+$/u.test(value);
  return printable &&
    !value.includes("'") &&
    value.length >= 12 &&
    value.length <= 512
    ? null
    : "That does not look like the header value. It is the long random-looking value beside the custom header on the distribution's origin: at least 12 characters, no spaces, and no single quotes.";
}

export type DistributionProbe =
  /**
   * CloudFront answered a healthy 2xx — `x-cache` proves who is answering,
   * and the status proves the origin accepted the request. Both are needed:
   * an origin refusal travels through CloudFront with `x-cache` intact, so
   * the header alone reads a fully broken setup as a working one.
   */
  | { kind: "served"; cacheStatus: string }
  /**
   * CloudFront relayed the origin's 403 — the answer the origin Caddy gives
   * every request whose origin-verify header is wrong or missing, and the
   * answer CloudFront itself gives for a mistyped distribution domain (any
   * `*.cloudfront.net` name resolves). Cut over onto this and every download
   * gets the same 403.
   */
  | { kind: "origin-header-rejected" }
  /**
   * CloudFront answered, but the readiness check behind it failed with
   * something other than 403 — the origin is unreachable from CloudFront or
   * MinIO itself is not ready. Not a working CDN either way.
   */
  | { kind: "unhealthy"; status: number }
  /**
   * An answer with no `x-cache`. Either the hostname is not a distribution or
   * something in between is answering; either way the viewer record must not
   * be moved onto it.
   */
  | { kind: "not-cloudfront" }
  | { kind: "unreachable"; reason: string };

export function classifyDistributionProbe(input: {
  headers: { get: (name: string) => string | null };
  status: number;
}): DistributionProbe {
  const cacheStatus = input.headers.get("x-cache");
  if (cacheStatus === null || cacheStatus.length === 0) {
    return { kind: "not-cloudfront" };
  }

  if (input.status >= 200 && input.status < 300) {
    return { cacheStatus, kind: "served" };
  }

  return input.status === 403
    ? { kind: "origin-header-rejected" }
    : { kind: "unhealthy", status: input.status };
}

/** A hostname mismatch needs a certificate change. Waiting alone cannot fix it. */
export type RequestFailure = "certificate-name" | "unreachable";

export function classifyRequestFailure(error: unknown): RequestFailure {
  // Node reports it on the cause of the TypeError fetch throws, never on the
  // TypeError itself.
  const cause: unknown = error instanceof Error ? error.cause : null;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? (cause as { code: unknown }).code
      : null;

  return code === "ERR_TLS_CERT_ALTNAME_INVALID"
    ? "certificate-name"
    : "unreachable";
}

export type OriginProbe =
  /** Exactly 403: the origin refuses anyone without the verification header. */
  | { kind: "protected" }
  /**
   * The origin answered a request that carried no verification header. The
   * custom header is not configured, or is configured with a different value,
   * and moving the viewer record now would leave storage open to anyone who
   * knows the origin hostname.
   */
  | { kind: "unprotected"; status: number }
  | { kind: "unreachable"; reason: string };

export function classifyOriginProbe(input: { status: number }): OriginProbe {
  return input.status === 403
    ? { kind: "protected" }
    : { kind: "unprotected", status: input.status };
}

/**
 * ACM shows the validation record as a fully-qualified name, and most DNS
 * consoles append the zone to whatever is typed — so pasting it verbatim
 * produces `_x.storage.example.com.example.com`. That mistake is invisible in
 * the console and stalls the certificate in "Pending validation" indefinitely,
 * so the wizard queries the doubled name as well and says which one it found.
 */
export function doubledValidationName(
  name: string,
  zone: string | null,
): string | null {
  if (zone === null || !name.endsWith(`.${zone}`)) {
    return null;
  }

  return `${name}.${zone}`;
}
