/** Structural shape of a team — only the id is needed to resolve/validate. */
export interface TeamRef {
  id: string;
}

/**
 * Where `/` should land. Prefers the remembered team when the caller still
 * belongs to it, otherwise the first visible team, otherwise null (no visible
 * team — the caller surfaces a message). The result is never an id absent from
 * `teams`, so a stale remembered id can never be redirected into.
 */
export function resolveHomeTeamId(
  teams: readonly TeamRef[],
  rememberedId: string | null,
): string | null {
  if (rememberedId !== null && teams.some((team) => team.id === rememberedId)) {
    return rememberedId;
  }
  return teams[0]?.id ?? null;
}

/** Whether a URL `teamId` is known to belong to the caller, or not yet decided. */
export type TeamRouteStatus = "pending" | "known" | "unknown";

/** Wait for a successful team lookup before redirecting or persisting the URL's team ID. */
export function classifyTeamRoute(
  teamId: string,
  teams: readonly TeamRef[] | undefined,
): TeamRouteStatus {
  if (teams === undefined) {
    return "pending";
  }
  return teams.some((team) => team.id === teamId) ? "known" : "unknown";
}
