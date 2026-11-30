// The dashboard usually talks to the API at its own origin (VITE_API_BASE_URL
// defaults to ""), but a CLI user may reach the API at another URL (local
// evaluation: dashboard on :8080, API on :3000), and the CLI keys its stored
// credentials by that URL.

/**
 * The server URL a CLI user should pass as `--server-url` to reach this API.
 * `advertisedApiUrl` is the server's own answer (`api_url` of
 * `GET /v1/sdk-config`); leave it out while that is unknown.
 */
export function apiServerUrl(advertisedApiUrl?: string | null): string {
  const configured = trimUrl(import.meta.env.VITE_API_BASE_URL);
  // An absolute API base (separate API domain) wins.
  if (/^https?:\/\//i.test(configured)) {
    return configured;
  }
  // Otherwise the URL the operator published, and failing that the browser
  // origin, which the dashboard and API share.
  return trimUrl(advertisedApiUrl) || window.location.origin;
}

function trimUrl(url: string | null | undefined): string {
  return (url ?? "").trim().replace(/\/+$/, "");
}
