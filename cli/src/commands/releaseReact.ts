import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path, { resolve } from "node:path";

import { serializeArtifact } from "@codemagic/patch-shared";

import { resolveReleasePlatform } from "../appPlatform";
import { buildArtifactFromBundleDir } from "../artifactBuild";
import {
  findLongNamePaths,
  findUnsupportedArchivePaths,
  formatLongNameWarning,
  formatUnsupportedPathsError,
} from "../tarLongPaths";
import { listZipPayloadFiles } from "../zip";
import {
  fetchDeploymentDelivery,
  fetchEmbeddedBaseline,
  hasStrippedDebugInfo,
  isHermesBytecode,
  resolveBaseBytecode,
  stageBaseBytecode,
  type DeploymentDelivery,
  type EmbeddedBaseline,
} from "../baseBytecode";
import type {
  BundleCommand,
  ReactBuildOptions,
  ReleaseCreateCommand,
  ReleaseReactCommand,
} from "../commandTypes";
import { readSdkDeliveryConfig } from "../sdkConfig";
import { readRsaPrivateKeyFile } from "../signing";
import type { WritableStream } from "../output";
import { createProgress, type Progress } from "../progress";
import {
  assertExplicitBinaryVersion,
  resolveTargetBinaryVersion,
} from "../targetBinaryVersion";
import {
  detectProjectBundler,
  formatBundlerName,
  resolveNativeProjectContext,
  type NativeProjectContext,
} from "../projectAnalysis";
import { assertMutationConfirmable } from "./mutationSafety";
import { executeReleaseCreate } from "./releaseCreate";
import { interactionContextFromCommand } from "./releaseExecution";
import { type DryRunGateWarning } from "./releaseGatePreflight";
import {
  attachResultExitCode,
  formatActiveJobWarning,
  isPreviewBlockedForDeploy,
  isServerCheckPreview,
  resolveDryRunServerCheck,
  runLiveReleasePreview,
  type ServerCheckResult,
} from "./releasePreview";
import { formatDeploymentSelector, resolveDeployment } from "./resolveNames";
import {
  ensureReadableDirectory,
  ensureReadableFile,
  type CommandDeps,
  UsageError,
  ValidationError,
} from "./shared";

type ReleaseReactDeps = CommandDeps & {
  stderr?: WritableStream;
};

type ReleaseReactProgress = Pick<Progress, "warn" | "write">;

const PLATFORM_BUNDLE_FILENAMES: Record<
  ReactBuildOptions["platform"],
  string
> = {
  android: "index.android.bundle",
  ios: "main.jsbundle",
};

// hermesc flag that compiles against a previous build's bytecode, preserving its
// layout so the server's binary diff stays small (facebook/hermes#208). Wired
// behind a constant so the exact spelling can be confirmed against the bundled
// hermesc (`hermesc -help`) during the benchmark.
const HERMES_BASE_BYTECODE_FLAG = "-base-bytecode";

const HERMES_OPTIMIZATION_FLAGS = new Set(["-O", "-O4", "-Og", "-O0"]);

type ReleaseReactContext = {
  bundler: ReleaseReactBundlerContext;
  command: ReactBuildOptions;
  nativeProject: NativeProjectContext;
  projectRoot: string;
};

type ExpoConfigVersion = {
  sourcePath: string;
  version: string;
};

type ReleaseReactBundlerContext =
  | {
      kind: "metro";
    }
  | {
      expoCommand: ResolvedExpoCommand;
      kind: "expo";
      publicConfig: ExpoPublicConfig;
    };

type BundlePlan = {
  args: string[];
  command: string;
  commandName: string;
  cwd: string;
  outputLabel: string;
  postSteps: BundlePostStep[];
};

// Loads the embedded bundle registered for the target version, once per run.
type EmbeddedBaselineSource = () => Promise<EmbeddedBaseline>;

type DeploymentDeliverySource = () => Promise<DeploymentDelivery>;

type BundlePostStep = {
  baseBytecodePath?: string;
  bundlePath: string;
  command: ReactBuildOptions;
  kind: "hermes-compile";
  optimize?: boolean;
  projectRoot: string;
  sourcemapPath?: string;
  // -output-source-map moves the debug information out of the bytecode; the
  // map is deleted unless --sourcemap-output asked for one.
  stripDebugInfo?: boolean;
};

type BytecodeDecision = {
  enabled: boolean;
};

type ExpoPublicConfig = {
  sourcePath: string;
  value: unknown;
};

type ResolvedExpoCommand = {
  argsPrefix: string[];
  canResolveEntryFileLocally: boolean;
  command: string;
};

export async function executeReleaseReact(
  command: ReleaseReactCommand,
  deps: ReleaseReactDeps,
  // `cmpatch demo` (and anything else that already has a tree open) reports
  // onto it so one run does not animate two spinners. Lifecycle stays with
  // the owner, matching `executeReleaseCreate`.
  sharedProgress?: Progress,
): Promise<unknown> {
  const ownsProgress = sharedProgress === undefined;
  const progress =
    sharedProgress ??
    createProgress({ label: "release-react", stderr: deps.stderr });

  try {
    return await runReleaseReact(command, deps, progress);
  } catch (error) {
    if (ownsProgress) {
      progress.fail();
    }
    throw error;
  } finally {
    if (ownsProgress) {
      progress.stop();
    }
  }
}

async function runReleaseReact(
  input: ReleaseReactCommand,
  deps: ReleaseReactDeps,
  progress: Progress,
): Promise<unknown> {
  // Checked before the app lookup, so a bad version or signing key fails with no request.
  if (input.targetBinaryVersion !== undefined) {
    assertExplicitBinaryVersion(input.targetBinaryVersion);
  }
  if (input.privateKeyPath !== undefined) {
    await readRsaPrivateKeyFile(deps, input.privateKeyPath);
  }
  // Before anything is built: the app's platform can supply or refuse it.
  const target = await resolveReleasePlatform(
    {
      deployment: input.deployment,
      machineOutput: input.machineOutput === true,
      nonInteractive: input.nonInteractive === true || input.yes === true,
      ...(input.platform !== undefined ? { platform: input.platform } : {}),
      ...(input.platformSource !== undefined
        ? { platformSource: input.platformSource }
        : {}),
      projectRoot: input.projectRoot,
      required: true,
      // As the deployment lookup below: a team is never asked for here.
      resolveOptions: { nonInteractive: true },
      serverUrl: input.serverUrl,
      ...(input.token !== undefined ? { token: input.token } : {}),
    },
    deps,
  );
  const command = {
    ...input,
    deployment: target.deployment,
    platform: target.platform!,
  };
  progress.write("Resolving project and bundler configuration...");
  const context = await resolveReleaseReactContext(command, deps);
  const { projectRoot } = context;
  progress.write("Resolving target binary version...");
  const targetBinaryVersion = await resolveReleaseReactTargetBinaryVersion(
    deps,
    context,
  );
  // Validate before the expensive bundle build so a wildcard/range version
  // fails fast instead of after the user pays the full build cost.
  assertExplicitBinaryVersion(targetBinaryVersion);
  progress.write("Computing native fingerprint...");
  const fingerprintDetails = await deps.computeFingerprintDetails({
    platform: command.platform,
    projectRoot,
  });
  const fingerprint = fingerprintDetails.fingerprint;
  const fingerprintEngine =
    typeof fingerprintDetails.engine === "string" &&
    fingerprintDetails.engine.length > 0
      ? fingerprintDetails.engine
      : undefined;

  const isNonInteractive = command.nonInteractive === true;

  // Fail fast on missing --yes before touching the network or bundling.
  progress.settle();
  assertMutationConfirmable(deps, {
    commandName: "release-react",
    dryRun: command.dryRun,
    nonInteractive: isNonInteractive,
    yes: command.yes === true,
  });

  const deployment = await resolveDeployment(
    command.deployment,
    command.serverUrl,
    command.token,
    deps,
    { nonInteractive: true },
  );
  const deploymentId = deployment.id;

  const baseConfirmFields: Array<[string, string | undefined]> = [
    ["serverUrl", command.serverUrl],
    ["deployment", formatDeploymentSelector(command.deployment)],
    ["platform", command.platform],
    ["targetBinaryVersion", targetBinaryVersion],
    ["rollout", String(command.rolloutPercentage)],
    ["mandatory", String(command.isMandatory)],
    ["disabled", String(command.disabled)],
    ["fingerprint", fingerprint],
  ];

  let approvedFingerprintMismatch = command.allowFingerprintMismatch === true;
  let interactiveFingerprintApproved = false;
  let dryRunServerCheck: ServerCheckResult | undefined;
  let preflightWarnings: DryRunGateWarning[] = [];
  let warnedActiveJob = false;

  if (command.dryRun) {
    const dryRunCheck = await resolveDryRunServerCheck({
      allowFingerprintMismatch: approvedFingerprintMismatch,
      deploymentId,
      deploymentSelectorHasId: command.deployment.deploymentId !== undefined,
      deps,
      fingerprint,
      fingerprintEngine: fingerprintEngine ?? null,
      gateSnapshot: deployment.gateSnapshot,
      noDuplicateReleaseError: command.noDuplicateReleaseError,
      onWarning: (message) => progress.warn(message),
      platform: command.platform,
      serverUrl: command.serverUrl,
      signed: command.privateKeyPath !== undefined,
      targetBinaryVersion,
      ...(command.token !== undefined ? { token: command.token } : {}),
    });
    preflightWarnings = dryRunCheck.warnings;
    warnedActiveJob =
      isServerCheckPreview(dryRunCheck.serverCheck) &&
      formatActiveJobWarning(dryRunCheck.serverCheck) !== null;

    if (
      isServerCheckPreview(dryRunCheck.serverCheck) &&
      isPreviewBlockedForDeploy(dryRunCheck.serverCheck)
    ) {
      return attachResultExitCode(
        {
          deploymentId,
          dryRun: true as const,
          fingerprint,
          platform: command.platform,
          publicationSafety: {
            duplicateRelease: command.noDuplicateReleaseError
              ? ("allow" as const)
              : ("block" as const),
            fingerprintMismatch: approvedFingerprintMismatch
              ? ("allow" as const)
              : ("block" as const),
          },
          serverCheck: dryRunCheck.serverCheck,
          serverUrl: command.serverUrl,
          signing: {
            enabled: command.privateKeyPath !== undefined,
          },
          targetBinaryVersion,
          uploadSkipped: true as const,
        },
        1,
      );
    }

    if (!isServerCheckPreview(dryRunCheck.serverCheck)) {
      dryRunServerCheck = dryRunCheck.serverCheck;
    }
  } else {
    const livePreview = await runLiveReleasePreview({
      allowFingerprintMismatch: approvedFingerprintMismatch,
      baseConfirmFields,
      commandName: "release-react",
      deploymentId,
      deps,
      fingerprint,
      fingerprintEngine: fingerprintEngine ?? null,
      gateSnapshot: deployment.gateSnapshot,
      interaction: interactionContextFromCommand(command),
      mutationSafety: "required",
      noDuplicateReleaseError: command.noDuplicateReleaseError,
      onBeforePrompt: () => progress.settle(),
      onWarning: (message) => progress.warn(message),
      platform: command.platform,
      serverUrl: command.serverUrl,
      signed: command.privateKeyPath !== undefined,
      targetBinaryVersion,
      ...(command.token !== undefined ? { token: command.token } : {}),
    });
    approvedFingerprintMismatch = livePreview.approvedFingerprintMismatch;
    interactiveFingerprintApproved = livePreview.interactiveFingerprintApproved;
  }
  const delivery: DeploymentDeliverySource = () =>
    fetchDeploymentDelivery(deps, {
      deploymentKey: deployment.deploymentKey,
      serverUrl: command.serverUrl,
      ...(command.token !== undefined ? { token: command.token } : {}),
    });
  const baseline = memoize(() =>
    fetchEmbeddedBaseline(deps, {
      binaryVersion: targetBinaryVersion,
      deploymentId,
      platform: command.platform,
      serverUrl: command.serverUrl,
      ...(command.token !== undefined ? { token: command.token } : {}),
    }).catch(
      (error: unknown): EmbeddedBaseline => ({
        kind: "none",
        reason: error instanceof Error ? error.message : "unexpected error",
      }),
    ),
  );

  const tempRoot = await fs.mkdtemp(
    path.join(tmpdir(), "codemagic-patch-release-react-"),
  );

  try {
    const { payloadRoot, sourcemapPath } = await bundleReactIntoPayload(
      context,
      deps,
      progress,
      tempRoot,
      targetBinaryVersion,
      baseline,
      delivery,
    );

    const releaseCreateCommand: ReleaseCreateCommand = {
      ...(approvedFingerprintMismatch
        ? { allowFingerprintMismatch: true }
        : {}),
      ...(command.machineOutput === true ? { machineOutput: true } : {}),
      bundlePath: payloadRoot,
      deployment: { deploymentId },
      disabled: command.disabled,
      ...(command.dryRun ? { dryRunBundleGenerated: true } : {}),
      dryRun: command.dryRun,
      fingerprint,
      ...(fingerprintEngine !== undefined ? { fingerprintEngine } : {}),
      isMandatory: command.isMandatory,
      kind: "release-create",
      ...(command.nonInteractive === true ? { nonInteractive: true } : {}),
      noDuplicateReleaseError: command.noDuplicateReleaseError,
      platform: command.platform,
      privateKeyPath: command.privateKeyPath,
      projectRoot,
      releaseNotes: command.releaseNotes,
      rolloutPercentage: command.rolloutPercentage,
      serverUrl: command.serverUrl,
      sourcemapPath,
      targetBinaryVersion,
      token: command.token,
      // Preserve only an actual user-supplied --yes. Internal delegation is
      // represented separately by the execution context below.
      ...(command.yes === true ? { yes: true } : {}),
    };

    progress.write(
      command.dryRun
        ? "Packaging release for dry run..."
        : "Packaging and uploading release...",
    );
    // The delegated command reports its steps on this same progress tree; a
    // second tree would animate two spinners over one stream.
    const result = await executeReleaseCreate(releaseCreateCommand, deps, progress, {
      ...(dryRunServerCheck !== undefined ? { dryRunServerCheck } : {}),
      mutationSafety: "already-satisfied",
      ...(preflightWarnings.length > 0
        ? { preflightWarnings }
        : {}),
      skipGatePreflight: true,
      skipServerPreview: true,
      ...(warnedActiveJob ? { suppressActiveJobWarning: true } : {}),
      ...(interactiveFingerprintApproved
        ? { suppressFingerprintWarning: true }
        : {}),
    });
    progress.write(command.dryRun ? "Dry run complete." : "Release uploaded.");

    return result;
  } finally {
    await fs.rm(tempRoot, { force: true, recursive: true });
  }
}

/**
 * Build a self-describing `.cmpatch` artifact — the `bundle` command. Reuses the
 * same bundling pipeline as `release-react`, then packages the payload into an
 * artifact and writes it to disk instead of uploading. It talks to no
 * control-plane API and needs no credentials; with base-bytecode default-on it
 * does make one best-effort, unauthenticated fetch to the public delivery origin
 * (skippable with `--base-bytecode off`), degrading quietly when offline.
 */
export async function executeBundle(
  command: BundleCommand,
  deps: ReleaseReactDeps,
): Promise<unknown> {
  const progress = createProgress({ label: "bundle", stderr: deps.stderr });

  try {
    return await runBundle(command, deps, progress);
  } catch (error) {
    // Marks the step in flight as failed; the finally below is then a no-op,
    // so the tree is still closed exactly once on every path.
    progress.fail();
    throw error;
  } finally {
    progress.stop();
  }
}

async function runBundle(
  command: BundleCommand,
  deps: ReleaseReactDeps,
  progress: ReleaseReactProgress,
): Promise<unknown> {
  if (command.privateKeyPath !== undefined) {
    await readRsaPrivateKeyFile(deps, command.privateKeyPath);
  }
  progress.write("Resolving project and bundler configuration...");
  const context = await resolveReleaseReactContext(command, deps);
  const { projectRoot } = context;
  progress.write("Resolving target binary version...");
  const targetBinaryVersion = await resolveReleaseReactTargetBinaryVersion(
    deps,
    context,
  );
  // Validate before the expensive bundle build so a wildcard/range version
  // fails fast instead of after the user pays the full build cost.
  assertExplicitBinaryVersion(targetBinaryVersion);
  progress.write("Computing native fingerprint...");
  const fingerprintDetails = await deps.computeFingerprintDetails({
    platform: command.platform,
    projectRoot,
  });
  const fingerprint = fingerprintDetails.fingerprint;
  const fingerprintEngine =
    typeof fingerprintDetails.engine === "string" &&
    fingerprintDetails.engine.length > 0
      ? fingerprintDetails.engine
      : undefined;
  const bytecode = await resolveBytecodeDecision(context);

  const tempRoot = await fs.mkdtemp(path.join(tmpdir(), "codemagic-patch-bundle-"));

  try {
    const { payloadRoot, sourcemapPath } = await bundleReactIntoPayload(
      context,
      deps,
      progress,
      tempRoot,
      targetBinaryVersion,
    );

    progress.write("Packaging .cmpatch artifact...");
    const artifact = await buildArtifactFromBundleDir(deps, {
      payloadRoot,
      platform: command.platform,
      targetBinaryVersion,
      fingerprint,
      ...(fingerprintEngine !== undefined ? { fingerprintEngine } : {}),
      bundler: context.bundler.kind,
      hermes: bytecode.enabled,
      defaults: {
        rolloutPercentage: command.rolloutPercentage,
        isMandatory: command.isMandatory,
        disabled: command.disabled,
        noDuplicateReleaseError: command.noDuplicateReleaseError,
        releaseNotes: command.releaseNotes ?? "",
      },
      createdAt: new Date().toISOString(),
      ...(command.privateKeyPath !== undefined
        ? { privateKeyPath: command.privateKeyPath }
        : {}),
      ...(sourcemapPath !== undefined ? { sourcemapPath } : {}),
    });

    const payloadPaths = listZipPayloadFiles(artifact.bundleZip);
    const unsupportedPaths = findUnsupportedArchivePaths(payloadPaths);
    if (unsupportedPaths.length > 0) {
      throw new UsageError(formatUnsupportedPathsError(unsupportedPaths));
    }

    const longNamePaths = findLongNamePaths(payloadPaths);
    if (longNamePaths.length > 0) {
      progress.warn(formatLongNameWarning(longNamePaths));
    }

    const outputPath = resolveBundleOutputPath(command, projectRoot);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, serializeArtifact(artifact));
    progress.write(`Wrote ${outputPath}`);

    return {
      bundleSize: artifact.descriptor.bundleSize,
      fingerprint,
      outputPath,
      packageHash: artifact.descriptor.packageHash,
      platform: command.platform,
      signed: artifact.descriptor.signature !== undefined,
      targetBinaryVersion,
    };
  } finally {
    await fs.rm(tempRoot, { force: true, recursive: true });
  }
}

export function resolveBundleOutputPath(
  command: BundleCommand,
  projectRoot: string,
): string {
  if (command.outputPath !== undefined) {
    return resolve(command.outputPath);
  }
  const projectName = path.basename(path.resolve(projectRoot));
  return resolve(`${projectName}.${command.platform}.cmpatch`);
}

/**
 * Bundle the React Native app into `tempRoot/contents` (the verbatim release
 * payload) and return its location. Shared by `release-react` and the offline
 * `bundle` command; the caller owns the `tempRoot` lifecycle (and cleanup on
 * failure).
 */
async function bundleReactIntoPayload(
  context: ReleaseReactContext,
  deps: CommandDeps,
  progress: ReleaseReactProgress,
  tempRoot: string,
  targetBinaryVersion: string,
  baseline?: EmbeddedBaselineSource,
  delivery?: DeploymentDeliverySource,
): Promise<{ payloadRoot: string; sourcemapPath?: string }> {
  const { command } = context;
  const payloadRoot = path.join(tempRoot, "contents");
  const bundlePath = path.join(
    payloadRoot,
    PLATFORM_BUNDLE_FILENAMES[command.platform],
  );
  const sourcemapPath =
    command.sourcemapOutputPath === undefined
      ? undefined
      : resolve(command.sourcemapOutputPath);

  await fs.mkdir(payloadRoot, { recursive: true });
  if (sourcemapPath !== undefined) {
    await fs.mkdir(path.dirname(sourcemapPath), { recursive: true });
  }

  const baseBytecodePath = await resolveBaseBytecodeForBuild(
    context,
    deps,
    progress,
    tempRoot,
    targetBinaryVersion,
    baseline,
    delivery,
  );
  const stripDebugInfo = await shouldStripDebugInfo(
    context,
    progress,
    sourcemapPath,
    baseline,
  );

  const bundlePlan = await createBundlePlan({
    baseBytecodePath,
    bundlePath,
    deps,
    context,
    sourcemapPath,
    stripDebugInfo,
  });
  await runBundlePlan(bundlePlan, deps, progress);
  progress.write("Verifying bundle output...");
  await ensureReadableFile(deps, bundlePath, bundlePlan.outputLabel);

  return { payloadRoot, sourcemapPath };
}

/**
 * Best-effort acquisition of the previous release's Hermes bytecode, or of the
 * registered embedded bundle's when there is no previous release, to compile
 * the new bundle against (`-base-bytecode`), shrinking the predecessor patch.
 * The previous release is looked up under the key of the deployment the release
 * goes to, from the server; the native SDK config stands in when the server
 * gives none. Default-on; returns `undefined` and emits at most one quiet info
 * line whenever the optimization cannot apply — it never blocks or slows a release.
 */
async function resolveBaseBytecodeForBuild(
  context: ReleaseReactContext,
  deps: CommandDeps,
  progress: ReleaseReactProgress,
  tempRoot: string,
  targetBinaryVersion: string,
  baseline: EmbeddedBaselineSource | undefined,
  delivery: DeploymentDeliverySource | undefined,
): Promise<string | undefined> {
  const { command } = context;
  if (command.baseBytecode === "off") {
    return undefined;
  }

  // The base only affects Hermes bytecode; a non-Hermes (JSC) build has nothing
  // to align.
  const bytecode = await resolveBytecodeDecision(context);
  if (!bytecode.enabled) {
    return undefined;
  }

  const fromServer =
    delivery === undefined
      ? undefined
      : await delivery().catch(
          (error: unknown): DeploymentDelivery => ({
            kind: "none",
            reason: error instanceof Error ? error.message : "unexpected error",
          }),
        );
  let deploymentKey: string;
  let downloadBaseUrl: string;
  if (fromServer?.kind === "found") {
    ({ deploymentKey, downloadBaseUrl } = fromServer);
  } else {
    const sdkConfig = await readSdkDeliveryConfig(deps, {
      platform: command.platform,
      projectRoot: context.projectRoot,
      ...(command.plistFile !== undefined ? { plistFile: command.plistFile } : {}),
      ...(command.plistFilePrefix !== undefined
        ? { plistFilePrefix: command.plistFilePrefix }
        : {}),
    });

    if (
      sdkConfig.downloadBaseUrl === undefined ||
      sdkConfig.deploymentKey === undefined
    ) {
      progress.write(
        fromServer === undefined
          ? "base bytecode optimization skipped: native SDK config (download base URL / deployment key) not found"
          : `base bytecode optimization skipped: ${fromServer.reason}, and the native project has no deployment key and download base URL`,
      );
      return undefined;
    }
    deploymentKey = sdkConfig.deploymentKey;
    downloadBaseUrl = sdkConfig.downloadBaseUrl;
  }

  const resolution = await resolveBaseBytecode(deps, {
    binaryVersion: targetBinaryVersion,
    deploymentKey,
    downloadBaseUrl,
    platform: command.platform,
    tempDir: tempRoot,
  }).catch((error: unknown) => ({
    // Defence in depth: resolveBaseBytecode is structurally non-throwing, but the
    // never-fail contract is load-bearing, so any unexpected throw still degrades
    // to a quiet skip rather than failing the release.
    kind: "skipped" as const,
    reason: error instanceof Error ? error.message : "unexpected error",
  }));

  if (resolution.kind === "resolved") {
    progress.write("Aligning Hermes bytecode to the previous release...");
    return resolution.path;
  }

  if (resolution.kind === "no-predecessor" && baseline !== undefined) {
    const fromBaseline = await resolveBaselineBytecode(
      await baseline(),
      command.platform,
      tempRoot,
    );
    if (fromBaseline.kind === "resolved") {
      progress.write(
        "Aligning Hermes bytecode to the registered embedded bundle...",
      );
      return fromBaseline.path;
    }
    progress.write(
      `base bytecode optimization skipped: ${resolution.reason}; ${fromBaseline.reason}`,
    );
    return undefined;
  }

  progress.write(`base bytecode optimization skipped: ${resolution.reason}`);
  return undefined;
}

async function resolveBaselineBytecode(
  baseline: EmbeddedBaseline,
  platform: ReactBuildOptions["platform"],
  tempDir: string,
): Promise<{ kind: "resolved"; path: string } | { kind: "skipped"; reason: string }> {
  if (baseline.kind === "none") {
    return { kind: "skipped", reason: baseline.reason };
  }
  if (!isHermesBytecode(baseline.bundle)) {
    return {
      kind: "skipped",
      reason: "the registered embedded bundle is not Hermes bytecode",
    };
  }
  const staged = await stageBaseBytecode(baseline.bundle, { platform, tempDir });
  return staged.kind === "resolved"
    ? staged
    : { kind: "skipped", reason: staged.reason };
}

/**
 * Metro with Hermes strips the debug information as the store build does: on
 * Android always, and on iOS when the registered embedded bundle's bytecode has
 * none. Without a readable baseline, or with --base-bytecode off, the iOS
 * flags stay as they are.
 */
async function shouldStripDebugInfo(
  context: ReleaseReactContext,
  progress: ReleaseReactProgress,
  sourcemapPath: string | undefined,
  baseline: EmbeddedBaselineSource | undefined,
): Promise<boolean> {
  if (context.bundler.kind !== "metro") {
    return false;
  }
  if (context.command.platform === "android") {
    return true;
  }
  // With --sourcemap-output the flag is passed already.
  if (
    baseline === undefined ||
    sourcemapPath !== undefined ||
    context.command.baseBytecode === "off"
  ) {
    return false;
  }
  if (!(await resolveBytecodeDecision(context)).enabled) {
    return false;
  }

  const loaded = await baseline();
  if (loaded.kind === "found" && hasStrippedDebugInfo(loaded.bundle)) {
    progress.write(
      "Stripping Hermes debug information, as the registered embedded bundle has none...",
    );
    return true;
  }
  return false;
}

function memoize<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= load();
    return pending;
  };
}

async function resolveReleaseReactContext(
  command: ReactBuildOptions,
  deps: CommandDeps,
): Promise<ReleaseReactContext> {
  const projectRoot = await ensureReadableDirectory(
    deps,
    command.projectRoot,
    "project root",
  );
  const nativeProject = await resolveNativeProjectContext(deps, {
    hasExplicitNativeProjectOption: hasExplicitNativeProjectOption(command),
    platform: command.platform,
    projectRoot,
  });

  const bundler =
    command.bundler === "auto"
      ? await detectProjectBundler(deps, projectRoot)
      : { kind: command.bundler, reason: "explicit --bundler" };

  if (bundler.kind === "repack" || bundler.kind === "rock") {
    throw new UsageError(
      `Detected ${formatBundlerName(bundler.kind)} project from ${bundler.reason}, but release-react currently supports Metro and Expo bundling only. Pass --bundler metro to force Metro if this project can still bundle with Metro.`,
    );
  }

  if (bundler.kind === "expo") {
    assertExpoCompatibleOptions(command);
    const expoContext = await resolveExpoContext(deps, projectRoot);
    return {
      bundler: {
        expoCommand: expoContext.expoCommand,
        kind: "expo",
        publicConfig: expoContext.publicConfig,
      },
      command,
      nativeProject,
      projectRoot,
    };
  }

  return {
    bundler: {
      kind: "metro",
    },
    command,
    nativeProject,
    projectRoot,
  };
}

function assertExpoCompatibleOptions(command: ReactBuildOptions): void {
  if (command.hermes !== "auto") {
    throw new UsageError(
      "--hermes true|false is only supported with --bundler metro; Expo uses Expo config jsEngine",
    );
  }

  if (command.extraHermesFlags.length > 0) {
    throw new UsageError("--extra-hermes-flag is only supported with --bundler metro");
  }
}

export type ProjectTargetBinaryVersionInput = {
  buildConfigurationName?: string;
  gradleFile?: string;
  platform: ReactBuildOptions["platform"];
  plistFile?: string;
  plistFilePrefix?: string;
  preResolved?: {
    bundler: ReleaseReactContext["bundler"];
    nativeProject: NativeProjectContext;
  };
  projectRoot: string;
  targetBinaryVersion?: string;
  xcodeProjectFile?: string;
  xcodeTargetName?: string;
};

/**
 * Resolves the target binary version for a React Native / Expo project.
 * Single decision tree shared by `release-react` and `release check`.
 */
export async function resolveProjectTargetBinaryVersion(
  deps: CommandDeps,
  input: ProjectTargetBinaryVersionInput,
): Promise<string> {
  const nativeInput = {
    platform: input.platform,
    projectRoot: input.projectRoot,
    ...(input.buildConfigurationName !== undefined
      ? { buildConfigurationName: input.buildConfigurationName }
      : {}),
    ...(input.gradleFile !== undefined ? { gradleFile: input.gradleFile } : {}),
    ...(input.plistFile !== undefined ? { plistFile: input.plistFile } : {}),
    ...(input.plistFilePrefix !== undefined
      ? { plistFilePrefix: input.plistFilePrefix }
      : {}),
    ...(input.xcodeProjectFile !== undefined
      ? { xcodeProjectFile: input.xcodeProjectFile }
      : {}),
    ...(input.xcodeTargetName !== undefined
      ? { xcodeTargetName: input.xcodeTargetName }
      : {}),
  };

  if (input.targetBinaryVersion !== undefined) {
    return await resolveTargetBinaryVersion(deps, {
      ...nativeInput,
      explicitTargetBinaryVersion: input.targetBinaryVersion,
    });
  }

  const nativeProject =
    input.preResolved?.nativeProject ??
    (await resolveNativeProjectContext(deps, {
      hasExplicitNativeProjectOption:
        input.platform === "android"
          ? input.gradleFile !== undefined
          : input.plistFile !== undefined ||
            input.xcodeProjectFile !== undefined,
      platform: input.platform,
      projectRoot: input.projectRoot,
    }));

  if (nativeProject.kind === "present") {
    return await resolveTargetBinaryVersion(deps, nativeInput);
  }

  let expoPublicConfig: ExpoPublicConfig | null = null;
  if (input.preResolved !== undefined) {
    if (input.preResolved.bundler.kind === "expo") {
      expoPublicConfig = input.preResolved.bundler.publicConfig;
    }
  } else {
    const bundler = await detectProjectBundler(deps, input.projectRoot);
    if (bundler.kind === "expo") {
      const expoContext = await resolveExpoContext(deps, input.projectRoot);
      expoPublicConfig = expoContext.publicConfig;
    }
  }

  if (expoPublicConfig !== null) {
    const expoConfigVersion = detectExpoConfigVersion(expoPublicConfig);
    if (expoConfigVersion !== null) {
      return expoConfigVersion.version;
    }

    throw new ValidationError(
      `Could not detect target binary version for Expo project at ${input.projectRoot}. Set expo.version in Expo config or pass --target-binary-version explicitly.`,
    );
  }

  return await resolveTargetBinaryVersion(deps, nativeInput);
}

async function resolveReleaseReactTargetBinaryVersion(
  deps: CommandDeps,
  context: ReleaseReactContext,
): Promise<string> {
  return resolveProjectTargetBinaryVersion(deps, {
    ...createNativeTargetBinaryVersionInput(context),
    preResolved: {
      bundler: context.bundler,
      nativeProject: context.nativeProject,
    },
    ...(context.command.targetBinaryVersion !== undefined
      ? { targetBinaryVersion: context.command.targetBinaryVersion }
      : {}),
  });
}

function createNativeTargetBinaryVersionInput(context: ReleaseReactContext): {
  buildConfigurationName?: string;
  gradleFile?: string;
  platform: ReactBuildOptions["platform"];
  plistFile?: string;
  plistFilePrefix?: string;
  projectRoot: string;
  xcodeProjectFile?: string;
  xcodeTargetName?: string;
} {
  const { command, projectRoot } = context;
  return {
    platform: command.platform,
    projectRoot,
    ...(command.buildConfigurationName !== undefined
      ? { buildConfigurationName: command.buildConfigurationName }
      : {}),
    ...(command.gradleFile !== undefined
      ? { gradleFile: command.gradleFile }
      : {}),
    ...(command.plistFile !== undefined
      ? { plistFile: command.plistFile }
      : {}),
    ...(command.plistFilePrefix !== undefined
      ? { plistFilePrefix: command.plistFilePrefix }
      : {}),
    ...(command.xcodeProjectFile !== undefined
      ? { xcodeProjectFile: command.xcodeProjectFile }
      : {}),
    ...(command.xcodeTargetName !== undefined
      ? { xcodeTargetName: command.xcodeTargetName }
      : {}),
  };
}

function hasExplicitNativeProjectOption(command: ReactBuildOptions): boolean {
  if (command.platform === "android") {
    return command.gradleFile !== undefined;
  }

  return (
    command.plistFile !== undefined ||
    command.xcodeProjectFile !== undefined
  );
}

function detectExpoConfigVersion(
  publicConfig: ExpoPublicConfig,
): ExpoConfigVersion | null {
  const version = readExpoVersion(publicConfig.value);
  if (version !== null) {
    return {
      sourcePath: publicConfig.sourcePath,
      version,
    };
  }

  return null;
}

async function resolveExpoContext(
  deps: Pick<CommandDeps, "runCommand">,
  projectRoot: string,
): Promise<{
  expoCommand: ResolvedExpoCommand;
  publicConfig: ExpoPublicConfig;
}> {
  const expoCommand = await resolveExpoCommand(projectRoot);
  const publicConfig = await loadExpoPublicConfig(
    deps,
    projectRoot,
    expoCommand,
  );

  return {
    expoCommand,
    publicConfig,
  };
}

async function loadExpoPublicConfig(
  deps: Pick<CommandDeps, "runCommand">,
  projectRoot: string,
  expoCommand: ResolvedExpoCommand,
): Promise<ExpoPublicConfig> {
  const result = await deps.runCommand(
    expoCommand.command,
    [...expoCommand.argsPrefix, "config", "--type", "public", "--json"],
    {
      cwd: projectRoot,
    },
  );

  if (result.exitCode !== 0) {
    throw commandFailedError("expo config", result);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new ValidationError(
      "Could not parse Expo config output. Pass --target-binary-version explicitly.",
    );
  }

  return {
    sourcePath: "Expo config",
    value: parsed,
  };
}

function readExpoVersion(value: unknown): string | null {
  const expoConfig = readExpoConfigObject(value);
  if (expoConfig === null) {
    return null;
  }

  const version = expoConfig.version;
  if (typeof version !== "string") {
    return null;
  }

  const trimmed = version.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function shouldEmitExpoBytecode(
  value: unknown,
  platform: ReactBuildOptions["platform"],
): boolean {
  return readExpoJsEngine(value, platform) !== "jsc";
}

function readExpoJsEngine(
  value: unknown,
  platform: ReactBuildOptions["platform"],
): string | undefined {
  const expoConfig = readExpoConfigObject(value);
  if (expoConfig === null) {
    return undefined;
  }

  const platformConfig = expoConfig[platform];
  if (isRecord(platformConfig)) {
    const platformJsEngine = normalizeJsEngine(platformConfig.jsEngine);
    if (platformJsEngine !== undefined) {
      return platformJsEngine;
    }
  }

  return normalizeJsEngine(expoConfig.jsEngine);
}

function readExpoConfigObject(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) {
    return null;
  }

  return isRecord(value.expo) ? value.expo : value;
}

function normalizeJsEngine(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim().toLowerCase() : undefined;
}

// Intentionally looser than isRecord in ../output: arrays are accepted, and
// expo config parsing below relies on that. Do not replace with the shared guard.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function resolveBytecodeDecision(
  context: ReleaseReactContext,
): Promise<BytecodeDecision> {
  if (context.bundler.kind === "expo" && context.nativeProject.kind === "absent") {
    return {
      enabled: shouldEmitExpoBytecode(
        context.bundler.publicConfig.value,
        context.command.platform,
      ),
    };
  }

  return {
    enabled: await shouldCompileHermes(context.command, context.projectRoot, {
      allowCliOverride: context.bundler.kind === "metro",
    }),
  };
}

async function createBundlePlan(input: {
  baseBytecodePath?: string;
  bundlePath: string;
  context: ReleaseReactContext;
  deps: CommandDeps;
  sourcemapPath?: string;
  stripDebugInfo: boolean;
}): Promise<BundlePlan> {
  return input.context.bundler.kind === "expo"
    ? await createExpoBundlePlan(input)
    : await createMetroBundlePlan(input);
}

async function createMetroBundlePlan(input: {
  baseBytecodePath?: string;
  bundlePath: string;
  context: ReleaseReactContext;
  deps: CommandDeps;
  sourcemapPath?: string;
  stripDebugInfo: boolean;
}): Promise<BundlePlan> {
  const { command, projectRoot } = input.context;
  const reactNativeCommand = await resolveReactNativeCommand(projectRoot);
  const entryFile = command.entryFile ?? "index.js";
  const args = [
    ...reactNativeCommand.argsPrefix,
    "bundle",
    "--platform",
    command.platform,
    "--dev",
    "false",
    "--entry-file",
    entryFile,
    "--bundle-output",
    input.bundlePath,
    "--assets-dest",
    path.dirname(input.bundlePath),
  ];

  if (input.sourcemapPath !== undefined) {
    args.push("--sourcemap-output", input.sourcemapPath);
  }

  // With Hermes, build as the store build does (react-native-xcode.sh and the
  // Gradle plugin): unminified, `hermesc -O`, and stripped of debug information
  // where the store build strips it.
  const bytecode = await resolveBytecodeDecision(input.context);
  if (bytecode.enabled && !namesBundlerFlag(command.bundlerArgs, "--minify")) {
    args.push("--minify", "false");
  }

  args.push(...(command.bundlerArgs ?? []));

  const postSteps: BundlePostStep[] = bytecode.enabled
    ? [
        {
          bundlePath: input.bundlePath,
          command,
          kind: "hermes-compile",
          optimize: !command.extraHermesFlags.some((flag) =>
            HERMES_OPTIMIZATION_FLAGS.has(flag),
          ),
          projectRoot,
          ...(input.baseBytecodePath !== undefined
            ? { baseBytecodePath: input.baseBytecodePath }
            : {}),
          ...(input.sourcemapPath !== undefined
            ? { sourcemapPath: input.sourcemapPath }
            : {}),
          stripDebugInfo: input.stripDebugInfo,
        },
      ]
    : [];

  return {
    args,
    command: reactNativeCommand.command,
    commandName: "react-native bundle",
    cwd: projectRoot,
    outputLabel: "Metro bundle output",
    postSteps,
  };
}

function namesBundlerFlag(
  bundlerArgs: readonly string[] | undefined,
  flag: string,
): boolean {
  return (bundlerArgs ?? []).some(
    (arg) => arg === flag || arg.startsWith(`${flag}=`),
  );
}

async function createExpoBundlePlan(input: {
  baseBytecodePath?: string;
  bundlePath: string;
  context: ReleaseReactContext;
  deps: CommandDeps;
  sourcemapPath?: string;
}): Promise<BundlePlan> {
  if (input.context.bundler.kind !== "expo") {
    throw new Error("Expo bundle plan requested for a non-Expo context");
  }

  const { command, projectRoot } = input.context;
  const expoCommand = input.context.bundler.expoCommand;
  const entryFile = await resolveExpoBundleEntryFile(
    input.context,
    input.deps,
    expoCommand,
  );
  const args = [
    ...expoCommand.argsPrefix,
    "export:embed",
    "--platform",
    command.platform,
    "--dev",
    "false",
  ];

  if (entryFile !== undefined) {
    args.push("--entry-file", entryFile);
  }

  args.push("--bundle-output", input.bundlePath);
  args.push("--assets-dest", path.dirname(input.bundlePath));

  const bytecode = await resolveBytecodeDecision(input.context);
  const baseBytecodePath = bytecode.enabled ? input.baseBytecodePath : undefined;

  // When aligning to a base, take over the Hermes step: have Expo emit a plain
  // (Hermes-ready) JS bundle and compile it ourselves so we can pass
  // -base-bytecode. Otherwise let Expo compile bytecode internally, exactly as
  // before — limiting the blast radius to releases that actually benefit.
  if (bytecode.enabled && baseBytecodePath === undefined) {
    args.push("--bytecode");
  } else if (baseBytecodePath !== undefined) {
    // Match Expo's own `--bytecode` path, which skips minification (Hermes does the
    // optimizing). A minified bundle compiles to bytecode that `-base-bytecode` can't
    // align to an Expo-native predecessor.
    args.push("--minify", "false");
  }

  if (input.sourcemapPath !== undefined) {
    args.push("--sourcemap-output", input.sourcemapPath);
  }

  args.push(...(command.bundlerArgs ?? []));

  const postSteps: BundlePostStep[] = [];
  if (baseBytecodePath !== undefined) {
    postSteps.push({
      baseBytecodePath,
      bundlePath: input.bundlePath,
      command,
      kind: "hermes-compile",
      // -O matches Expo's own Hermes compile (with `--minify false` above, the
      // output matches Expo's native bytecode).
      optimize: true,
      projectRoot,
      ...(input.sourcemapPath !== undefined
        ? { sourcemapPath: input.sourcemapPath }
        : {}),
    });
  }

  return {
    args,
    command: expoCommand.command,
    commandName: "expo export:embed",
    cwd: projectRoot,
    outputLabel: "Expo bundle output",
    postSteps,
  };
}

async function runBundlePlan(
  plan: BundlePlan,
  deps: CommandDeps,
  progress: ReleaseReactProgress,
): Promise<void> {
  progress.write(`Bundling JavaScript with ${plan.commandName}...`);
  const bundleResult = await deps.runCommand(plan.command, plan.args, {
    cwd: plan.cwd,
  });

  if (bundleResult.exitCode !== 0) {
    throw commandFailedError(plan.commandName, bundleResult);
  }

  for (const postStep of plan.postSteps) {
    switch (postStep.kind) {
      case "hermes-compile":
        progress.write("Compiling Hermes bytecode...");
        await runHermesCompile({
          bundlePath: postStep.bundlePath,
          command: postStep.command,
          deps,
          progress,
          projectRoot: postStep.projectRoot,
          ...(postStep.baseBytecodePath !== undefined
            ? { baseBytecodePath: postStep.baseBytecodePath }
            : {}),
          ...(postStep.optimize !== undefined
            ? { optimize: postStep.optimize }
            : {}),
          ...(postStep.sourcemapPath !== undefined
            ? { sourcemapPath: postStep.sourcemapPath }
            : {}),
          ...(postStep.stripDebugInfo !== undefined
            ? { stripDebugInfo: postStep.stripDebugInfo }
            : {}),
        });
        break;
    }
  }
}

async function resolveExpoBundleEntryFile(
  context: ReleaseReactContext,
  deps: CommandDeps,
  expoCommand: ResolvedExpoCommand,
): Promise<string | undefined> {
  if (context.command.entryFile !== undefined) {
    return context.command.entryFile;
  }

  if (!expoCommand.canResolveEntryFileLocally) {
    return undefined;
  }

  return await resolveExpoEntryFile(context, deps);
}

async function resolveExpoEntryFile(
  context: ReleaseReactContext,
  deps: CommandDeps,
): Promise<string> {
  const scriptPath = await resolveExpoResolveAppEntryPath(context.projectRoot);
  const result = await deps.runCommand(
    process.execPath,
    [
      "-e",
      `require(${JSON.stringify(scriptPath)})`,
      context.projectRoot,
      context.command.platform,
      "absolute",
    ],
    {
      cwd: context.projectRoot,
    },
  );

  if (result.exitCode !== 0) {
    throw commandFailedError("expo resolveAppEntry", result);
  }

  const entryFile = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);

  if (entryFile === undefined) {
    throw new UsageError(
      `Could not resolve Expo entry file for ${context.command.platform} project at ${context.projectRoot}. Pass --entry-file explicitly.`,
    );
  }

  return entryFile;
}

async function runHermesCompile(input: {
  baseBytecodePath?: string;
  bundlePath: string;
  command: ReactBuildOptions;
  deps: CommandDeps;
  optimize?: boolean;
  progress: ReleaseReactProgress;
  projectRoot: string;
  sourcemapPath?: string;
  stripDebugInfo?: boolean;
}): Promise<void> {
  const stripDebugInfo = input.stripDebugInfo === true;
  // hermesc refuses -output-source-map given twice. Without --sourcemap-output
  // the map it writes is deleted below.
  const userSourceMapFlag = input.command.extraHermesFlags.includes(
    "-output-source-map",
  );

  const hermesCommand = path.resolve(
    await resolveHermesCommand(input.projectRoot),
  );
  const bundlePath = path.resolve(input.bundlePath);
  const bytecodePath = `${bundlePath}.hbc`;
  const inputBaseBytecodePath =
    input.baseBytecodePath === undefined
      ? undefined
      : path.resolve(input.baseBytecodePath);
  // hermesc records the input path in the bytecode's debug information, so it
  // compiles the bundle by base name from its own directory. A relative path in
  // --extra-hermes-flag therefore resolves against the bundle's directory.
  const runHermes = (baseBytecodePath: string | undefined) =>
    input.deps.runCommand(
      hermesCommand,
      buildHermesArgs({
        baseBytecodePath,
        bytecodePath,
        extraHermesFlags: input.command.extraHermesFlags,
        inputPath: path.basename(bundlePath),
        optimize: input.optimize === true,
        withSourceMap:
          !userSourceMapFlag &&
          (input.sourcemapPath !== undefined || stripDebugInfo),
      }),
      { cwd: path.dirname(bundlePath) },
    );

  let hermesResult = await runHermes(inputBaseBytecodePath);

  // The base was acquired and passed, but hermesc rejected it — usually an
  // incompatible Hermes bytecode version (e.g. after an RN upgrade). Retry once
  // without the base so the release still ships, just with a normal-size patch.
  if (hermesResult.exitCode !== 0 && inputBaseBytecodePath !== undefined) {
    input.progress.warn(
      "base bytecode was rejected by hermesc (likely an incompatible Hermes version); compiled without it, so this release ships a normal-size patch",
    );
    hermesResult = await runHermes(undefined);
  }

  if (hermesResult.exitCode !== 0) {
    throw commandFailedError("hermesc", hermesResult);
  }

  await fs.rename(bytecodePath, bundlePath);

  // hermesc writes its map next to the bytecode, inside the payload directory.
  const compilerSourceMapPath = `${bytecodePath}.map`;
  if (input.sourcemapPath === undefined) {
    await fs.rm(compilerSourceMapPath, { force: true });
    return;
  }

  const composeScriptPath = await resolveComposeSourceMapsPath(
    input.projectRoot,
  );
  const debugIdFields = await readSourceMapDebugIdFields(input.sourcemapPath);
  const composeResult = await input.deps.runCommand(
    process.execPath,
    [
      composeScriptPath,
      input.sourcemapPath,
      compilerSourceMapPath,
      "-o",
      input.sourcemapPath,
    ],
    { cwd: input.projectRoot },
  );

  if (composeResult.exitCode !== 0) {
    throw commandFailedError("compose-source-maps", composeResult);
  }

  if (Object.keys(debugIdFields).length > 0) {
    input.progress.write("Preserving source map debugId...");
    try {
      await restoreSourceMapDebugIdFields(input.sourcemapPath, debugIdFields);
    } catch (error) {
      input.progress.warn(
        `failed to preserve source map debugId; crash symbolication may not work for this release${formatErrorSuffix(error)}`,
      );
    }
  }

  await fs.rm(compilerSourceMapPath, { force: true });
}

function buildHermesArgs(input: {
  baseBytecodePath?: string;
  bytecodePath: string;
  extraHermesFlags: string[];
  inputPath: string;
  optimize: boolean;
  withSourceMap: boolean;
}): string[] {
  // `-w` and `-max-diagnostic-width=80` are diagnostic-only and do not affect
  // the emitted bytes. `-O` and `-base-bytecode` go among the flags, before the
  // input path.
  const args = ["-w", "-emit-binary", "-max-diagnostic-width=80", "-out", input.bytecodePath];

  if (input.optimize) {
    args.push("-O");
  }

  if (input.baseBytecodePath !== undefined) {
    args.push(HERMES_BASE_BYTECODE_FLAG, input.baseBytecodePath);
  }

  args.push(input.inputPath, ...input.extraHermesFlags);

  if (input.withSourceMap) {
    args.push("-output-source-map");
  }

  return args;
}

const SOURCE_MAP_DEBUG_ID_KEYS = ["debugId", "debug_id"] as const;

async function readSourceMapDebugIdFields(
  sourcemapPath: string,
): Promise<Record<string, string>> {
  const raw = await readOptionalText(sourcemapPath);
  // Substring probe before parsing: source maps are routinely tens to
  // hundreds of MB, and most projects carry no debug id at all. False
  // positives (e.g. "debugId" inside sourcesContent) only cost a parse.
  if (
    raw === undefined ||
    !SOURCE_MAP_DEBUG_ID_KEYS.some((key) => raw.includes(`"${key}"`))
  ) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }

  if (!isRecord(parsed)) {
    return {};
  }

  const fields: Record<string, string> = {};
  for (const key of SOURCE_MAP_DEBUG_ID_KEYS) {
    const value = parsed[key];
    if (typeof value === "string") {
      fields[key] = value;
    }
  }

  return fields;
}

async function restoreSourceMapDebugIdFields(
  sourcemapPath: string,
  fields: Record<string, string>,
): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(sourcemapPath, "utf8"));
  } catch (error) {
    throw new Error(
      `could not read composed source map at ${sourcemapPath}${formatErrorSuffix(error)}`,
    );
  }

  if (!isRecord(parsed)) {
    throw new Error(
      `compose-source-maps produced an unexpected source map at ${sourcemapPath}`,
    );
  }

  let changed = false;
  for (const [key, value] of Object.entries(fields)) {
    if (parsed[key] === undefined) {
      parsed[key] = value;
      changed = true;
    }
  }

  if (changed) {
    await fs.writeFile(sourcemapPath, JSON.stringify(parsed));
  }
}

function commandFailedError(
  commandName: string,
  result: {
    exitCode: number | null;
    signal: string | null;
    stderr: string;
    stdout: string;
  },
): Error {
  const detail = [result.stderr.trim(), result.stdout.trim()]
    .filter(Boolean)
    .join("\n");
  const status =
    result.exitCode === null
      ? `signal ${String(result.signal)}`
      : `exit code ${String(result.exitCode)}`;

  return new Error(
    `${commandName} failed with ${status}${detail ? `:\n${detail}` : ""}`,
  );
}

async function shouldCompileHermes(
  command: ReactBuildOptions,
  projectRoot: string,
  options: { allowCliOverride?: boolean } = {},
): Promise<boolean> {
  const allowCliOverride = options.allowCliOverride ?? true;

  if (allowCliOverride && command.hermes === "true") {
    return true;
  }

  if (allowCliOverride && command.hermes === "false") {
    return false;
  }

  return command.platform === "android"
    ? await detectAndroidHermesEnabled(command, projectRoot)
    : await detectIosHermesEnabled(projectRoot);
}

async function detectAndroidHermesEnabled(
  command: ReactBuildOptions,
  projectRoot: string,
): Promise<boolean> {
  const gradleProperties = await readOptionalText(
    path.join(projectRoot, "android", "gradle.properties"),
  );
  const gradlePropertiesMatch = gradleProperties?.match(
    /^\s*hermesEnabled\s*=\s*(true|false)\s*$/im,
  );

  if (gradlePropertiesMatch) {
    return gradlePropertiesMatch[1]!.toLowerCase() === "true";
  }

  const buildGradle = await readOptionalText(
    command.gradleFile === undefined
      ? path.join(projectRoot, "android", "app", "build.gradle")
      : path.isAbsolute(command.gradleFile)
        ? command.gradleFile
        : path.join(projectRoot, command.gradleFile),
  );
  const legacyMatch = buildGradle?.match(
    /\benableHermes\s*:\s*(true|false)\b/i,
  );

  if (legacyMatch) {
    return legacyMatch[1]!.toLowerCase() === "true";
  }

  return (await getReactNativeVersion(projectRoot)) >= 70;
}

async function detectIosHermesEnabled(projectRoot: string): Promise<boolean> {
  const podfileProperties = await readOptionalJson(
    path.join(projectRoot, "ios", "Podfile.properties.json"),
  );
  const expoJsEngine = normalizeJsEngine(podfileProperties?.["expo.jsEngine"]);
  if (expoJsEngine !== undefined) {
    return expoJsEngine === "hermes";
  }

  const podfile = await readOptionalText(path.join(projectRoot, "ios", "Podfile"));

  if (podfile !== undefined) {
    if (/^[^#\n]*:?\bhermes_enabled\b\s*(=>|:)\s*false\b/im.test(podfile)) {
      return false;
    }

    if (/^[^#\n]*:?\bhermes_enabled\b\s*(=>|:)\s*true\b/im.test(podfile)) {
      return true;
    }
  }

  return (await getReactNativeVersion(projectRoot)) >= 70;
}

async function getReactNativeVersion(projectRoot: string): Promise<number> {
  const packageJson = await readOptionalJson(
    path.join(projectRoot, "node_modules", "react-native", "package.json"),
  );
  const version = typeof packageJson?.version === "string" ? packageJson.version : "";
  const match = version.match(/^0\.(\d+)\./);

  return match ? Number.parseInt(match[1]!, 10) : 0;
}

async function resolveHermesCommand(projectRoot: string): Promise<string> {
  const hermesOsBin = getHermesOsBin();
  const hermesExe = process.platform === "win32" ? "hermesc.exe" : "hermesc";
  const candidates = [
    path.join(
      projectRoot,
      "node_modules",
      "react-native",
      "sdks",
      "hermesc",
      hermesOsBin,
      hermesExe,
    ),
    path.join(
      projectRoot,
      "node_modules",
      "hermes-compiler",
      "hermesc",
      hermesOsBin,
      hermesExe,
    ),
    path.join(
      projectRoot,
      "node_modules",
      "hermes-engine",
      hermesOsBin,
      hermesExe,
    ),
  ];

  for (const candidate of candidates) {
    if (await isReadableFile(candidate)) {
      return candidate;
    }
  }

  throw new UsageError(
    `Could not find hermesc under project root: ${projectRoot}`,
  );
}

async function resolveComposeSourceMapsPath(projectRoot: string): Promise<string> {
  const scriptPath = path.join(
    projectRoot,
    "node_modules",
    "react-native",
    "scripts",
    "compose-source-maps.js",
  );

  if (await isReadableFile(scriptPath)) {
    return scriptPath;
  }

  throw new UsageError(
    `Could not find react-native/scripts/compose-source-maps.js under project root: ${projectRoot}`,
  );
}

function getHermesOsBin(): string {
  if (process.platform === "darwin") {
    return "osx-bin";
  }

  if (process.platform === "win32") {
    return "win64-bin";
  }

  return "linux64-bin";
}

async function isReadableFile(filePath: string): Promise<boolean> {
  try {
    const stats = await fs.stat(filePath);
    return stats.isFile();
  } catch {
    return false;
  }
}

async function readOptionalText(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
}

async function readOptionalJson(
  filePath: string,
): Promise<Record<string, unknown> | undefined> {
  const content = await readOptionalText(filePath);
  if (content === undefined) {
    return undefined;
  }

  try {
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

async function resolveReactNativeCommand(projectRoot: string): Promise<{
  argsPrefix: string[];
  command: string;
}> {
  const requireFromProject = createRequire(
    path.join(projectRoot, "package.json"),
  );

  try {
    return {
      argsPrefix: [await resolveReactNativeCliPath(requireFromProject)],
      command: process.execPath,
    };
  } catch (error) {
    if (await projectUsesPackageManager(projectRoot, "yarn")) {
      return {
        argsPrefix: ["exec", "react-native"],
        command: "yarn",
      };
    }

    if (await projectUsesPackageManager(projectRoot, "pnpm")) {
      return {
        argsPrefix: ["exec", "react-native"],
        command: "pnpm",
      };
    }

    throw new UsageError(
      `Could not resolve react-native from project root: ${projectRoot}${formatErrorSuffix(error)}`,
    );
  }
}

async function resolveExpoCommand(
  projectRoot: string,
): Promise<ResolvedExpoCommand> {
  const requireFromProject = createRequire(
    path.join(projectRoot, "package.json"),
  );

  try {
    return {
      argsPrefix: [requireFromProject.resolve("expo/bin/cli")],
      canResolveEntryFileLocally: true,
      command: process.execPath,
    };
  } catch (error) {
    const expoCliPath = await findReadableExpoCli(projectRoot);
    if (expoCliPath !== undefined) {
      return {
        argsPrefix: [expoCliPath],
        canResolveEntryFileLocally: true,
        command: process.execPath,
      };
    }

    if (await projectUsesPackageManager(projectRoot, "yarn")) {
      return {
        argsPrefix: ["exec", "expo"],
        canResolveEntryFileLocally: false,
        command: "yarn",
      };
    }

    if (await projectUsesPackageManager(projectRoot, "pnpm")) {
      return {
        argsPrefix: ["exec", "expo"],
        canResolveEntryFileLocally: false,
        command: "pnpm",
      };
    }

    throw new UsageError(
      `Could not resolve expo from project root: ${projectRoot}${formatErrorSuffix(error)}`,
    );
  }
}

async function findReadableExpoCli(
  projectRoot: string,
): Promise<string | undefined> {
  const candidates = [
    path.join(projectRoot, "node_modules", "expo", "bin", "cli"),
    path.join(projectRoot, "node_modules", "expo", "bin", "cli.js"),
  ];

  for (const candidate of candidates) {
    try {
      const stats = await fs.stat(candidate);
      if (stats.isFile()) {
        return candidate;
      }
    } catch {
      // Try the next historical Expo CLI path.
    }
  }

  return undefined;
}

async function resolveExpoResolveAppEntryPath(
  projectRoot: string,
): Promise<string> {
  const requireFromProject = createRequire(
    path.join(projectRoot, "package.json"),
  );

  try {
    return requireFromProject.resolve("expo/scripts/resolveAppEntry");
  } catch (error) {
    const candidates = [
      path.join(projectRoot, "node_modules", "expo", "scripts", "resolveAppEntry"),
      path.join(
        projectRoot,
        "node_modules",
        "expo",
        "scripts",
        "resolveAppEntry.js",
      ),
    ];

    for (const candidate of candidates) {
      if (await isReadableFile(candidate)) {
        return candidate;
      }
    }

    throw new UsageError(
      `Could not resolve expo/scripts/resolveAppEntry from project root: ${projectRoot}${formatErrorSuffix(error)}`,
    );
  }
}

// React Native 0.87 narrowed its package `exports` map, dropping the `./*` and
// `./*.js` subpath wildcards that previously made `react-native/cli.js`
// resolvable by specifier. The file still ships at the package root, so when the
// specifier is not exported, fall back to an on-disk lookup relative to
// `react-native/package.json` (which stays exported). Metro absorbs the same
// change the same way, by falling back to file-based resolution.
//
// Throws the original resolution error when neither path yields a readable file,
// so the caller's package-manager fallbacks and error message are unchanged.
async function resolveReactNativeCliPath(
  requireFromProject: ReturnType<typeof createRequire>,
): Promise<string> {
  try {
    return requireFromProject.resolve("react-native/cli.js");
  } catch (error) {
    const packageJsonPath = requireFromProject.resolve(
      "react-native/package.json",
    );
    const cliPath = path.join(path.dirname(packageJsonPath), "cli.js");

    if (await isReadableFile(cliPath)) {
      return cliPath;
    }

    throw error;
  }
}

async function projectUsesPackageManager(
  projectRoot: string,
  packageManager: "pnpm" | "yarn",
): Promise<boolean> {
  const packageJson = await readProjectPackageJson(projectRoot);
  const configuredPackageManager = packageJson?.packageManager;
  if (
    typeof configuredPackageManager === "string" &&
    configuredPackageManager.startsWith(`${packageManager}@`)
  ) {
    return true;
  }

  const lockfile = packageManager === "yarn" ? "yarn.lock" : "pnpm-lock.yaml";

  try {
    const stats = await fs.stat(path.join(projectRoot, lockfile));
    return stats.isFile();
  } catch {
    return false;
  }
}

async function readProjectPackageJson(
  projectRoot: string,
): Promise<Record<string, unknown> | null> {
  try {
    const content = await fs.readFile(
      path.join(projectRoot, "package.json"),
      "utf8",
    );
    const parsed = JSON.parse(content) as unknown;

    return isRecord(parsed) ? parsed : {};
  } catch {
    return null;
  }
}

function formatErrorSuffix(error: unknown): string {
  if (!(error instanceof Error) || error.message.length === 0) {
    return "";
  }

  return ` (${error.message})`;
}
