import type { ReleaseSafetyPolicy } from "@codemagic/patch-shared";

import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord } from "../output";
import { getProblemTypeSuffix, HttpProblemError } from "../problem-details";
import { EMBEDDED_BUNDLE_PATCH_SDK } from "./binary";
import {
  buildApiUrl,
  canPromptOnStderr,
  type CommandDeps,
  DeclinedError,
} from "./shared";
import type { InteractionContext } from "./releaseExecution";

type PublicationApproval = "fingerprint-mismatch";

export type ReleasePublicationAttempt = {
  idempotencyKey: string;
  safetyPolicy: ReleaseSafetyPolicy;
};

/** Where the created release went, for the embedded bundle hint. */
export type ReleasePublicationTarget = {
  deploymentId: string;
  serverUrl: string;
  targetBinaryVersion: string;
  token?: string;
};

export type ReleasePublicationInput = {
  allowFingerprintMismatch: boolean;
  duplicateRelease: ReleaseSafetyPolicy["duplicateRelease"];
  interaction: InteractionContext;
  /**
   * True when the user already approved a fingerprint mismatch interactively
   * during pre-upload release preview, so the upload response should omit the
   * redundant `fingerprint-disagreement` warning.
   */
  suppressFingerprintWarning?: boolean;
  target: ReleasePublicationTarget;
  onPrompt?: () => void;
  onRetry?: () => void;
  upload: (attempt: ReleasePublicationAttempt) => Promise<unknown>;
};

export type FingerprintConflict = {
  binaryVersion: string;
  releaseEngine: string | null;
  releaseFingerprint: string;
  storedEngine: string | null;
  storedFingerprint: string;
  storedSource: string | null;
};

export async function executeReleasePublication(
  deps: CommandDeps,
  input: ReleasePublicationInput,
): Promise<unknown> {
  const approvals = new Set<PublicationApproval>();

  for (;;) {
    const fingerprintMismatch =
      input.allowFingerprintMismatch || approvals.has("fingerprint-mismatch")
        ? "allow"
        : "block";

    try {
      const result = await input.upload({
        idempotencyKey: deps.randomUUID(),
        safetyPolicy: {
          duplicateRelease: input.duplicateRelease,
          fingerprintMismatch,
        },
      });
      return await withEmbeddedBundleHint(
        deps,
        approvals.has("fingerprint-mismatch") ||
          input.suppressFingerprintWarning === true
          ? withoutApprovedFingerprintWarning(result)
          : result,
        input.target,
      );
    } catch (error) {
      if (!(error instanceof HttpProblemError)) {
        throw error;
      }

      const type = getProblemTypeSuffix(error.problem.type);
      if (type === "duplicate-release") {
        throw withPublicationHint(
          error,
          approvals.has("fingerprint-mismatch")
            ? "The fingerprint mismatch was approved, but the retry found a duplicate release. Re-run with both --allow-fingerprint-mismatch and --no-duplicate-release-error after verifying both conditions."
            : "Re-run with --no-duplicate-release-error after verifying that accepting the duplicate is intended.",
        );
      }

      if (type !== "fingerprint-disagreement" || fingerprintMismatch === "allow") {
        throw error;
      }

      // The hint applies to every blocked fingerprint disagreement; the prompt
      // additionally needs the complete evidence fields to show.
      const conflict = readFingerprintConflict(error);
      if (
        conflict === null ||
        input.interaction.explicitYes ||
        input.interaction.machineOutput ||
        input.interaction.mode !== "interactive" ||
        !canPromptOnStderr(deps, false) ||
        deps.confirm === undefined
      ) {
        throw withPublicationHint(
          error,
          buildFingerprintDisagreementHint(conflict),
        );
      }

      input.onPrompt?.();
      const confirmed = await deps.confirm({
        initial: false,
        message: [
          ...formatFingerprintConflictLines(conflict),
          "Publish this release anyway?",
        ].join("\n"),
      });
      if (!confirmed) {
        throw new DeclinedError(
          "Aborted: the fingerprint mismatch was not approved.",
        );
      }

      approvals.add("fingerprint-mismatch");
      input.onRetry?.();
    }
  }
}

export function formatFingerprintConflictLines(
  conflict: FingerprintConflict,
): string[] {
  const installedMeta = [conflict.storedSource, conflict.storedEngine]
    .filter((part): part is string => part !== null)
    .join(", ");
  const releaseMeta = conflict.releaseEngine;
  const engineNote =
    conflict.storedEngine !== null &&
    conflict.releaseEngine !== null &&
    conflict.storedEngine !== conflict.releaseEngine
      ? [
          `Note: the stored (${conflict.storedEngine}) and release (${conflict.releaseEngine}) fingerprints were computed by different engines; the native code may be unchanged.`,
        ]
      : [];
  return [
    `The release fingerprint does not match the installed fingerprint for ${conflict.binaryVersion}.`,
    `Installed: ${conflict.storedFingerprint}${installedMeta.length > 0 ? ` (${installedMeta})` : ""}`,
    `Release: ${conflict.releaseFingerprint}${releaseMeta !== null ? ` (${releaseMeta})` : ""}`,
    ...engineNote,
  ];
}

export function readFingerprintConflict(
  error: HttpProblemError,
): FingerprintConflict | null {
  if (
    typeof error.problem.binary_version !== "string" ||
    typeof error.problem.stored_fingerprint !== "string" ||
    typeof error.problem.release_fingerprint !== "string"
  ) {
    return null;
  }

  return {
    binaryVersion: error.problem.binary_version,
    releaseEngine:
      typeof error.problem.release_engine === "string" &&
      error.problem.release_engine.length > 0
        ? error.problem.release_engine
        : null,
    releaseFingerprint: error.problem.release_fingerprint,
    storedEngine:
      typeof error.problem.stored_engine === "string" &&
      error.problem.stored_engine.length > 0
        ? error.problem.stored_engine
        : null,
    storedFingerprint: error.problem.stored_fingerprint,
    storedSource:
      typeof error.problem.stored_source === "string" &&
      error.problem.stored_source.length > 0
        ? error.problem.stored_source
        : null,
  };
}

export function buildFingerprintDisagreementHint(
  conflict: FingerprintConflict | null,
): string {
  const parts: string[] = [];
  if (
    conflict !== null &&
    conflict.storedEngine !== null &&
    conflict.releaseEngine !== null &&
    conflict.storedEngine !== conflict.releaseEngine
  ) {
    parts.push(
      `The stored (${conflict.storedEngine}) and release (${conflict.releaseEngine}) fingerprints were computed by different engines; the native code may be unchanged.`,
    );
  }
  parts.push(
    "If the stored fingerprint is wrong, register the built store artifact with `cmpatch binary register --artifact <path>` (add `--force` to replace a registered value).",
  );
  parts.push(
    "Otherwise, re-run with --allow-fingerprint-mismatch after verifying the installed and release fingerprints.",
  );
  return parts.join(" ");
}

function withPublicationHint(
  error: HttpProblemError,
  hint: string,
): HttpProblemError {
  return new HttpProblemError(
    { ...error.problem, hint },
    error.responseStatus,
    error.serverUrl,
  );
}

/** The release is already created, so the lookup for the hint gets a short wait. */
const EMBEDDED_BUNDLE_HINT_TIMEOUT_MS = 10_000;

/**
 * Adds `embedded_bundle_not_registered` when the target version has no
 * registered store build. The release already exists, so a lookup that
 * fails, or a server that does not register embedded bundles, adds nothing.
 */
async function withEmbeddedBundleHint(
  deps: CommandDeps,
  result: unknown,
  target: ReleasePublicationTarget,
): Promise<unknown> {
  if (!isRecord(result)) {
    return result;
  }

  let answer: unknown;
  try {
    answer = await authenticatedRequest(deps, {
      init: { method: "GET", signal: AbortSignal.timeout(EMBEDDED_BUNDLE_HINT_TIMEOUT_MS) },
      serverUrl: target.serverUrl,
      ...(target.token !== undefined ? { token: target.token } : {}),
      url: buildApiUrl(
        target.serverUrl,
        `/v1/deployments/${encodeURIComponent(target.deploymentId)}/binary-versions`,
      ),
    });
  } catch {
    return result;
  }
  const missing = missingEmbeddedBundle(answer, target.targetBinaryVersion);
  if (missing === null) {
    return result;
  }

  return {
    ...result,
    warnings: [
      ...(Array.isArray(result.warnings) ? result.warnings : []),
      {
        code: "embedded_bundle_not_registered",
        detail: `Binary version ${target.targetBinaryVersion} has no registered ${missing === "registration" ? "store build" : "embedded bundle"}, so devices on it download their first update as a full bundle. If its store build was made with ${EMBEDDED_BUNDLE_PATCH_SDK}, register it with \`cmpatch binary register --artifact <path>\` to make that update a patch.`,
      },
    ],
  };
}

/**
 * What the target version lacks, or null: also for an answer it cannot read, and
 * for rows without the embedded keys (a server before them).
 */
function missingEmbeddedBundle(
  answer: unknown,
  binaryVersion: string,
): "bundle" | "registration" | null {
  if (!isRecord(answer) || !Array.isArray(answer.binary_versions)) {
    return null;
  }
  const rows = answer.binary_versions.filter(isRecord);
  if (rows.some((row) => !("embedded_package_hash" in row))) {
    return null;
  }
  const row = rows.find((entry) => entry.binary_version === binaryVersion);
  if (row === undefined || row.source !== "registered") {
    return "registration";
  }
  if (typeof row.embedded_package_hash === "string") {
    return null;
  }
  // A registered artifact without a bundle has none to give; a registration
  // from the project or from flags can still be followed by the artifact.
  return row.version_source === "artifact" ? null : "bundle";
}

function withoutApprovedFingerprintWarning(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result.warnings)) {
    return result;
  }

  return {
    ...result,
    warnings: result.warnings.filter(
      (warning) =>
        !isRecord(warning) || warning.code !== "fingerprint-disagreement",
    ),
  };
}
