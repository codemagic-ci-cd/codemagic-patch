import { resolveReleasePlatform } from "../appPlatform";
import type { ReleaseCheckCommand } from "../commandTypes";
import { readRsaPrivateKeyFile } from "../signing";
import { assertExplicitBinaryVersion } from "../targetBinaryVersion";
import {
  attachReleaseCheckMeta,
  attachResultExitCode,
  findReleasePreviewCheck,
  requestReleasePreviewRequired,
  type ReleasePreviewResponse,
} from "./releasePreview";
import { resolveProjectTargetBinaryVersion } from "./releaseReact";
import { resolveDeploymentId } from "./resolveNames";
import { ensureReadableDirectory, type CommandDeps } from "./shared";

export async function executeReleaseCheck(
  command: ReleaseCheckCommand,
  deps: CommandDeps,
): Promise<ReleasePreviewResponse> {
  if (command.targetBinaryVersion !== undefined) {
    assertExplicitBinaryVersion(command.targetBinaryVersion);
  }
  if (command.privateKeyPath !== undefined) {
    await readRsaPrivateKeyFile(deps, command.privateKeyPath);
  }

  const target = await resolveReleasePlatform(
    {
      allowMismatch: true,
      deployment: command.deployment,
      machineOutput: command.machineOutput === true,
      nonInteractive: true,
      ...(command.platform !== undefined ? { platform: command.platform } : {}),
      ...(command.platformSource !== undefined
        ? { platformSource: command.platformSource }
        : {}),
      projectRoot: command.projectRoot ?? ".",
      required: true,
      resolveOptions: { nonInteractive: true },
      serverUrl: command.serverUrl,
      ...(command.token !== undefined ? { token: command.token } : {}),
    },
    deps,
  );
  const platform = target.platform!;
  const projectRoot = await ensureReadableDirectory(
    deps,
    command.projectRoot ?? ".",
    "project root",
  );

  let targetBinaryVersion: string | null;
  if (command.targetBinaryVersion !== undefined) {
    targetBinaryVersion = command.targetBinaryVersion;
  } else if (command.nativeOnly === true) {
    targetBinaryVersion = null;
  } else {
    targetBinaryVersion = await resolveProjectTargetBinaryVersion(deps, {
      ...(command.buildConfigurationName !== undefined
        ? { buildConfigurationName: command.buildConfigurationName }
        : {}),
      ...(command.gradleFile !== undefined
        ? { gradleFile: command.gradleFile }
        : {}),
      platform,
      ...(command.plistFile !== undefined
        ? { plistFile: command.plistFile }
        : {}),
      ...(command.plistFilePrefix !== undefined
        ? { plistFilePrefix: command.plistFilePrefix }
        : {}),
      projectRoot,
      ...(command.xcodeProjectFile !== undefined
        ? { xcodeProjectFile: command.xcodeProjectFile }
        : {}),
      ...(command.xcodeTargetName !== undefined
        ? { xcodeTargetName: command.xcodeTargetName }
        : {}),
    });
    assertExplicitBinaryVersion(targetBinaryVersion);
  }

  const fingerprintDetails = await deps.computeFingerprintDetails({
    platform,
    projectRoot,
  });
  const fingerprint = fingerprintDetails.fingerprint;
  const fingerprintEngine =
    typeof fingerprintDetails.engine === "string" &&
    fingerprintDetails.engine.length > 0
      ? fingerprintDetails.engine
      : null;

  const deploymentId = await resolveDeploymentId(
    target.deployment,
    command.serverUrl,
    command.token,
    deps,
    { nonInteractive: true },
  );

  const preview = await requestReleasePreviewRequired(deps, {
    blockOnFingerprintMismatch: command.allowFingerprintMismatch !== true,
    deploymentId,
    fingerprint,
    fingerprintEngine,
    platform,
    serverUrl: command.serverUrl,
    signed: command.privateKeyPath !== undefined,
    targetBinaryVersion,
    ...(command.token !== undefined ? { token: command.token } : {}),
  });

  const platformCheck = findReleasePreviewCheck(preview, "platform");
  const exitCode =
    command.nativeOnly === true
      ? preview.native_compatibility?.status === "yes" &&
        platformCheck?.status !== "blocked"
        ? 0
        : 1
      : preview.eligible
        ? 0
        : 1;

  attachReleaseCheckMeta(preview, {
    nativeOnly: command.nativeOnly === true,
    targetBinaryVersion,
  });
  return attachResultExitCode(preview, exitCode);
}
