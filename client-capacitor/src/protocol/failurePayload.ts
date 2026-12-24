// Adapted from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/failurePayload.ts (Apache-2.0). Capacitor nests native rejection details under
// error.data. Use HTTP status 0 when no response is available.

import { state } from './runtime';
import type { MetricsFailurePayload } from './types';

/** Native's HTTP-status channel on a rejected plugin call — see the file header. */
const DETAIL_CODE_KEY = 'detail_code';

/** Keep the aggregation message separate from the app-facing error. */
const DETAIL_MESSAGE_KEY = 'detail_message';

/** PROTOCOL.md: no HTTP response was received. */
const NO_RESPONSE_CODE = '0';

/** PROTOCOL.md caps `message` at 512 bytes. */
const MESSAGE_MAX_BYTES = 512;

/** A decimal HTTP status, or the no-response sentinel. */
const CODE_PATTERN = /^[0-9]{1,3}$/;

/**
 * The payload for a reason that has no failure text of its own to relay.
 *
 * Carries only the fields the platform can fill, which today means the
 * previous process's exit reason. Returns undefined when even that is
 * unavailable — a payload with nothing in it is omitted rather than sent as
 * an empty object.
 */
export function commonFailurePayload(): MetricsFailurePayload | undefined {
  const exitReason = state.androidPreviousProcessExit;

  return exitReason === null ? undefined : { android_previous_process_exit: exitReason };
}

export function isRetryableDownloadError(error: unknown): boolean {
  return readDataString(error, 'retryable_download') === 'true';
}

/**
 * Builds the download-failure payload from a rejected native call.
 *
 * `error` is whatever the plugin call rejected with, so every field
 * read from it is defensive: a rejection that carries no status still yields a
 * well-formed payload.
 */
export function networkFailurePayload(error: unknown): MetricsFailurePayload {
  return {
    ...commonFailurePayload(),
    code: normalizeCode(readDataString(error, DETAIL_CODE_KEY)),
    message: truncateUtf8(readMessage(error), MESSAGE_MAX_BYTES),
  };
}

export function readDataString(error: unknown, key: string): string | null {
  if (typeof error !== 'object' || error === null) {
    return null;
  }

  const data = (error as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) {
    return null;
  }

  const value = (data as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

function readMessage(error: unknown): string {
  const detailMessage = readDataString(error, DETAIL_MESSAGE_KEY);
  if (detailMessage !== null) {
    return detailMessage;
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') {
      return message;
    }
  }

  return '';
}

/**
 * Anything that is not a plain decimal HTTP status collapses to the
 * no-response sentinel. Enforcing the shape at the boundary — rather than
 * trusting whatever native sent — is what keeps a stray URL or error name out
 * of the dashboard's grouping key.
 */
function normalizeCode(code: string | null): string {
  if (code === null) {
    return NO_RESPONSE_CODE;
  }

  const trimmed = code.trim();
  return CODE_PATTERN.test(trimmed) ? trimmed : NO_RESPONSE_CODE;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0)!;
    if (codePoint <= 0x7f) {
      bytes += 1;
    } else if (codePoint <= 0x7ff) {
      bytes += 2;
    } else if (codePoint <= 0xffff) {
      bytes += 3;
    } else {
      bytes += 4;
    }
  }
  return bytes;
}

/**
 * Truncates on a code-point boundary so a multi-byte character is never split
 * into an invalid sequence by the byte cap.
 */
function truncateUtf8(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) {
    return text;
  }

  let bytes = 0;
  let result = '';
  for (const character of text) {
    const characterBytes = utf8ByteLength(character);
    if (bytes + characterBytes > maxBytes) {
      break;
    }
    bytes += characterBytes;
    result += character;
  }

  return result;
}
