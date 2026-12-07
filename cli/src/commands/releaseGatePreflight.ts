import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord } from "../output";
import {
  getProblemTypeSuffix,
  HttpProblemError,
  type ProblemDetails,
} from "../problem-details";
import { deriveProblemHint } from "../releaseHints";
import { buildApiUrl, type CommandDeps } from "./shared";

export type DeploymentGateSnapshot = {
  id: string;
  name?: string;
  requirePromotion?: boolean;
  requireServiceAccount?: boolean;
  teamId?: string;
};

export type DryRunGateWarning = {
  code: "promotion-required" | "service-account-required";
  detail: string;
  hint?: string;
};

export function extractDeploymentGateSnapshot(
  record: unknown,
): DeploymentGateSnapshot | null {
  if (!isRecord(record) || typeof record.id !== "string" || record.id.length === 0) {
    return null;
  }

  return {
    id: record.id,
    ...(typeof record.name === "string" && record.name.length > 0
      ? { name: record.name }
      : {}),
    ...(typeof record.require_promotion === "boolean"
      ? { requirePromotion: record.require_promotion }
      : {}),
    ...(typeof record.require_service_account === "boolean"
      ? { requireServiceAccount: record.require_service_account }
      : {}),
    ...(typeof record.team_id === "string" && record.team_id.length > 0
      ? { teamId: record.team_id }
      : {}),
  };
}

/**
 * Checks deployment release guardrails before expensive local bundling or
 * archiving. The server remains the authoritative gate: if the deployment
 * metadata or caller identity cannot be read (older server, offline dry-run,
 * missing fields), preflight silently lets execution continue.
 *
 * - Live runs (`dryRun: false`): throws the exact 403 `HttpProblemError` the
 *   server would return so the user fails in <1s instead of after bundling.
 * - Dry runs (`dryRun: true`): never blocks local bundle verification; instead
 *   emits an early warning via `onDryRunWarning` and returns `warnings` to be
 *   carried in both table output and `--format json`.
 */
export async function checkReleaseCreateGatePreflight(input: {
  deployment: DeploymentGateSnapshot | null;
  deploymentId: string;
  deps: CommandDeps;
  dryRun: boolean;
  /**
   * When true, fetch `GET /v1/deployments/:id` if `deployment` was not already
   * loaded during name resolution (used by older-server `release-preview`
   * fallbacks on both live runs and `--dry-run` so `--deployment-id` still
   * enforces deployment gates before archiving or uploading).
   */
  fetchDeploymentById?: boolean;
  onDryRunWarning?: (message: string) => void;
  serverUrl: string;
  token?: string;
}): Promise<{ warnings: DryRunGateWarning[] }> {
  const snapshot =
    input.deployment ??
    (input.fetchDeploymentById === true
      ? await loadDeploymentGateSnapshotBestEffort(
          input.deps,
          input.serverUrl,
          input.token,
          input.deploymentId,
        )
      : null);

  if (snapshot === null) {
    return { warnings: [] };
  }

  if (snapshot.requirePromotion === true) {
    const problem = buildPromotionRequiredProblem(snapshot);
    return handlePreflightViolation(
      problem,
      "promotion-required",
      input.serverUrl,
      input.dryRun,
      input.onDryRunWarning,
    );
  }

  if (snapshot.requireServiceAccount === true && snapshot.teamId !== undefined) {
    const ownerTeamId = await loadCallerOwnerTeamIdBestEffort(
      input.deps,
      input.serverUrl,
      input.token,
    );
    if (ownerTeamId.known && ownerTeamId.value !== snapshot.teamId) {
      const problem = buildServiceAccountRequiredProblem(snapshot);
      return handlePreflightViolation(
        problem,
        "service-account-required",
        input.serverUrl,
        input.dryRun,
        input.onDryRunWarning,
      );
    }
  }

  return { warnings: [] };
}

function handlePreflightViolation(
  problem: ProblemDetails,
  code: DryRunGateWarning["code"],
  serverUrl: string,
  dryRun: boolean,
  onDryRunWarning?: (message: string) => void,
): { warnings: DryRunGateWarning[] } {
  if (!dryRun) {
    throw new HttpProblemError(problem, 403, serverUrl);
  }

  const hint = deriveProblemHint(problem) ?? undefined;
  const rawDetail = (problem.detail ?? code).replace(/\.$/, "");
  const baseDetail = `A live upload would be refused: ${rawDetail}.`;
  const detail = hint ? `${baseDetail} ${hint}` : baseDetail;
  onDryRunWarning?.(detail);

  return {
    warnings: [
      {
        code,
        detail,
        ...(hint !== undefined ? { hint } : {}),
      },
    ],
  };
}

function buildPromotionRequiredProblem(
  snapshot: DeploymentGateSnapshot,
): ProblemDetails {
  const targetLabel = snapshot.name ? `deployment "${snapshot.name}"` : "this deployment";
  return {
    deployment_id: snapshot.id,
    ...(snapshot.name !== undefined ? { deployment_name: snapshot.name } : {}),
    detail: `${targetLabel} requires promotion; publish to another deployment first and promote it here`,
    reason: "promotion_required",
    status: 403,
    title: "Promotion required",
    type: "https://codemagic.io/patch/errors/promotion-required",
  };
}

function buildServiceAccountRequiredProblem(
  snapshot: DeploymentGateSnapshot,
): ProblemDetails {
  const targetLabel = snapshot.name ? `deployment "${snapshot.name}"` : "this deployment";
  return {
    deployment_id: snapshot.id,
    ...(snapshot.name !== undefined ? { deployment_name: snapshot.name } : {}),
    detail: `${targetLabel} only accepts releases from a team service account; personal sessions and personal API tokens are refused`,
    reason: "service_account_required",
    status: 403,
    title: "Service account required",
    type: "https://codemagic.io/patch/errors/service-account-required",
  };
}

async function loadDeploymentGateSnapshotBestEffort(
  deps: CommandDeps,
  serverUrl: string,
  token: string | undefined,
  deploymentId: string,
): Promise<DeploymentGateSnapshot | null> {
  try {
    const response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url: buildApiUrl(
        serverUrl,
        `/v1/deployments/${encodeURIComponent(deploymentId)}`,
      ),
    });
    if (!isRecord(response)) {
      return null;
    }
    return extractDeploymentGateSnapshot(response.deployment);
  } catch (error) {
    if (isAuthenticationOrAccountError(error)) {
      throw error;
    }
    return null;
  }
}

async function loadCallerOwnerTeamIdBestEffort(
  deps: CommandDeps,
  serverUrl: string,
  token: string | undefined,
): Promise<{ known: false } | { known: true; value: string | null }> {
  try {
    const response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url: buildApiUrl(serverUrl, "/v1/users/me"),
    });
    if (!isRecord(response) || !isRecord(response.user)) {
      return { known: false };
    }
    const user = response.user;
    if (!("owner_team_id" in user)) {
      return { known: false };
    }
    if (user.owner_team_id === null || typeof user.owner_team_id === "string") {
      return { known: true, value: user.owner_team_id };
    }
    return { known: false };
  } catch (error) {
    if (isAuthenticationOrAccountError(error)) {
      throw error;
    }
    return { known: false };
  }
}

function isAuthenticationOrAccountError(error: unknown): boolean {
  if (!(error instanceof HttpProblemError)) {
    return false;
  }
  const suffix = getProblemTypeSuffix(error.problem.type);
  return (
    error.responseStatus === 401 ||
    suffix === "authentication-required" ||
    suffix === "account-disabled"
  );
}
