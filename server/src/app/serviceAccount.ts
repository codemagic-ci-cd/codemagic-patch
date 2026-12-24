import type { UserAccount } from "../domain";

/**
 * Only the owner team's admins control this token, so its authority must stay within that
 * team.
 */
export function isHonoredInTeam(
  user: Pick<UserAccount, "ownerTeamId">,
  teamId: string,
): boolean {
  return user.ownerTeamId === null || user.ownerTeamId === teamId;
}
