/** Clients fetch artifacts directly from the delivery origin. */

export interface DeliveryAdapter {
  /**
   * Resolve a public storage key to a publicly downloadable URL.
   *
   * Example:
   *   resolveUrl("abc123/1.0.0/deadbeef/manifest.json")
   *   → "https://downloads.example.com/abc123/1.0.0/deadbeef/manifest.json"
   *
   * The returned URL must be stable for a given public key and suitable
   * for embedding in client-facing manifests. Request-scoped signed URLs
   * are not a valid implementation for this method.
   */
  resolveUrl(publicKey: string): string;

  /**
   * Request cache invalidation for the given paths.
   *
   * Purge is best-effort: implementations should not throw on failure.
   * Returns a result indicating success or partial failure for logging.
   *
   * @param paths - Public storage keys (not full URLs) to purge.
   * @param options - Why these paths are being purged. Adapters may use the
   * scope to choose a provider-specific invalidation strategy.
   */
  purge(paths: string[], options: PurgeOptions): Promise<PurgeResult>;
}

export interface PurgeResult {
  /** Number of paths for which purge was requested. */
  requested: number;
  /** Number of paths successfully purged (or accepted by the cache layer). */
  succeeded: number;
  /** Paths that failed to purge, with error details. */
  failures: PurgeFailure[];
}

export interface PurgeFailure {
  path: string;
  reason: string;
}

export interface PurgeOptions {
  scope: PurgeScope;
}

export type PurgeScope = "manifest" | "artifact-delete";
