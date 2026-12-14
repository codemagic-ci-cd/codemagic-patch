// Wire-shape DTOs derived from server/src/domain/types.ts @ 25b9477
// Server `Date` fields serialize to ISO strings on the wire.

import type { AutoDisablePolicy } from "./autoDisable";
import type { ControlPlaneAction } from "./permissions";

export interface Deployment {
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
