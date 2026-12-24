// Filter name lookups by framework to prevent accidental cross-framework releases. Explicit
// IDs bypass the filter.

export const APP_FRAMEWORK = "capacitor";

/** The path of a team's app list, as this CLI asks for it; `platform` narrows it further. */
export function teamAppsPath(teamId: string, platform?: string): string {
  const query = new URLSearchParams({ framework: APP_FRAMEWORK });
  if (platform !== undefined) query.set("platform", platform);
  return `/v1/teams/${encodeURIComponent(teamId)}/apps?${query.toString()}`;
}
