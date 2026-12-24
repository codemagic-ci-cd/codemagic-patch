import { useState } from "react";
import { usePauseRollout } from "../../api/hooks/releases";
import { buttonVariants } from "../../components/ui/Button";
import { canPatchRollout, type Release } from "../../model/release";
import { RolloutModal } from "./modals/RolloutModal";

const reasons: Record<string, string> = {
  active_job: "A release job is running",
  auto_disable: "Auto-disable warning or disable threshold exceeded",
  crash_rollback_rate: "Crash rollback rate above the limit",
  min_reports: "Waiting for more reports",
  soak: "Minimum wait in progress",
  last_job_failed: "Last release job failed",
  metrics_unavailable: "Metrics unavailable",
};

export function PhasedRolloutDetails({
  release,
  phase,
  canDeploy,
}: {
  release: Release;
  phase: NonNullable<Release["phasedRollout"]>;
  canDeploy: boolean;
}) {
  const pause = usePauseRollout(release.id);
  const [finish, setFinish] = useState(false);
  const button = buttonVariants({ intent: "ghost", size: "sm" });
  const disabled = !canDeploy || pause.isPending || phase.state === "advancing";
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="capitalize">{phase.state.replace("_", " ")}</span>
      {phase.next_percentage !== null && (
        <span>
          Next step {phase.next_percentage}%
          {phase.next_step_earliest_at &&
            " · no earlier than " +
              new Date(phase.next_step_earliest_at).toLocaleString()}
        </span>
      )}
      {phase.health && (
        <span>
          {phase.health.reports} reports ·{" "}
          {(phase.health.rate * 100).toFixed(2)}% crash rollbacks
        </span>
      )}
      {phase.blockers.map((reason) => (
        <span className="text-fg-2" key={reason}>
          {reasons[reason] ?? reason}
        </span>
      ))}
      {phase.paused_at && (
        <span>Paused since {new Date(phase.paused_at).toLocaleString()}</span>
      )}
      {canPatchRollout(release) && (
        <div className="flex flex-wrap gap-1">
          {phase.next_percentage !== null && (
            <button
              type="button"
              className={button}
              disabled={disabled}
              onClick={() => pause.mutate(!phase.paused_at)}
            >
              {phase.paused_at ? "Resume" : "Pause"}
            </button>
          )}
          <button
            type="button"
            className={button}
            disabled={disabled}
            onClick={() => setFinish(true)}
          >
            Release to all devices
          </button>
        </div>
      )}
      {pause.error && <span role="alert">{pause.error.message}</span>}
      {finish && (
        <RolloutModal
          release={release}
          initialPercentage={100}
          onClose={() => setFinish(false)}
        />
      )}
    </div>
  );
}
