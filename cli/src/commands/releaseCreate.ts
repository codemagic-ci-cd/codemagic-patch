import { readPhasedStart } from "./resolveNames";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  artifactToReleaseForm,
  parseArtifact,
  previewRollout,
  type PreviewRollout,
  releaseFormFromParts,
  releaseFormPoliciesFromUploadPolicy,
  resolveUploadPolicy,
  type Artifact,
  type ReleaseFormPolicies,
} from "@codemagic/patch-shared";

import { resolveReleasePlatform } from "../appPlatform";
import type { ReleaseCreateCommand } from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { computePackageHashFromZipBuffer } from "../packageHash";
import { createProgress, type Progress } from "../progress";
import {
  readRsaPrivateKeyFile,
  signContentHashJwt,
  SIGNATURE_HASH_ALGORITHM,
} from "../signing";
import { writeLine } from "../output";
import { assertExplicitBinaryVersion } from "../targetBinaryVersion";
import {
  findLongNamePaths,
  findUnsupportedArchivePaths,
  formatLongNameWarning,
  formatUnsupportedPathsError,
} from "../tarLongPaths";
import {
  createZipFromDirectory,
  listArchiveFiles,
  listZipPayloadFiles,
  toPayloadPaths,
} from "../zip";
import {
  assertMutationConfirmable,
  enforceMutationSafety,
  isMutationConfirmable,
} from "./mutationSafety";
import {
  interactionContextFromCommand,
  type ReleaseExecutionContext,
} from "./releaseExecution";
import { type DryRunGateWarning } from "./releaseGatePreflight";
import {
  attachResultExitCode,
  isPreviewBlockedForDeploy,
  isServerCheckPreview,
  resolveDryRunServerCheck,
  runLiveReleasePreview,
  type ServerCheckResult,
} from "./releasePreview";
import { executeReleasePublication } from "./releasePublication";
import { resolveDeploymentTarget } from "./resolveNames";
import {
  buildApiUrl,
  ensureReadableFile,
  UsageError,
  type CommandDeps,
} from "./shared";

type SigningMetadata = {
  signature?: string;
  signatureHashAlgorithm?: string;
};

type ReleaseDryRunResult = {
  /**
   * `.cmpatch` uploads only: what the artifact holds, read from it. `bundleSize`
   * is the bundle inside the artifact, the bytes uploaded as the release;
   * `fileSize` is the `.cmpatch` file around it. `bundler` and `hermes` are the
   * build's provenance.
   */
  artifact?: {
    bundleSize: number;
    bundler: string;
    fileSize: number;
    hermes: boolean;
  };
  bundleGenerated?: true;
  bundlePath?: string;
  deploymentId: string;
  dryRun: true;
  fingerprint: string;
  platform?: "android" | "ios";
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
  sourcemapPath?: string;
  targetBinaryVersion: string;
  uploadSkipped: true;
  /** Artifact reports also carry the remaining settings from the descriptor and overrides. */
  uploadSettings: PreviewRollout & {
    disabled?: boolean;
    isMandatory?: boolean;
    releaseNotes?: string | null;
  };
  warnings?: DryRunGateWarning[];
};

export async function executeReleaseCreate(
  input: ReleaseCreateCommand,
  deps: CommandDeps,
  // release-react delegates here with its own progress tree already open on
  // stderr; reporting onto it (and leaving its lifecycle to the owner) is what
  // keeps one run from animating two spinners over one stream.
  sharedProgress?: Progress,
  executionContext: ReleaseExecutionContext = {
    mutationSafety: "required",
  },
): Promise<unknown> {
  if (input.artifactUpload === true) {
    return executeArtifactReleaseCreate(input, deps, executionContext);
  }

  let command = input;
  const interactionContext = interactionContextFromCommand(command);

  if (command.targetBinaryVersion === undefined) {
    throw new UsageError("Missing required flag --target-binary-version");
  }
  const targetBinaryVersion = command.targetBinaryVersion;
  assertExplicitBinaryVersion(targetBinaryVersion);

  const sourcemapPath =
    command.sourcemapPath === undefined
      ? undefined
      : await ensureReadableFile(deps, command.sourcemapPath, "sourcemap");
  const privateKey =
    command.privateKeyPath === undefined
      ? undefined
      : await readRsaPrivateKeyFile(deps, command.privateKeyPath);
  const privateKeyPem = privateKey?.pem;

  const tempRoot = await fs.mkdtemp(path.join(tmpdir(), "codemagic-patch-release-"));
  const zipPath = path.join(tempRoot, "bundle.zip");
  // Opened only after the mutation guard: a spinner animating over the
  // interactive confirm prompt would corrupt both. A borrowed tree is safe
  // here because its owner passes an already-satisfied execution context.
  const ownsProgress = sharedProgress === undefined;
  const progress =
    sharedProgress ??
    createProgress({
      label: "release create",
      stderr: deps.stderr,
    });

  try {
    // Validate the bundle path before any network work or the confirm prompt
    // so a typo fails instantly (and before "Missing --yes" can mask it).
    const bundlePath = await statBundlePath(deps, command.bundlePath);

    // Path limits and the long-name compat warning belong before the confirm
    // prompt: a publisher who sees the warning only as the upload starts has
    // no abort point left. Settled first: a borrowed tree (release react)
    // arrives with a step in flight, and the warning is a raw stderr line the
    // spinner's redraw would erase.
    progress.settle();
    await checkBundlePayloadPaths(deps, bundlePath.resolvedPath, bundlePath.stats);

    // Before the fingerprint: the app's platform can supply or refuse it.
    const target = await resolveReleasePlatform(
      {
        deployment: command.deployment,
        machineOutput: command.machineOutput === true,
        nonInteractive: interactionContext.mode !== "interactive" || command.yes === true,
        ...(command.platform !== undefined ? { platform: command.platform } : {}),
        ...(command.platformSource !== undefined
          ? { platformSource: command.platformSource }
          : {}),
        projectRoot: command.projectRoot,
        required: command.fingerprint === undefined,
        resolveOptions: {
          nonInteractive:
            interactionContext.mode !== "interactive" ||
            interactionContext.explicitYes ||
            executionContext.mutationSafety === "already-satisfied",
        },
        serverUrl: command.serverUrl,
        ...(command.token !== undefined ? { token: command.token } : {}),
      },
      deps,
    );
    command = {
      ...command,
      deployment: target.deployment,
      ...(target.platform !== undefined ? { platform: target.platform } : {}),
    };

    const { fingerprint, fingerprintEngine } = await resolveFingerprint(command, deps);
    const { deploymentId, gateSnapshot, phasedStart } = await resolveDeploymentTarget(
      command.deployment,
      command.serverUrl,
      command.token,
      deps,
      {
        nonInteractive:
          interactionContext.mode !== "interactive" ||
          interactionContext.explicitYes ||
          executionContext.mutationSafety === "already-satisfied",
      },
    );

    if (!command.dryRun && executionContext.resolveRollout !== undefined) {
      progress.settle();
      const rolloutPercentage = await executionContext.resolveRollout(
        String((phasedStart === undefined ? await readPhasedStart(deploymentId, command, deps) : phasedStart) ?? 100),
      );
      command = { ...command, rolloutPercentage };
    }

    const dryRunWarnings: DryRunGateWarning[] = [
      ...(executionContext.preflightWarnings ?? []),
    ];

    // Live release preview runs before archiving so blockers fail fast without
    // compressing the bundle, and interactive runs see preview details inside
    // their single confirmation prompt.
    let interactiveFingerprintApproved =
      executionContext.suppressFingerprintWarning === true;

    if (!command.dryRun && executionContext.skipServerPreview !== true) {
      const baseConfirmFields: Array<[string, string | undefined]> = [
        ["serverUrl", command.serverUrl],
        ["deploymentId", deploymentId],
        ["platform", command.platform],
        ["targetBinaryVersion", targetBinaryVersion],
        ["rollout", String(command.rolloutPercentage ?? phasedStart ?? "deployment default")],
        ["mandatory", String(command.isMandatory)],
        ["disabled", String(command.disabled)],
        ["fingerprint", fingerprint],
      ];

      if (
        executionContext.mutationSafety === "required" &&
        !isMutationConfirmable(deps, {
          dryRun: command.dryRun,
          nonInteractive: interactionContext.mode !== "interactive",
          yes: interactionContext.explicitYes,
        })
      ) {
        progress.settle();
        await enforceMutationSafety(deps, {
          commandName: "release create",
          dryRun: command.dryRun,
          fields: baseConfirmFields,
          nonInteractive: interactionContext.mode !== "interactive",
          yes: interactionContext.explicitYes,
        });
      }

      const livePreview = await runLiveReleasePreview({
        allowFingerprintMismatch: command.allowFingerprintMismatch === true,
        baseConfirmFields,
        commandName: "release create",
        deploymentId,
        deps,
        fingerprint,
        fingerprintEngine: fingerprintEngine ?? null,
        gateSnapshot,
        interaction: interactionContext,
        mutationSafety: executionContext.mutationSafety,
        noDuplicateReleaseError: command.noDuplicateReleaseError,
        onBeforePrompt: () => progress.settle(),
        onWarning: (message) => progress.warn(message),
        platform: command.platform ?? null,
        serverUrl: command.serverUrl,
        signed: privateKeyPem !== undefined,
        skipGatePreflight: executionContext.skipGatePreflight === true,
        targetBinaryVersion,
        ...(command.token !== undefined ? { token: command.token } : {}),
      });
      if (livePreview.approvedFingerprintMismatch) {
        command = { ...command, allowFingerprintMismatch: true };
      }
      if (livePreview.interactiveFingerprintApproved) {
        interactiveFingerprintApproved = true;
      }
    }

    // The path is a detail, not the step: from `release-react` it is an
    // internally generated temp directory that has no business in a CI log.
    progress.write("Archiving bundle...");
    progress.detail(command.bundlePath);
    const bundleArchivePath = await prepareBundleArchive(
      deps,
      command.bundlePath,
      zipPath,
      progress.warn,
    );

    if (command.dryRun) {
      const archiveBytes = await deps.readFile(bundleArchivePath);
      const packageHash = computePackageHashFromZipBuffer(archiveBytes);
      const dryRunCheck = await resolveDryRunServerCheck({
        allowFingerprintMismatch: command.allowFingerprintMismatch === true,
        deploymentId,
        deploymentSelectorHasId: command.deployment.deploymentId !== undefined,
        deps,
        existingServerCheck: executionContext.dryRunServerCheck,
        fingerprint,
        fingerprintEngine: fingerprintEngine ?? null,
        gateSnapshot,
        noDuplicateReleaseError: command.noDuplicateReleaseError,
        onWarning: (message) => progress.warn(message),
        packageHash,
        platform: command.platform ?? null,
        serverUrl: command.serverUrl,
        signed: privateKeyPem !== undefined,
        skipGatePreflight: executionContext.skipGatePreflight === true,
        suppressActiveJobWarning:
          executionContext.suppressActiveJobWarning === true,
        targetBinaryVersion,
        ...(command.token !== undefined ? { token: command.token } : {}),
      });
      const serverCheck = dryRunCheck.serverCheck;
      dryRunWarnings.push(...dryRunCheck.warnings);

      const dryRunResult = await buildDryRunResult(command, deps, {
        bundleArchivePath,
        deploymentId,
        fingerprint,
        privateKeyPem,
        serverCheck,
        sourcemapPath,
        targetBinaryVersion,
        warnings: dryRunWarnings,
      });
      const blocked =
        (isServerCheckPreview(serverCheck) &&
          isPreviewBlockedForDeploy(serverCheck)) ||
        dryRunWarnings.length > 0;
      return blocked ? attachResultExitCode(dryRunResult, 1) : dryRunResult;
    }

    progress.write("Uploading release");
    return await uploadReleaseArchive(
      command,
      deps,
      {
        bundleArchivePath,
        deploymentId,
        fingerprint,
        ...(fingerprintEngine !== undefined ? { fingerprintEngine } : {}),
        privateKeyPem,
        sourcemapPath,
        ...(interactiveFingerprintApproved
          ? { suppressFingerprintWarning: true }
          : {}),
        targetBinaryVersion,
      },
      progress,
    );
  } catch (error) {
    // Marks the step in flight as failed; the finally below is then a no-op,
    // so the tree is still closed exactly once on every path. A borrowed tree
    // is left alone — its owner closes it, and closes it exactly once.
    if (ownsProgress) {
      progress.fail();
    }
    throw error;
  } finally {
    if (ownsProgress) {
      progress.stop();
    }
    await fs.rm(tempRoot, { force: true, recursive: true });
  }
}

/**
 * Upload an existing `.cmpatch` artifact. Build identity comes from the descriptor;
 * the bundle (and its signature) are forwarded verbatim — never re-zipped or
 * re-signed — so the server sees the exact bytes the build produced. Flags supply
 * only the deployment target and any policy overrides.
 */
async function executeArtifactReleaseCreate(
  command: ReleaseCreateCommand,
  deps: CommandDeps,
  executionContext: ReleaseExecutionContext,
): Promise<unknown> {
  const interactionContext = interactionContextFromCommand(command);
  const artifactPath = await ensureReadableFile(
    deps,
    command.bundlePath,
    "artifact",
  );
  const bytes = await deps.readFile(artifactPath);

  let artifact: Artifact;
  try {
    artifact = parseArtifact(bytes);
  } catch (error) {
    throw new UsageError(
      `failed to read .cmpatch artifact ${artifactPath}${formatErrorSuffix(error)}`,
    );
  }
  const { descriptor } = artifact;

  // Fail fast on a corrupted artifact before we touch the network: the bundle the
  // server will hash must match what the descriptor (and any signature) committed to.
  const recomputedHash = computePackageHashFromZipBuffer(artifact.bundleZip);
  if (recomputedHash !== descriptor.packageHash) {
    throw new UsageError(
      `.cmpatch artifact failed its integrity check: the bundle hashes to ${recomputedHash}, ` +
        `but its descriptor records ${descriptor.packageHash}. The artifact may be corrupted.`,
    );
  }

  assertExplicitBinaryVersion(descriptor.targetBinaryVersion);

  // The integrity check above already parsed the bundle ZIP, so the entry
  // listing here cannot fail — and the artifact path must apply the same path
  // limits and long-name warning as the directory/ZIP paths do.
  const artifactPayloadPaths = listZipPayloadFiles(artifact.bundleZip);
  assertInstallableArchivePaths(artifactPayloadPaths);
  warnAboutLongNamePaths(deps, artifactPayloadPaths);

  if (executionContext.mutationSafety === "required") {
    assertMutationConfirmable(deps, {
      commandName: "release create",
      dryRun: command.dryRun,
      nonInteractive: interactionContext.mode !== "interactive",
      yes: interactionContext.explicitYes,
    });
  }

  const target = await resolveReleasePlatform(
    {
      deployment: command.deployment,
      machineOutput: command.machineOutput === true,
      nonInteractive: true,
      platform: descriptor.platform,
      platformSource: "artifact",
      projectRoot: command.projectRoot,
      required: false,
      resolveOptions: {
        nonInteractive: command.nonInteractive === true || command.yes === true,
      },
      serverUrl: command.serverUrl,
      ...(command.token !== undefined ? { token: command.token } : {}),
    },
    deps,
  );
  const { deploymentId, gateSnapshot, phasedStart } = await resolveDeploymentTarget(
    target.deployment,
    command.serverUrl,
    command.token,
    deps,
    { nonInteractive: command.nonInteractive === true || command.yes === true },
  );
  const dryRunWarnings: DryRunGateWarning[] = [
    ...(executionContext.preflightWarnings ?? []),
  ];
  let policyOverrides = command.policyOverrides ?? {};
  const firstStep = policyOverrides.rolloutPercentage === undefined && phasedStart === undefined && !command.dryRun
    ? await readPhasedStart(deploymentId, command, deps)
    : phasedStart;
  if (!command.dryRun && executionContext.resolveRollout !== undefined) {
    const rolloutPercentage = await executionContext.resolveRollout(
      String(firstStep ?? descriptor.defaults.rolloutPercentage),
    );
    policyOverrides = { ...policyOverrides, rolloutPercentage };
  }
  const policy = resolveUploadPolicy(
    { ...descriptor.defaults, rolloutPercentage: firstStep ?? descriptor.defaults.rolloutPercentage },
    policyOverrides,
  );
  let allowFingerprintMismatch = command.allowFingerprintMismatch === true;
  const { uploadSettings, safetyPolicy } = releaseFormPoliciesFromUploadPolicy(
    policy,
    allowFingerprintMismatch ? "allow" : "block",
  );

  const warnToStderr = (message: string): void => {
    if (deps.stderr !== undefined) {
      writeLine(deps.stderr, `Warning: ${message}`);
    }
  };

  if (command.dryRun) {
    const dryRunCheck = await resolveDryRunServerCheck({
      allowFingerprintMismatch,
      deploymentId,
      deploymentSelectorHasId: command.deployment.deploymentId !== undefined,
      deps,
      fingerprint: descriptor.fingerprint,
      fingerprintEngine: descriptor.fingerprintEngine ?? null,
      gateSnapshot,
      noDuplicateReleaseError: safetyPolicy.duplicateRelease === "allow",
      onWarning: warnToStderr,
      packageHash: descriptor.packageHash,
      platform: descriptor.platform,
      serverUrl: command.serverUrl,
      signed: descriptor.signature !== undefined,
      skipGatePreflight: executionContext.skipGatePreflight === true,
      targetBinaryVersion: descriptor.targetBinaryVersion,
      ...(command.token !== undefined ? { token: command.token } : {}),
    });
    const serverCheck = dryRunCheck.serverCheck;
    dryRunWarnings.push(...dryRunCheck.warnings);

    const dryRunResult = buildArtifactDryRunResult(
      command,
      artifact,
      bytes.length,
      deploymentId,
      {
        safetyPolicy,
        serverCheck,
        uploadSettings,
        warnings: dryRunWarnings,
      },
    );
    const blocked =
      (isServerCheckPreview(serverCheck) &&
        isPreviewBlockedForDeploy(serverCheck)) ||
      dryRunWarnings.length > 0;
    return blocked ? attachResultExitCode(dryRunResult, 1) : dryRunResult;
  }

  const baseArtifactFields: Array<[string, string | undefined]> = [
    ["serverUrl", command.serverUrl],
    ["deploymentId", deploymentId],
    ["platform", descriptor.platform],
    ["targetBinaryVersion", descriptor.targetBinaryVersion],
    ["rollout", String(policy.rolloutPercentage)],
    ["mandatory", String(policy.isMandatory)],
    ["disabled", String(policy.disabled)],
    ["fingerprint", descriptor.fingerprint],
  ];

  const livePreview = await runLiveReleasePreview({
    allowFingerprintMismatch,
    baseConfirmFields: baseArtifactFields,
    commandName: "release create",
    deploymentId,
    deps,
    fingerprint: descriptor.fingerprint,
    fingerprintEngine: descriptor.fingerprintEngine ?? null,
    gateSnapshot,
    interaction: interactionContext,
    mutationSafety: executionContext.mutationSafety,
    noDuplicateReleaseError: safetyPolicy.duplicateRelease === "allow",
    onWarning: warnToStderr,
    packageHash: descriptor.packageHash,
    platform: descriptor.platform,
    serverUrl: command.serverUrl,
    signed: descriptor.signature !== undefined,
    skipGatePreflight: executionContext.skipGatePreflight === true,
    targetBinaryVersion: descriptor.targetBinaryVersion,
    ...(command.token !== undefined ? { token: command.token } : {}),
  });
  allowFingerprintMismatch = livePreview.approvedFingerprintMismatch;

  // Opened only after the mutation guard: a spinner animating over the
  // interactive confirm prompt would corrupt both.
  const progress = createProgress({
    label: "release create",
    stderr: deps.stderr,
  });

  try {
    progress.write("Uploading release");
    return await executeReleasePublication(deps, {
      allowFingerprintMismatch,
      duplicateRelease: safetyPolicy.duplicateRelease,
      interaction: interactionContext,
      onPrompt: progress.settle,
      onRetry: () => progress.write("Retrying approved release"),
      ...(livePreview.interactiveFingerprintApproved
        ? { suppressFingerprintWarning: true }
        : {}),
      target: {
        deploymentId,
        serverUrl: command.serverUrl,
        targetBinaryVersion: descriptor.targetBinaryVersion,
        ...(command.token !== undefined ? { token: command.token } : {}),
      },
      upload: async ({ idempotencyKey, safetyPolicy: attemptSafetyPolicy }) => {
        return authenticatedRequest(deps, {
          init: {
            body: artifactToReleaseForm(
              artifact,
              firstStep && policyOverrides.rolloutPercentage === undefined ? { ...uploadSettings, rolloutPercentage: undefined } : uploadSettings,
              attemptSafetyPolicy,
            ),
            headers: {
              "idempotency-key": idempotencyKey,
            },
            method: "POST",
          },
          serverUrl: command.serverUrl,
          token: command.token,
          url: buildApiUrl(
            command.serverUrl,
            `/v1/deployments/${encodeURIComponent(deploymentId)}/releases`,
          ),
        });
      },
    });
  } catch (error) {
    progress.fail();
    throw error;
  } finally {
    progress.stop();
  }
}

function buildArtifactDryRunResult(
  command: ReleaseCreateCommand,
  artifact: Artifact,
  fileSize: number,
  deploymentId: string,
  policies: ReleaseFormPolicies & {
    serverCheck?: ServerCheckResult;
    warnings?: DryRunGateWarning[];
  },
): ReleaseDryRunResult {
  const { descriptor } = artifact;
  const { safetyPolicy, serverCheck, uploadSettings, warnings } = policies;
  return {
    artifact: {
      bundleSize: artifact.bundleZip.byteLength,
      bundler: descriptor.provenance.bundler,
      fileSize,
      hermes: descriptor.provenance.hermes,
    },
    bundlePath: path.resolve(command.bundlePath),
    deploymentId,
    dryRun: true,
    fingerprint: descriptor.fingerprint,
    platform: descriptor.platform,
    publicationSafety: safetyPolicy,
    ...(serverCheck !== undefined ? { serverCheck } : {}),
    serverUrl: command.serverUrl,
    signing:
      descriptor.signature === undefined
        ? { enabled: false }
        : {
            enabled: true,
            ...(descriptor.signatureHashAlgorithm !== undefined
              ? { hashAlgorithm: descriptor.signatureHashAlgorithm }
              : {}),
          },
    ...(descriptor.sourcemapFile !== undefined
      ? { sourcemapPath: descriptor.sourcemapFile }
      : {}),
    targetBinaryVersion: descriptor.targetBinaryVersion,
    uploadSettings: {
      disabled: uploadSettings.disabled,
      isMandatory: uploadSettings.isMandatory,
      releaseNotes: uploadSettings.releaseNotes ?? null,
      ...previewRollout(
        serverCheck,
        command.policyOverrides?.rolloutPercentage,
        descriptor.defaults.rolloutPercentage,
      ),
    },
    uploadSkipped: true,
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
  };
}

async function buildDryRunResult(
  command: ReleaseCreateCommand,
  deps: CommandDeps,
  input: {
    bundleArchivePath: string;
    deploymentId: string;
    fingerprint: string;
    privateKeyPem?: Buffer;
    serverCheck?: ServerCheckResult;
    sourcemapPath?: string;
    targetBinaryVersion: string;
    warnings?: DryRunGateWarning[];
  },
): Promise<ReleaseDryRunResult> {
  const signingMetadata: SigningMetadata =
    input.privateKeyPem === undefined
      ? {}
      : await buildSigningMetadata(
          deps,
          input.bundleArchivePath,
          input.privateKeyPem,
        );
  const dryRunBundlePath = command.dryRunBundleGenerated
    ? command.dryRunBundlePath
    : command.dryRunBundlePath ?? path.resolve(command.bundlePath);

  return {
    ...(command.dryRunBundleGenerated ? { bundleGenerated: true } : {}),
    ...(dryRunBundlePath !== undefined ? { bundlePath: dryRunBundlePath } : {}),
    deploymentId: input.deploymentId,
    dryRun: true,
    fingerprint: input.fingerprint,
    ...(command.platform !== undefined ? { platform: command.platform } : {}),
    publicationSafety: releaseDryRunSafety(command),
    uploadSettings: previewRollout(input.serverCheck, command.rolloutPercentage),
    ...(input.serverCheck !== undefined ? { serverCheck: input.serverCheck } : {}),
    serverUrl: command.serverUrl,
    signing:
      signingMetadata.signatureHashAlgorithm === undefined
        ? { enabled: false }
        : {
            enabled: true,
            hashAlgorithm: signingMetadata.signatureHashAlgorithm,
          },
    ...(input.sourcemapPath !== undefined
      ? { sourcemapPath: input.sourcemapPath }
      : {}),
    targetBinaryVersion: input.targetBinaryVersion,
    uploadSkipped: true,
    ...(input.warnings && input.warnings.length > 0
      ? { warnings: input.warnings }
      : {}),
  };
}

// On the directory/ZIP path the command flags are the effective policy, so the
// shared derivation over them reports exactly what upload sends.
function releaseDryRunSafety(
  command: ReleaseCreateCommand,
): ReleaseDryRunResult["publicationSafety"] {
  return releaseFormPoliciesFromUploadPolicy(
    {
      rolloutPercentage: command.rolloutPercentage,
      isMandatory: command.isMandatory,
      disabled: command.disabled,
      noDuplicateReleaseError: command.noDuplicateReleaseError,
    },
    command.allowFingerprintMismatch === true ? "allow" : "block",
  ).safetyPolicy;
}

async function resolveFingerprint(
  command: ReleaseCreateCommand,
  deps: CommandDeps,
): Promise<{ fingerprint: string; fingerprintEngine?: string }> {
  if (command.fingerprint !== undefined) {
    return {
      fingerprint: command.fingerprint,
      ...(command.fingerprintEngine !== undefined
        ? { fingerprintEngine: command.fingerprintEngine }
        : {}),
    };
  }

  if (command.platform === undefined) {
    throw new UsageError("Missing required flag --platform");
  }

  const details = await deps.computeFingerprintDetails({
    platform: command.platform,
    projectRoot: command.projectRoot,
  });
  return {
    fingerprint: details.fingerprint,
    ...(typeof details.engine === "string" && details.engine.length > 0
      ? { fingerprintEngine: details.engine }
      : {}),
  };
}

// Cheap existence check shared by the pre-guard validation (bad inputs must
// fail before any network resolution or confirm prompt) and the archive build.
async function statBundlePath(
  deps: CommandDeps,
  inputPath: string,
): Promise<{
  resolvedPath: string;
  stats: Awaited<ReturnType<CommandDeps["stat"]>>;
}> {
  const resolvedPath = path.resolve(inputPath);

  try {
    return { resolvedPath, stats: await deps.stat(resolvedPath) };
  } catch (error) {
    throw new UsageError(
      `bundle path was not found: ${resolvedPath}${formatErrorSuffix(error)}`,
    );
  }
}

async function prepareBundleArchive(
  deps: CommandDeps,
  inputPath: string,
  zipPath: string,
  // The archive spinner is in flight here, so the warning must go through the
  // progress reporter rather than a raw stderr write.
  warn: Progress["warn"],
): Promise<string> {
  const { resolvedPath, stats } = await statBundlePath(deps, inputPath);

  if (stats.isDirectory()) {
    const files = await listArchiveFiles(resolvedPath);
    if (!files.some(isJsBundleFile)) {
      warn(
        `no recognizable JS bundle (e.g. index.android.bundle, main.jsbundle, *.hbc) found in ${resolvedPath}; uploading anyway.`,
      );
    }
    await createZipFromDirectory(resolvedPath, zipPath);
    return zipPath;
  }

  if (stats.isFile()) {
    return resolvedPath;
  }

  throw new UsageError(
    `bundle path is neither a file nor a directory: ${resolvedPath}`,
  );
}

// Payload paths decide two things before the confirm prompt: whether any path
// is unusable on device (hard error) and whether the release needs a newer SDK
// (warning). Both need the same listing, so it runs regardless of stderr.
async function checkBundlePayloadPaths(
  deps: CommandDeps,
  resolvedPath: string,
  stats: Awaited<ReturnType<CommandDeps["stat"]>>,
): Promise<void> {
  const files = stats.isDirectory()
    ? toPayloadPaths(await listArchiveFiles(resolvedPath))
    : stats.isFile()
      ? await listZipEntryFiles(deps, resolvedPath)
      : [];

  if (stats.isDirectory() && files.length === 0) {
    throw new UsageError(`bundle directory contains no files: ${resolvedPath}`);
  }

  assertInstallableArchivePaths(files);
  warnAboutLongNamePaths(deps, files);
}

// A path past the filesystem or validator limits produces a release no device
// can extract, so it must fail here rather than in the release job.
function assertInstallableArchivePaths(files: string[]): void {
  const unsupported = findUnsupportedArchivePaths(files);
  if (unsupported.length > 0) {
    throw new UsageError(formatUnsupportedPathsError(unsupported));
  }
}

// Best-effort file listing of a prebuilt ZIP; an unreadable archive is left
// for the server to diagnose. deps.readFile returns a Buffer, which fflate
// accepts directly — wrapping it would copy the whole archive.
async function listZipEntryFiles(
  deps: CommandDeps,
  zipFilePath: string,
): Promise<string[]> {
  try {
    return listZipPayloadFiles(await deps.readFile(zipFilePath));
  } catch {
    return [];
  }
}

function warnAboutLongNamePaths(deps: CommandDeps, files: string[]): void {
  if (deps.stderr === undefined) {
    return;
  }

  const longNamePaths = findLongNamePaths(files);
  if (longNamePaths.length === 0) {
    return;
  }

  writeLine(deps.stderr, formatLongNameWarning(longNamePaths));
}

function isJsBundleFile(archivePath: string): boolean {
  const name = archivePath.split("/").pop() ?? archivePath;
  return (
    name.endsWith(".bundle") ||
    name.endsWith(".jsbundle") ||
    name.endsWith(".hbc")
  );
}

async function uploadReleaseArchive(
  command: ReleaseCreateCommand,
  deps: CommandDeps,
  input: {
    bundleArchivePath: string;
    deploymentId: string;
    fingerprint: string;
    fingerprintEngine?: string;
    privateKeyPem?: Buffer;
    sourcemapPath?: string;
    suppressFingerprintWarning?: boolean;
    targetBinaryVersion: string;
  },
  progress: Progress,
): Promise<unknown> {
  const signingMetadata: SigningMetadata =
    input.privateKeyPem === undefined
      ? {}
      : await buildSigningMetadata(
          deps,
          input.bundleArchivePath,
          input.privateKeyPem,
        );
  const bundleZip = await deps.readFile(input.bundleArchivePath);
  const sourcemap =
    input.sourcemapPath === undefined
      ? undefined
      : await deps.readFile(input.sourcemapPath);

  const { uploadSettings, safetyPolicy } = releaseFormPoliciesFromUploadPolicy(
    {
      rolloutPercentage: command.rolloutPercentage,
      isMandatory: command.isMandatory,
      disabled: command.disabled,
      noDuplicateReleaseError: command.noDuplicateReleaseError,
      releaseNotes: command.releaseNotes,
    },
    command.allowFingerprintMismatch === true ? "allow" : "block",
  );
  const interactionContext = interactionContextFromCommand(command);

  return executeReleasePublication(deps, {
    allowFingerprintMismatch: command.allowFingerprintMismatch === true,
    duplicateRelease: safetyPolicy.duplicateRelease,
    interaction: interactionContext,
    onPrompt: progress.settle,
    onRetry: () => progress.write("Retrying approved release"),
    ...(input.suppressFingerprintWarning === true
      ? { suppressFingerprintWarning: true }
      : {}),
    target: {
      deploymentId: input.deploymentId,
      serverUrl: command.serverUrl,
      targetBinaryVersion: input.targetBinaryVersion,
      ...(command.token !== undefined ? { token: command.token } : {}),
    },
    upload: async ({ idempotencyKey, safetyPolicy: attemptSafetyPolicy }) => {
      const body = releaseFormFromParts(
        {
          fingerprint: input.fingerprint,
          ...(input.fingerprintEngine !== undefined
            ? { fingerprintEngine: input.fingerprintEngine }
            : {}),
          ...(command.platform !== undefined ? { platform: command.platform } : {}),
          targetBinaryVersion: input.targetBinaryVersion,
          signature: signingMetadata.signature,
          signatureHashAlgorithm: signingMetadata.signatureHashAlgorithm,
          bundleZip,
          bundleFile: path.basename(input.bundleArchivePath),
          sourcemap,
          sourcemapFile:
            input.sourcemapPath === undefined
              ? undefined
              : path.basename(input.sourcemapPath),
        },
        uploadSettings,
        attemptSafetyPolicy,
      );

      return authenticatedRequest(deps, {
        init: {
          body,
          headers: {
            "idempotency-key": idempotencyKey,
          },
          method: "POST",
        },
        serverUrl: command.serverUrl,
        token: command.token,
        url: buildApiUrl(
          command.serverUrl,
          `/v1/deployments/${encodeURIComponent(input.deploymentId)}/releases`,
        ),
      });
    },
  });
}

async function buildSigningMetadata(
  deps: CommandDeps,
  zipPath: string,
  privateKeyPem: Buffer,
): Promise<{ signature: string; signatureHashAlgorithm: string }> {
  const zipBuffer = await deps.readFile(zipPath);
  const contentHash = computePackageHashFromZipBuffer(zipBuffer);

  return {
    signature: signContentHashJwt({
      contentHash,
      privateKeyPem,
    }),
    signatureHashAlgorithm: SIGNATURE_HASH_ALGORITHM,
  };
}

function formatErrorSuffix(error: unknown): string {
  if (!(error instanceof Error) || error.message.length === 0) {
    return "";
  }

  return ` (${error.message})`;
}
