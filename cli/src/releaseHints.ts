import { getProblemTypeSuffix, type ProblemDetails } from "./problem-details";

/** The one command that blocks until a release's worker job settles. */
export function releaseInspectWaitCommand(releaseId: string): string {
  return `cmpatch release inspect --release-id ${releaseId} --wait`;
}

/**
 * A resolution hint the CLI derives from a server problem when the server
 * itself sends none. Both 409s below read alike to a user ("the deployment is
 * busy") but need opposite reactions: an active release job clears on its own
 * once the worker finishes, an active partial rollout never does — so each hint
 * says which, names the release involved when the problem carries it, and gives
 * the exact command to run. Human output prints it as a `Hint:` line and
 * `--format json` carries it as `error.hint`.
 */
export function deriveProblemHint(problem: ProblemDetails): string | null {
  if (problem.reason === "promotion_required") {
    return promotionRequiredHint(problem);
  }
  if (problem.reason === "service_account_required") {
    return serviceAccountRequiredHint(problem);
  }

  switch (getProblemTypeSuffix(problem.type)) {
    case "active-release-job":
      return activeReleaseJobHint(problem);
    case "release-conflict":
      return ACTIVE_ROLLOUT_HINT;
    case "promotion-required":
      return promotionRequiredHint(problem);
    case "service-account-required":
      return serviceAccountRequiredHint(problem);
    case "binary-version-conflict":
      return problem.reason === "platform_differs" ? otherPlatformHint(problem) : null;
    case "deployment-protected":
      return deploymentProtectedHint(problem);
    case "last-owner":
      return "A team keeps at least one owner. Make another member an owner first with `cmpatch member add --email <email> --role owner` (or `cmpatch member update`), then retry.";
    default:
      return null;
  }
}

const ACTIVE_ROLLOUT_HINT = [
  "Waiting does not resolve this: a deployment allows one partial rollout at a time.",
  "Complete the current rollout with `cmpatch release patch --release-id <release-id> --rollout-percentage 100`",
  "or stop it with `cmpatch release disable --release-id <release-id>`, then retry this command.",
  "`cmpatch release list` for this deployment shows which release is rolling out.",
].join(" ");

function promotionRequiredHint(problem: ProblemDetails): string {
  const deploymentName = readString(problem, "deployment_name");
  const target = deploymentName ?? "<deployment>";
  return [
    `Team policy protects ${deploymentName ? `"${deploymentName}"` : "this deployment"} (require_promotion=true): direct uploads are disabled.`,
    `Publish to another deployment first (for example Staging), then promote it with \`cmpatch release promote --source-deployment Staging --dest-deployment ${target}\`.`,
    `Inspect policy with \`cmpatch deployment setting --deployment ${target}\`.`,
  ].join(" ");
}

function serviceAccountRequiredHint(problem: ProblemDetails): string {
  const deploymentName = readString(problem, "deployment_name");
  const target = deploymentName ?? "<deployment>";
  return [
    `Team policy protects ${deploymentName ? `"${deploymentName}"` : "this deployment"} (require_service_account=true): only a team service account may publish or promote here.`,
    "Run this release from CI using your team's service-account token, or ask a team admin to review the deployment policy.",
    `Check your active identity with \`cmpatch whoami\` and policy with \`cmpatch deployment setting --deployment ${target}\`.`,
  ].join(" ");
}

function deploymentProtectedHint(problem: ProblemDetails): string {
  const deploymentId = readString(problem, "deployment_id") ?? "<deployment-id>";
  return `Renaming or deleting a protected deployment needs a team admin or owner. Ask one to run this, or to unprotect it first with \`cmpatch deployment setting --deployment-id ${deploymentId} --protected=false\`.`;
}

/** The deployment holds a registered build of the other platform; `--force` does not lift that. */
function otherPlatformHint(problem: ProblemDetails): string {
  const deployment = readString(problem.stored, "deployment_id") ?? "<deployment-id>";
  const version = readString(problem, "stored_binary_version") ?? "<version>";
  return `iOS and Android builds go to separate apps: check --app and --deployment. If the stored entry is the mistake, remove it with \`cmpatch binary remove --deployment-id ${deployment} --target-binary-version ${version}\`.`;
}

function activeReleaseJobHint(problem: ProblemDetails): string {
  const activeJob = problem.active_job;
  const releaseId = readString(activeJob, "release_id");
  if (releaseId === null) {
    return "Wait for the deployment's active release job to finish (`cmpatch release inspect --release-id <release-id> --wait` on that release), then retry this command.";
  }

  const status = readString(activeJob, "status");
  const job = status === null ? "an active release job" : `a ${status} release job`;
  return `Release ${releaseId} still has ${job} on this deployment. Wait for it to finish with \`${releaseInspectWaitCommand(releaseId)}\`, then retry this command.`;
}

function readString(record: unknown, key: string): string | null {
  if (typeof record !== "object" || record === null) {
    return null;
  }
  const value = (record as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}
