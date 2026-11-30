import { createHmac, timingSafeEqual } from "node:crypto";

/** Slack rejects requests whose timestamp is older than this. */
export const SLACK_SIGNATURE_MAX_AGE_SECONDS = 60 * 5;

/**
 * Verifies an Events API / slash-command request per
 * https://docs.slack.dev/authentication/verifying-requests-from-slack
 */
export function verifySlackRequest(input: {
  body: string;
  maxAgeSeconds?: number;
  nowSeconds?: number;
  signature: string | undefined;
  signingSecret: string;
  timestamp: string | undefined;
}): boolean {
  const signature = input.signature?.trim();
  const timestamp = input.timestamp?.trim();
  if (
    signature === undefined ||
    signature.length === 0 ||
    timestamp === undefined ||
    timestamp.length === 0
  ) {
    return false;
  }
  if (!isFreshSlackTimestamp(timestamp, input.nowSeconds, input.maxAgeSeconds)) {
    return false;
  }
  const base = `v0:${timestamp}:${input.body}`;
  const digest = createHmac("sha256", input.signingSecret)
    .update(base, "utf8")
    .digest("hex");
  const expected = Buffer.from(`v0=${digest}`, "utf8");
  const actual = Buffer.from(signature, "utf8");
  if (expected.length !== actual.length) {
    return false;
  }
  return timingSafeEqual(expected, actual);
}

/** Whether `timestamp` (Unix seconds) is inside the replay window. */
export function isFreshSlackTimestamp(
  timestamp: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  maxAgeSeconds = SLACK_SIGNATURE_MAX_AGE_SECONDS,
): boolean {
  const value = timestamp?.trim();
  if (value === undefined || !/^\d+$/.test(value)) {
    return false;
  }
  return Math.abs(nowSeconds - Number(value)) <= maxAgeSeconds;
}
