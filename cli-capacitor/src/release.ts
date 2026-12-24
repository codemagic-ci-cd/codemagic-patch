import {
  formatPreviewRollout,
  previewRollout,
  type PreviewRollout,
  releaseFormFromParts,
  releaseFormPoliciesFromUploadPolicy,
} from "@codemagic/patch-shared";

import { resolveServerUrl } from "./api";
import {
  assertCanAuthenticate,
  authenticatedRequest,
  hasCredentials,
  type ApiTarget,
} from "./authenticatedRequest";
import { assertExplicitBinaryVersion } from "./binaryVersion";
import { CLI_NAME } from "./branding";
import { inspectBundle, readBundleZip } from "./bundle";
import type { CommandOutput } from "./command";
import { EMBEDDED_BUNDLE_PATCH_SDK } from "./commands/binary";
import type { CliDeps } from "./deps";
import { MissingFlagError } from "./errors";
import { binaryVersionFingerprint } from "./fingerprint";
import { enforceMutationSafety } from "./mutation";
import { formatBytes, isRecord, writeLine, type OutputFormat } from "./output";
import { getProblemTypeSuffix, HttpProblemError, type ProblemDetails } from "./problem-details";
import { releaseActionOutput } from "./releaseOutput";
import {
  buildHttpProblemFromReleasePreview,
  formatActiveJobWarning,
  isPreviewBlockedForDeploy,
  isServerCheckPreview,
  requestReleasePreviewOptional,
  type ServerCheckResult,
} from "./releasePreview";
import {
  extractDeploymentGateSnapshot,
  resolveDeploymentTarget,
  type DeploymentGateSnapshot,
  type DeploymentSelector,
} from "./resolveNames";
import { withServerProblemHint } from "./serverProblemHints";
import {
  readRsaPrivateKeyFile,
  signContentHashJwt,
  SIGNATURE_HASH_ALGORITHM,
} from "./signing";

export interface ReleaseCommand {
  bundlePath: string;
  deployment: DeploymentSelector;
  disabled: boolean;
  dryRun: boolean;
  format: OutputFormat;
  mandatory: boolean;
  noDuplicateReleaseError: boolean;
  nonInteractive?: boolean;
  privateKeyPath?: string;
  releaseNotes?: string;
  rolloutPercentage?: number;
  serverUrl?: string;
  targetBinaryVersion: string;
  token?: string;
  yes: boolean;
}

// The keys `cmpatch release create --dry-run` reports are kept under the same
// names, so a script reading one CLI's dry run reads the other's.
type ReleaseDryRunResult = {
  bundlePath: string;
  deploymentId: string;
  dryRun: true;
  fileCount: number;
  fingerprint: string;
  packageHash: string;
  publicationSafety: {
    duplicateRelease: "allow" | "block";
    fingerprintMismatch: "allow" | "block";
  };
  serverCheck?: ServerCheckResult;
  serverUrl: string;
  signing: {
    enabled: boolean;
    hashAlgorithm?: string;
  };
  targetBinaryVersion: string;
  uploadSettings: PreviewRollout & {
    disabled: boolean;
    isMandatory: boolean;
    /** Absent when the release gets no notes; the command never passes null. */
    releaseNotes?: string | null;
  };
  uploadSkipped: true;
  warnings?: Array<{
    code: "promotion-required" | "service-account-required";
    detail: string;
    hint?: string;
  }>;
  zipBytes: number;
};

export async function executeRelease(
  command: ReleaseCommand,
  deps: CliDeps,
): Promise<CommandOutput> {
  // Local inputs first, cheapest first: a typo must fail before the network is
  // touched, and before "Missing --yes" can mask it.
  assertExplicitBinaryVersion(command.targetBinaryVersion);
  const serverUrl = resolveServerUrl(command.serverUrl, deps.env);
  const bundle = await inspectBundle(command.bundlePath);
  const privateKeyPem =
    command.privateKeyPath === undefined
      ? undefined
      : await readRsaPrivateKeyFile(command.privateKeyPath);

  // A dry run aimed at a deployment id without credentials stays offline (no
  // network call); when credentials are available, it runs server release-preview.
  const apiTarget: ApiTarget = {
    serverUrl,
    ...(command.token !== undefined ? { token: command.token } : {}),
  };
  let target: ApiTarget | null = null;
  let deploymentId: string;
  let gateSnapshot: DeploymentGateSnapshot | null = null;
  if ("deploymentId" in command.deployment) {
    deploymentId = command.deployment.deploymentId;
    if (!command.dryRun) {
      await assertCanAuthenticate(deps, apiTarget);
      target = apiTarget;
    } else if (await hasCredentials(deps, apiTarget)) {
      target = apiTarget;
    }
  } else {
    await assertCanAuthenticate(deps, apiTarget);
    target = apiTarget;
    const resolved = await resolveDeploymentTarget(deps, target, command.deployment);
    deploymentId = resolved.deploymentId;
    gateSnapshot = resolved.gateSnapshot;
  }

  // Asked interactively after local validation, auth, and deployment resolution
  // so invalid bundles or missing sign-in fail before prompting for rollout
  // (R4 ordering; this means local inspection re-runs on retry, which is fast).
  if (command.rolloutPercentage === undefined && !command.dryRun && deps.prompt !== undefined) {
    await requestRollout(deps, apiTarget, deploymentId);
  }
  const { rolloutPercentage } = command;

  // Asked before the archive is built: a declined confirmation (or a missing
  // --yes) should not cost a full compression pass.
  await enforceMutationSafety(deps, {
    commandName: "release create",
    dryRun: command.dryRun,
    fields: [
      ["serverUrl", serverUrl],
      ["deploymentId", deploymentId],
      ["targetBinaryVersion", command.targetBinaryVersion],
      ["bundle", `${bundle.resolvedPath} (${bundle.payloadPaths.length} files)`],
      ["rollout", String(rolloutPercentage ?? "deployment default")],
      ["mandatory", String(command.mandatory)],
      ["disabled", String(command.disabled)],
      ["signed", String(privateKeyPem !== undefined)],
    ],
    format: command.format,
    nonInteractive: command.nonInteractive === true,
    yes: command.yes,
  });

  // Live runs preview before archiving so blockers fail fast before spending
  // compression time; older servers fall back to client-side gate preflight,
  // and transient 5xx/network errors degrade to a warning so upload can proceed.
  if (!command.dryRun && target !== null) {
    const previewAttempt = await requestReleasePreviewOptional(deps, target, {
      degradeOnTransientError: true,
      deploymentId,
      noDuplicateReleaseError: command.noDuplicateReleaseError,
      signed: privateKeyPem !== undefined,
      targetBinaryVersion: command.targetBinaryVersion,
    });
    if (previewAttempt.kind === "ok") {
      const { preview } = previewAttempt;
      const activeJobWarning = formatActiveJobWarning(preview);
      if (activeJobWarning !== null) {
        writeLine(deps.stderr, `Warning: ${activeJobWarning}`);
      }
      if (isPreviewBlockedForDeploy(preview)) {
        throw buildHttpProblemFromReleasePreview(preview, serverUrl);
      }
    } else {
      await checkReleaseGatePreflight(deps, target, {
        command,
        deployment: gateSnapshot,
        deploymentId,
        fetchDeploymentById: previewAttempt.kind === "unsupported",
      });
      if (previewAttempt.kind === "degraded") {
        writeLine(
          deps.stderr,
          `Warning: pre-upload release preview failed (${previewAttempt.message}); continuing with upload.`,
        );
      }
    }
  }

  reportProgress(command, deps, `Archiving ${bundle.resolvedPath}`);
  const { packageHash, zipBytes: bundleZip } = await readBundleZip(bundle);
  const signature =
    privateKeyPem === undefined
      ? undefined
      : signContentHashJwt({ contentHash: packageHash, privateKeyPem });

  const fingerprint = binaryVersionFingerprint(command.targetBinaryVersion);
  // "allow", never "block": blocking asks the server to refuse a release whose
  // fingerprint differs from the one on record, and the value above is not a
  // fingerprint of anything (see fingerprint.ts). A deployment that was released
  // to with `cmpatch` before therefore gets a warning, not a refusal.
  const { uploadSettings, safetyPolicy } = releaseFormPoliciesFromUploadPolicy(
    {
      disabled: command.disabled,
      isMandatory: command.mandatory,
      noDuplicateReleaseError: command.noDuplicateReleaseError,
      releaseNotes: command.releaseNotes,
      rolloutPercentage,
    },
    "allow",
  );

  if (command.dryRun || target === null) {
    let serverCheck: ServerCheckResult;
    let dryRunGateWarnings: NonNullable<ReleaseDryRunResult["warnings"]> = [];

    if (target === null) {
      serverCheck = {
        reason: "no_credentials",
        status: "skipped",
      };
    } else {
      const previewAttempt = await requestReleasePreviewOptional(deps, target, {
        deploymentId,
        noDuplicateReleaseError: command.noDuplicateReleaseError,
        packageHash,
        signed: signature !== undefined,
        targetBinaryVersion: command.targetBinaryVersion,
      });
      if (previewAttempt.kind === "ok") {
        serverCheck = previewAttempt.preview;
        const activeJobWarning = formatActiveJobWarning(previewAttempt.preview);
        if (activeJobWarning !== null) {
          writeLine(deps.stderr, `Warning: ${activeJobWarning}`);
        }
      } else {
        serverCheck = {
          reason: "unsupported_server",
          status: "skipped",
        };
        dryRunGateWarnings = await checkReleaseGatePreflight(deps, target, {
          command,
          deployment: gateSnapshot,
          deploymentId,
          fetchDeploymentById: true,
        });
      }
    }

    const blocked =
      (isServerCheckPreview(serverCheck) &&
        isPreviewBlockedForDeploy(serverCheck)) ||
      dryRunGateWarnings.length > 0;

    return dryRunOutput(
      {
        bundlePath: bundle.resolvedPath,
        deploymentId,
        dryRun: true,
        fileCount: bundle.payloadPaths.length,
        fingerprint,
        packageHash,
        publicationSafety: safetyPolicy,
        serverCheck,
        serverUrl,
        signing:
          signature === undefined
            ? { enabled: false }
            : { enabled: true, hashAlgorithm: SIGNATURE_HASH_ALGORITHM },
        targetBinaryVersion: command.targetBinaryVersion,
        uploadSettings: {
          disabled: uploadSettings.disabled,
          isMandatory: uploadSettings.isMandatory,
          ...(uploadSettings.releaseNotes !== undefined
            ? { releaseNotes: uploadSettings.releaseNotes }
            : {}),
          ...previewRollout(serverCheck, rolloutPercentage),
        },
        uploadSkipped: true,
        ...(dryRunGateWarnings.length > 0 ? { warnings: dryRunGateWarnings } : {}),
        zipBytes: bundleZip.byteLength,
      },
      blocked,
    );
  }

  reportProgress(
    command,
    deps,
    `Uploading release (${formatBytes(bundleZip.byteLength)})`,
  );
  const uploaded = await uploadRelease(
    deps,
    target,
    deploymentId,
    releaseFormFromParts(
      {
        bundleZip,
        fingerprint,
        signature,
        signatureHashAlgorithm:
          signature === undefined ? undefined : SIGNATURE_HASH_ALGORITHM,
        targetBinaryVersion: command.targetBinaryVersion,
      },
      uploadSettings,
      safetyPolicy,
    ),
  );
  const result = await withEmbeddedBundleHint(
    deps,
    target,
    deploymentId,
    command.targetBinaryVersion,
    uploaded,
  );

  return releaseActionOutput(
    result,
    ({ id, label }) =>
      `Uploaded release ${label} (${id}) to deployment ${deploymentId} for binary version ${command.targetBinaryVersion}.`,
    ({ id }) => [
      `package hash: ${packageHash}`,
      // Accepted is not yet served: the server builds the release in the job above.
      `next:         \`${CLI_NAME} release inspect --release-id ${id} --wait\` reports when it is published`,
    ],
    rolloutPercentage === undefined,
  );
}

async function uploadRelease(
  deps: CliDeps,
  target: ApiTarget,
  deploymentId: string,
  body: FormData,
): Promise<unknown> {
  try {
    // One key for the whole call: http.ts retries a transient failure with the
    // same request, and the key is what makes the server replay the stored
    // response instead of creating the release twice.
    return await authenticatedRequest(
      deps,
      target,
      `/v1/deployments/${encodeURIComponent(deploymentId)}/releases`,
      {
        body,
        headers: { "idempotency-key": deps.randomUUID() },
        method: "POST",
      },
    );
  } catch (error) {
    if (!(error instanceof HttpProblemError)) {
      throw error;
    }

    // A refused duplicate says what is wrong but not what to do about it. (The other
    // refusal with a flag to name, an unsigned upload, gets its hint in serverProblemHints.ts.)
    throw getProblemTypeSuffix(error.problem.type) === "duplicate-release"
      ? new HttpProblemError(
          {
            ...error.problem,
            hint: "Re-run with --no-duplicate-release-error after verifying that accepting the duplicate is intended.",
          },
          error.responseStatus,
          error.serverUrl,
        )
      : error;
  }
}

/** The release is already created, so the lookup for the hint gets a short wait. */
const EMBEDDED_BUNDLE_HINT_TIMEOUT_MS = 10_000;

/**
 * Adds `embedded_bundle_not_registered` when the target version has no
 * registered embedded bundle. The release already exists, so a lookup that
 * fails, or a server that does not register embedded bundles, adds nothing.
 */
async function withEmbeddedBundleHint(
  deps: CliDeps,
  target: ApiTarget,
  deploymentId: string,
  binaryVersion: string,
  result: unknown,
): Promise<unknown> {
  if (!isRecord(result)) {
    return result;
  }

  let answer: unknown;
  try {
    answer = await authenticatedRequest(
      deps,
      target,
      `/v1/deployments/${encodeURIComponent(deploymentId)}/binary-versions`,
      { method: "GET", signal: AbortSignal.timeout(EMBEDDED_BUNDLE_HINT_TIMEOUT_MS) },
    );
  } catch {
    return result;
  }
  if (!lacksRegisteredEmbeddedBundle(answer, binaryVersion)) {
    return result;
  }

  return {
    ...result,
    warnings: [
      ...(Array.isArray(result.warnings) ? result.warnings : []),
      {
        code: "embedded_bundle_not_registered",
        detail: `Binary version ${binaryVersion} has no registered store build, so devices on it download their first update as a full bundle. If its store build was made with ${EMBEDDED_BUNDLE_PATCH_SDK}, register it with \`${CLI_NAME} binary register --artifact <path>\` to make that update a patch.`,
      },
    ],
  };
}

/** False for an answer it cannot read, and for rows without the embedded keys (a server before them). */
function lacksRegisteredEmbeddedBundle(answer: unknown, binaryVersion: string): boolean {
  if (!isRecord(answer) || !Array.isArray(answer.binary_versions)) {
    return false;
  }
  const rows = answer.binary_versions.filter(isRecord);
  if (rows.some((row) => !("embedded_package_hash" in row))) {
    return false;
  }
  const row = rows.find((entry) => entry.binary_version === binaryVersion);
  return (
    row === undefined ||
    row.source !== "registered" ||
    typeof row.embedded_package_hash !== "string"
  );
}

function reportProgress(
  command: ReleaseCommand,
  deps: CliDeps,
  message: string,
): void {
  if (command.format === "text") {
    writeLine(deps.stderr, message);
  }
}

function dryRunOutput(
  result: ReleaseDryRunResult,
  blocked: boolean,
): CommandOutput {
  const { serverCheck, warnings, ...recordFields } = result;
  const serverCheckSummary = isServerCheckPreview(serverCheck)
    ? !serverCheck.can_deploy
      ? `blocked (${serverCheck.deploy_blocker_reason ?? "cannot deploy"})`
      : serverCheck.eligible
        ? `eligible (${serverCheck.summary_reason})`
        : `blocked (${serverCheck.summary_reason})`
    : serverCheck !== undefined
      ? `skipped (${serverCheck.reason})`
      : undefined;
  const { rolloutPercentage, rolloutSource, ...settings } = result.uploadSettings;
  const displayRecord = {
    ...recordFields,
    uploadSettings: {
      ...settings,
      rolloutPercentage: formatPreviewRollout({ rolloutPercentage, rolloutSource }),
    },
    ...(serverCheckSummary !== undefined
      ? { serverCheckStatus: serverCheckSummary }
      : {}),
    ...(warnings && warnings.length > 0
      ? { warning: warnings.map((warning) => warning.detail).join(" | ") }
      : {}),
  };

  return {
    ...(blocked ? { exitCode: 1 } : {}),
    fields: [
      ["server", "serverUrl"],
      ["deployment id", "deploymentId"],
      ["target binary version", "targetBinaryVersion"],
      ["bundle", "bundlePath"],
      ["files", "fileCount"],
      ["zipped bytes", "zipBytes"],
      ["package hash", "packageHash"],
      ["rollout", "uploadSettings.rolloutPercentage"],
      ["mandatory", "uploadSettings.isMandatory"],
      ["disabled", "uploadSettings.disabled"],
      ["release notes", "uploadSettings.releaseNotes"],
      ["signed", "signing.enabled"],
      ["signature algorithm", "signing.hashAlgorithm"],
      ["duplicate release", "publicationSafety.duplicateRelease"],
      // Not a fingerprint of anything — see fingerprint.ts. Shown because it is sent.
      ["fingerprint field", "fingerprint"],
      ["fingerprint mismatch", "publicationSafety.fingerprintMismatch"],
      ["server check", "serverCheckStatus"],
      ["dry run", "dryRun"],
      ["upload skipped", "uploadSkipped"],
      ["warning", "warning"],
    ],
    json: result,
    kind: "record",
    record: displayRecord,
    title: blocked
      ? "Dry run blocked — nothing was uploaded."
      : "Dry run — nothing was uploaded.",
  };
}

async function checkReleaseGatePreflight(
  deps: CliDeps,
  target: ApiTarget,
  input: {
    command: ReleaseCommand;
    deployment: DeploymentGateSnapshot | null;
    deploymentId: string;
    fetchDeploymentById?: boolean;
  },
): Promise<NonNullable<ReleaseDryRunResult["warnings"]>> {
  const snapshot =
    input.deployment ??
    (input.fetchDeploymentById === true
      ? await loadDeploymentGateSnapshotBestEffort(deps, target, input.deploymentId)
      : null);
  if (snapshot === null) {
    return [];
  }

  if (snapshot.requirePromotion === true) {
    const label = snapshot.name ? `deployment "${snapshot.name}"` : "this deployment";
    return handlePreflightViolation(
      {
        deployment_id: snapshot.id,
        ...(snapshot.name !== undefined ? { deployment_name: snapshot.name } : {}),
        detail: `${label} requires promotion; publish to another deployment first and promote it here`,
        reason: "promotion_required",
        status: 403,
        title: "Promotion required",
        type: "https://codemagic.io/patch/errors/promotion-required",
      },
      "promotion-required",
      input.command,
      deps,
      target.serverUrl,
    );
  }

  if (snapshot.requireServiceAccount === true && snapshot.teamId !== undefined) {
    const ownerTeamId = await loadCallerOwnerTeamIdBestEffort(deps, target);
    if (ownerTeamId.known && ownerTeamId.value !== snapshot.teamId) {
      const label = snapshot.name ? `deployment "${snapshot.name}"` : "this deployment";
      return handlePreflightViolation(
        {
          deployment_id: snapshot.id,
          ...(snapshot.name !== undefined ? { deployment_name: snapshot.name } : {}),
          detail: `${label} only accepts releases from a team service account; personal sessions and personal API tokens are refused`,
          reason: "service_account_required",
          status: 403,
          title: "Service account required",
          type: "https://codemagic.io/patch/errors/service-account-required",
        },
        "service-account-required",
        input.command,
        deps,
        target.serverUrl,
      );
    }
  }

  return [];
}

function handlePreflightViolation(
  problem: ProblemDetails,
  code: "promotion-required" | "service-account-required",
  command: ReleaseCommand,
  deps: CliDeps,
  serverUrl: string,
): NonNullable<ReleaseDryRunResult["warnings"]> {
  if (!command.dryRun) {
    throw new HttpProblemError(problem, 403, serverUrl);
  }

  const enriched = withServerProblemHint(problem);
  const hint = typeof enriched.hint === "string" ? enriched.hint : undefined;
  const rawDetail = (problem.detail ?? code).replace(/\.$/, "");
  const baseDetail = `A live upload would be refused: ${rawDetail}.`;
  const detail = hint ? `${baseDetail} ${hint}` : baseDetail;
  reportProgress(command, deps, `Warning: ${detail}`);

  return [
    {
      code,
      detail,
      ...(hint !== undefined ? { hint } : {}),
    },
  ];
}

async function loadDeploymentGateSnapshotBestEffort(
  deps: CliDeps,
  target: ApiTarget,
  deploymentId: string,
): Promise<DeploymentGateSnapshot | null> {
  try {
    const response = await authenticatedRequest(
      deps,
      target,
      `/v1/deployments/${encodeURIComponent(deploymentId)}`,
      { method: "GET" },
    );
    if (!isRecord(response)) {
      return null;
    }
    return extractDeploymentGateSnapshot(response.deployment);
  } catch (error) {
    if (error instanceof HttpProblemError) {
      const suffix = getProblemTypeSuffix(error.problem.type);
      if (
        error.responseStatus === 401 ||
        suffix === "authentication-required" ||
        suffix === "account-disabled"
      ) {
        throw error;
      }
    }
    return null;
  }
}

async function loadCallerOwnerTeamIdBestEffort(
  deps: CliDeps,
  target: ApiTarget,
): Promise<{ known: false } | { known: true; value: string | null }> {
  try {
    const response = await authenticatedRequest(deps, target, "/v1/users/me", {
      method: "GET",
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
    if (error instanceof HttpProblemError) {
      const suffix = getProblemTypeSuffix(error.problem.type);
      if (
        error.responseStatus === 401 ||
        suffix === "authentication-required" ||
        suffix === "account-disabled"
      ) {
        throw error;
      }
    }
    return { known: false };
  }
}

export async function requestRollout(deps: CliDeps, target: ApiTarget, deploymentId: string): Promise<never> {
  const result = await authenticatedRequest(deps, target, "/v1/deployments/" + encodeURIComponent(deploymentId), { method: "GET" });
  const policy = isRecord(result) && isRecord(result.deployment) ? result.deployment.phased_rollout : null;
  const rolloutDefault = isRecord(policy) && policy.enabled && Array.isArray(policy.steps) ? Number(policy.steps[0]) : 100;
  throw new MissingFlagError("rollout-percentage", "Missing required flag --rollout-percentage", { rolloutDefault });
}
