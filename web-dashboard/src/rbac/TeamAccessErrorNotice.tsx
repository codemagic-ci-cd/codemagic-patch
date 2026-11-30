// Inline notice for a screen whose actions are gated by useTeamRole while the
// screen itself still works: when the access read failed, the actions are
// unavailable because the dashboard does not know the caller's permissions,
// not because a role denies them. Renders nothing otherwise. Screens that are
// gated entirely (Members, Webhooks) show a full ErrorState instead.

import { Button } from "../components/ui/Button";
import { CALLOUT, CALLOUT_TONE } from "../components/ui/callout";
import { useTeamRole } from "./useTeamRole";

export function TeamAccessErrorNotice({ teamId }: { teamId: string }) {
  const { error, retry } = useTeamRole(teamId);

  if (error === null) {
    return null;
  }

  return (
    <div className={`${CALLOUT} ${CALLOUT_TONE.warn} mb-4 items-center`} role="alert">
      <AlertIcon />
      <div className="flex-1">
        <b>Couldn&apos;t load your permissions on this team.</b> Its actions
        stay unavailable until they load.
      </div>
      <Button intent="ghost" size="sm" onClick={retry}>
        Retry
      </Button>
    </div>
  );
}

function AlertIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12" y2="17" />
    </svg>
  );
}
