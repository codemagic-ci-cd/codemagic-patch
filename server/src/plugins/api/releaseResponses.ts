import {
  createPromotionRequiredProblem,
  createServiceAccountRequiredProblem,
} from "../../app/deploymentReleaseGates";
import {
  createProblem,
  createValidationProblem,
  type ProblemDetails,
} from "../../app/problemDetails";
import type { ReleaseId } from "../../domain";
import {
  findPrimaryEligibilityBlocker,
  type ReleasePreviewResult,
} from "../../app/releasePreview";
import type {
  ReleaseCreationHandlerResult,
  ReleaseLifecycleCreateHandlerResult,
  ReleasePatchHandlerInput,
} from "../../app/types";
import { DUPLICATE_RELEASE_DETAIL } from "./routeConstants";
import { fingerprintDisagreementDetail } from "../../fingerprintDisagreement";
import {
  createDeploymentNotFoundProblem,
  createPlatformMismatchProblem,
  createReleaseNotFoundProblem,
} from "./routeProblems";
import type { PreparedJsonResponse } from "./routeResponses";
import { fieldError, singleFieldValidationProblem } from "./routeValidation";
import {
  toActiveJobWire,
  toReleaseCreationWarningWire,
  toReleaseJobWire,
  toReleaseWire,
} from "./wireSerializers";

const UPLOAD_SIGNATURE_REQUIRED_DETAIL =
  "This app requires signed releases, and this upload is not signed. Sign the bundle with the app's code-signing private key when creating the release.";

const RELEASE_SIGNATURE_REQUIRED_DETAIL =
  "This app requires signed releases, and this release is not signed. A release cannot be signed after it is uploaded: publish the bundle again, signed with the app's code-signing private key.";

/**
 * The two ways a signature can be missing: an upload that arrived unsigned, and
 * an already-stored release being enabled, promoted or rolled back to. The
 * top-level `reason` is what a client keys its own remedy on; the `errors[]`
 * entry stays as it was, because servers without the extension are recognised
 * by its field and reason.
 */
function signatureRequiredProblem(
  field: "metadata.signature" | "signature",
): ProblemDetails {
  const detail =
    field === "metadata.signature"
      ? UPLOAD_SIGNATURE_REQUIRED_DETAIL
      : RELEASE_SIGNATURE_REQUIRED_DETAIL;

  return createValidationProblem(
    detail,
    [fieldError(field, "required", detail)],
    { reason: "signature_required" },
  );
}

export function releasePatchInvalidProblem(
  reason:
    | "automation_not_applicable"
    | "release_not_patchable"
    | "rollout_percentage_decrease"
    | "signature_required"
    | "status_transition_not_allowed",
): ProblemDetails {
  if (reason === "signature_required") {
    return signatureRequiredProblem("signature");
  }

  if (reason === "rollout_percentage_decrease") {
    return singleFieldValidationProblem(
      "rollout_percentage cannot decrease",
      "rollout_percentage",
      "out_of_range",
    );
  }

  return createValidationProblem(
    "release is not patchable in its current state",
  );
}

export function prepareReleaseCreationResponse(
  result: ReleaseCreationHandlerResult,
): PreparedJsonResponse {
  if (result.outcome === "created") {
    return {
      body: {
        job: toReleaseJobWire(result.job),
        release: toReleaseWire(result.release, result.phasedRollout ?? null),
        ...(result.warnings?.length
          ? { warnings: result.warnings.map(toReleaseCreationWarningWire) }
          : {}),
      },
      status: 201,
    };
  }

  const problem = problemForReleaseCreationFailure(result);
  if (problem) {
    return {
      body: problem,
      status: problem.status,
    };
  }

  return {
    body: result,
    status: 200,
  };
}

export function prepareReleaseLifecycleCreateResponse(
  result: ReleaseLifecycleCreateHandlerResult,
): PreparedJsonResponse {
  if (result.outcome === "created") {
    return {
      body: {
        job: toReleaseJobWire(result.job),
        release: toReleaseWire(result.release, result.phasedRollout ?? null),
        ...(result.warnings?.length
          ? { warnings: result.warnings.map(toReleaseCreationWarningWire) }
          : {}),
      },
      status: 201,
    };
  }

  if (result.outcome === "not_found") {
    const problem =
      result.reason === "deployment_not_found"
        ? createDeploymentNotFoundProblem()
        : result.reason === "rollback_target_not_found"
          ? createProblem({
              detail: "rollback target release was not found",
              extensions: {
                outcome: result.outcome,
                reason: result.reason,
              },
              status: 404,
              typeSuffix: "not-found",
            })
          : createReleaseNotFoundProblem();

    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "invalid") {
    const problem =
      result.reason === "signature_required"
        ? signatureRequiredProblem("signature")
        : createValidationProblem("release cannot be used as a bundle source");

    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.reason === "active_release_job_exists") {
    const problem = createProblem({
      detail: "deployment already has an active queued or running release job",
      extensions: {
        active_job: toActiveJobWire(result.activeJob),
      },
      status: 409,
      typeSuffix: "active-release-job",
    });

    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.reason === "active_rollout_exists") {
    const problem = createProblem({
      detail: "deployment has an active rollout",
      status: 409,
      typeSuffix: "release-conflict",
    });

    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.reason === "duplicate_release") {
    const problem = createProblem({
      detail: DUPLICATE_RELEASE_DETAIL,
      extensions: {
        latest_release: toLatestReleaseWire(result.latestRelease),
      },
      status: 409,
      typeSuffix: "duplicate-release",
    });

    return {
      body: problem,
      status: problem.status,
    };
  }

  // Only promote compares two apps.
  if (result.reason === "platform_mismatch") {
    const problem = createPlatformMismatchProblem(result, "promote");

    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.reason === "rollback_target_changed") {
    const problem = createProblem({ status: 409, typeSuffix: "rollback-target-changed",
      detail: "Rollback target changed. Preview again before confirming." });
    return { body: problem, status: problem.status };
  }
  const problem = createProblem({
    detail: result.noPreviousTarget ? "There is no previous published release for this binary version." : "rollback target content is already live",
    ...(result.noPreviousTarget && { extensions: { title: "No previous rollback target" } }),
    status: 409,
    typeSuffix: "rollback-no-op",
  });

  return {
    body: problem,
    status: problem.status,
  };
}

export function releasePatchAuditAction(
  input: ReleasePatchHandlerInput,
): string {
  if (input.status === "disabled") {
    return "release.disabled";
  }

  if (input.status === "published") {
    return "release.enabled";
  }

  return "release.updated";
}

export function problemForReleaseCreationFailure(
  result: Exclude<ReleaseCreationHandlerResult, { outcome: "created" }>,
): ProblemDetails | null {
  if (result.outcome === "not_found") {
    return createProblem({
      detail: "deployment was not found",
      extensions: {
        outcome: result.outcome,
        reason: result.reason,
      },
      status: 404,
      typeSuffix: "not-found",
    });
  }

  if (
    result.outcome === "conflict" &&
    result.reason === "active_release_job_exists"
  ) {
    return createProblem({
      detail: "deployment already has an active queued or running release job",
      extensions: {
        active_job: toActiveJobWire(result.activeJob),
      },
      status: 409,
      typeSuffix: "active-release-job",
    });
  }

  if (
    result.outcome === "conflict" &&
    result.reason === "active_rollout_exists"
  ) {
    return createProblem({
      detail: "deployment has an active rollout below 100 percent",
      status: 409,
      typeSuffix: "release-conflict",
    });
  }

  if (result.outcome === "conflict" && result.reason === "duplicate_release") {
    return createProblem({
      detail: DUPLICATE_RELEASE_DETAIL,
      status: 409,
      typeSuffix: "duplicate-release",
    });
  }

  if (
    result.outcome === "conflict" &&
    result.reason === "fingerprint_disagreement"
  ) {
    return createProblem({
      detail: fingerprintDisagreementDetail(result),
      extensions: {
        binary_version: result.binaryVersion,
        stored_fingerprint: result.storedFingerprint,
        stored_source: result.storedSource ?? null,
        stored_engine: result.storedEngine ?? null,
        release_fingerprint: result.releaseFingerprint,
        release_engine: result.releaseEngine ?? null,
        outcome: result.outcome,
        reason: result.reason,
      },
      status: 409,
      typeSuffix: "fingerprint-disagreement",
    });
  }

  if (result.outcome === "conflict" && result.reason === "platform_mismatch") {
    return createPlatformMismatchProblem(result, "request");
  }

  if (result.outcome === "invalid" && result.reason === "signature_required") {
    return signatureRequiredProblem("metadata.signature");
  }

  return null;
}

export function problemForReleasePreview(input: {
  deployAuthProblem?: ProblemDetails | null;
  fingerprint: string | null;
  fingerprintEngine: string | null;
  packageHash?: string | null;
  preview: ReleasePreviewResult;
  targetBinaryVersion: string | null;
}): ProblemDetails | null {
  const { preview } = input;
  if (preview.eligible && preview.canDeploy) {
    return null;
  }

  if (
    !preview.canDeploy &&
    preview.deployBlockerReason === "permission_denied"
  ) {
    return (
      input.deployAuthProblem ??
      createProblem({
        detail: "principal is not authorized for this resource",
        status: 403,
        typeSuffix: "forbidden",
      })
    );
  }

  const primaryBlocker = findPrimaryEligibilityBlocker(preview.checks);
  if (primaryBlocker?.code === "release_gate") {
    return createPromotionRequiredProblem({
      deploymentId: preview.deployment.id,
      deploymentName: preview.deployment.name,
    });
  }

  if (
    !preview.canDeploy &&
    preview.deployBlockerReason === "service_account_required"
  ) {
    return createServiceAccountRequiredProblem({
      deploymentId: preview.deployment.id,
      deploymentName: preview.deployment.name,
    });
  }

  if (primaryBlocker === null) {
    return null;
  }

  switch (primaryBlocker.code) {
    case "platform":
      if (primaryBlocker.appPlatform && primaryBlocker.requestPlatform) {
        return createPlatformMismatchProblem(
          {
            appPlatform: primaryBlocker.appPlatform,
            requestPlatform: primaryBlocker.requestPlatform,
          },
          "request",
        );
      }
      return null;
    case "active_rollout":
      return problemForReleaseCreationFailure({
        outcome: "conflict",
        reason: "active_rollout_exists",
      });
    case "signature":
      return problemForReleaseCreationFailure({
        outcome: "invalid",
        reason: "signature_required",
      });
    case "fingerprint":
      return problemForReleaseCreationFailure({
        binaryVersion:
          primaryBlocker.binaryVersion ?? input.targetBinaryVersion ?? "",
        outcome: "conflict",
        reason: "fingerprint_disagreement",
        releaseEngine: input.fingerprintEngine,
        releaseFingerprint: input.fingerprint ?? "",
        storedEngine: primaryBlocker.storedEngine ?? null,
        storedFingerprint: primaryBlocker.storedFingerprint ?? "",
        storedSource: primaryBlocker.storedSource ?? "registered",
      });
    case "duplicate_release":
      return problemForReleaseCreationFailure({
        latestRelease: {
          releaseId: (primaryBlocker.latestReleaseId ?? "") as ReleaseId,
          releaseLabel: primaryBlocker.latestReleaseLabel ?? "",
          targetPackageHash: input.packageHash ?? "",
        },
        outcome: "conflict",
        reason: "duplicate_release",
      });
    case "active_job":
      return null;
  }
}

function toLatestReleaseWire(latestRelease: {
  releaseId: string;
  releaseLabel: string;
  targetPackageHash: string;
}) {
  return {
    release_id: latestRelease.releaseId,
    release_label: latestRelease.releaseLabel,
    target_package_hash: latestRelease.targetPackageHash,
  };
}
