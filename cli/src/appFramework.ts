// Filter name lookups by framework to prevent accidental cross-framework releases. Explicit
// IDs bypass the filter.

export const APP_FRAMEWORK = "react-native";

/**
 * The path of a team's app list, as this CLI asks for it. `allFrameworks` drops
 * the filter: only `app list --all-frameworks` passes it, to show every app in
 * the team as the dashboard does. Lookup by name and the pickers never do.
 * `platform` narrows the list to one platform's apps (`app list --platform`).
 */
export function teamAppsPath(
  teamId: string,
  options: { allFrameworks?: boolean; platform?: "android" | "ios" } = {},
): string {
  const query = new URLSearchParams();
  if (options.allFrameworks !== true) {
    query.set("framework", APP_FRAMEWORK);
  }
  if (options.platform !== undefined) {
    query.set("platform", options.platform);
  }
  const path = `/v1/teams/${encodeURIComponent(teamId)}/apps`;
  return query.size === 0 ? path : `${path}?${query.toString()}`;
}
