// Use one payload shape across failure reasons so the same aggregation can handle partial
// details.

/** Each reason supplies only the fields it can observe. */
export interface FailurePayload {
  /**
   * The failure's machine-readable discriminator, and the key every
   * server-side and dashboard breakdown groups on. Per-reason meaning:
   * `network` carries the HTTP status of the failed response as a decimal
   * string, or `"0"` when no response was received.
   */
  code?: string;
  /**
   * Failure text relayed from whatever reported it — the platform's raw error
   * for a transport failure, the origin's error document for an HTTP status.
   * Never composed by the client; omitted when nothing could be relayed.
   */
  message?: string;
  /**
   * Why this app's previous process ended, as an Android `ApplicationExitInfo`
   * reason constant name. **Android only**, and only on API 30+; iOS and older
   * Android have no platform API that answers the question, so the field is
   * simply absent there.
   */
  android_previous_process_exit?: string;
}

/**
 * All fields are optional. Validate known fields when present and allow unknown keys for
 * compatibility across SDK versions.
 */
export function isFailurePayload(value: unknown): value is FailurePayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (["android_previous_process_exit", "code", "message"] as const).every(
    (field) =>
      candidate[field] === undefined || typeof candidate[field] === "string",
  );
}
