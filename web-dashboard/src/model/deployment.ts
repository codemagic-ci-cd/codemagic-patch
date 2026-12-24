import type { AutoDisablePolicy } from "./autoDisable";
import type { ControlPlaneAction } from "./permissions";

export interface PhasedRolloutPolicy {
  enabled: boolean;
  steps: number[];
  soak_minutes: number;
  min_reports: number;
  max_crash_rollback_rate: number;
}

export function firstStep(policy?: PhasedRolloutPolicy): number | undefined {
  return policy?.enabled ? policy.steps[0] : undefined;
}

export interface Deployment {
  phasedRollout?: PhasedRolloutPolicy;
  id: string;
  appId: string;
  teamId: string;
  name: string;
  /** Immutable key used in CDN paths and the client SDK (config value, not a secret). */
  deploymentKey: string;
  autoDisable: AutoDisablePolicy;
  /** Renaming or deleting it needs `app.manage`, not only `deployment.manage`. */
  protected: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Rename and delete need `deployment.manage`, and `app.manage` too when the deployment is protected. */
export function canRenameOrDeleteDeployment(
  deployment: Pick<Deployment, "protected">,
  can: (action: ControlPlaneAction) => boolean,
): boolean {
  return can("deployment.manage") && (!deployment.protected || can("app.manage"));
}
