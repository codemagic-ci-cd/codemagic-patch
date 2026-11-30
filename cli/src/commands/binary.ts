import {
  describeChainChange,
  describeDeliveryChange,
  type ChainChangeRelease,
  type DeliveryChangeRelease,
} from "@codemagic/patch-shared";
import {
  readStoreArtifact,
  readStoreArtifactWithEmbeddedTree,
  StoreArtifactError,
  type EmbeddedTreeFile,
  type StoreArtifactMetadata,
} from "@codemagic/patch-shared/store-artifact";

import { resolveReleasePlatform, type ReleasePlatform } from "../appPlatform";
import { authenticatedRequest } from "../authenticatedRequest";
import type {
  BinaryListCommand,
  BinaryRegisterCommand,
  BinaryRemoveCommand,
  DeploymentSelector,
} from "../commandTypes";
import {
  loadProjectConfig,
  type ProjectPlatformConfig,
  type ProjectPlatformConfigMap,
} from "../configStore";
import { writeNote } from "../notice";
import {
  formatBytes,
  isInteractiveOutput,
  isRecord,
} from "../output";
import { computePackageHashFromZipBuffer } from "../packageHash";
import {
  BinaryVersionConflictError,
  getProblemTypeSuffix,
  HttpProblemError,
  ServerFeatureUnavailableError,
} from "../problem-details";
import { releaseInspectWaitCommand } from "../releaseHints";
import type { ActionSummary } from "../resultView";
import {
  assertExplicitBinaryVersion,
  isExplicitBinaryVersion,
  resolveTargetBinaryVersion,
} from "../targetBinaryVersion";
import { createZipFromEntries } from "../zip";
import { assertMutationConfirmable } from "./mutationSafety";
import { resolveDeploymentId } from "./resolveNames";
import {
  buildApiUrl,
  canPromptOnStderr,
  type CommandDeps,
  DeclinedError,
  ensureReadableDirectory,
  ValidationError,
  withRequiredServerRoute,
} from "./shared";

export const BINARY_UNSUPPORTED_MESSAGE =
  "This server does not register binary versions (server too old). Upgrade the server to use `cmpatch binary register`.";

export const EMBEDDED_BUNDLE_UNSUPPORTED_MESSAGE =
  "This server does not register embedded bundles (server too old). Upgrade the server, or pass --embedded-bundle off to register the fingerprint alone.";

/** The first React Native SDK whose devices ask for a patch from the registered embedded bundle. */
export const EMBEDDED_BUNDLE_PATCH_SDK = "@codemagic/react-native-patch 0.9.0 or newer";

const EMBEDDED_BUNDLE_SKIPPED_MESSAGE =
  "This server does not register embedded bundles (server too old), so the fingerprint is registered alone and devices on this build get full bundles. Upgrade the server to register the embedded bundle.";

const NO_BUILD_RECORD_MESSAGE =
  "The artifact has no build record, so no embedded bundle is registered; devices on this build get full bundles.";

const NOT_IN_RECORD_MESSAGE =
  "The artifact's build record has no embedded bundle, so none is registered; devices on this build get full bundles.";

type ValueSource = "artifact" | "flag" | "project";

type RegisterWarning = {
  code:
    | "embedded_bundle_no_build_record"
    | "embedded_bundle_not_in_record"
    | "embedded_bundle_not_supported";
  detail: string;
};

type EmbeddedBundleUpload = {
  fileCount: number;
  packageHash: string;
  zip: Uint8Array;
};

type ResolvedRegistrationPayload = {
  artifactPlatform: "android" | "ios" | null;
  artifactSha256: string | null;
  binaryVersion: string;
  buildNumber: string | null;
  buildTime: string | null;
  checkoutCommit: string | null;
  checkoutDirty: boolean | null;
  embeddedBundle: EmbeddedBundleUpload | null;
  engine: string | null;
  fingerprint: string;
  fingerprintSource: ValueSource;
  notes: string[];
  projectVersionDiff: { flagVersion: string; projectVersion: string } | null;
  versionSource: ValueSource;
  warnings: RegisterWarning[];
};

type DeliveryReleaseRef = {
  id: string;
  release_label: string;
};

type DeliveryChange = {
  binary_version: string;
  fallback: {
    after: DeliveryReleaseRef | null;
    before: DeliveryReleaseRef | null;
  };
  head: {
    after: DeliveryReleaseRef | null;
    before: DeliveryReleaseRef | null;
  };
};

type ChainReleaseRef = DeliveryReleaseRef & { is_mandatory: boolean };

type ChainChange = {
  added: ChainReleaseRef[];
  binary_version: string;
  removed: ChainReleaseRef[];
};

type RegisterPresentationMeta = {
  appName: string | null;
  artifactPlatform: "android" | "ios" | null;
  binaryVersion: string;
  dryRun: boolean;
  embeddedBundle: EmbeddedBundleUpload | null;
  notes: string[];
  projectVersionDiff: { flagVersion: string; projectVersion: string } | null;
};

// CLI-only display notes ride on the response under a symbol: `--format json`
// leaves them out, and they survive the copy runCli makes to take `warnings` off.
const REGISTER_META = Symbol("binaryRegisterMeta");

export async function executeBinaryRegister(
  command: BinaryRegisterCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const isNonInteractive =
    command.nonInteractive === true || command.machineOutput === true;

  // A run that can neither skip nor answer the confirm fails here, before any
  // artifact read, git call or fingerprint computation.
  assertMutationConfirmable(deps, {
    commandName: "binary register",
    dryRun: command.dryRun,
    nonInteractive: isNonInteractive,
    yes: command.yes === true,
  });

  const resolveTarget = (platform: {
    platform?: "android" | "ios";
    platformSource?: "artifact" | "config" | "flag";
  }) =>
    resolveReleasePlatform(
      {
        deployment: command.deployment,
        machineOutput: command.machineOutput === true,
        nonInteractive: isNonInteractive || command.yes === true,
        ...platform,
        projectRoot: command.projectRoot,
        required:
          command.artifact === undefined &&
          (command.fingerprint === undefined ||
            command.targetBinaryVersion === undefined),
        resolveOptions: { nonInteractive: isNonInteractive || command.yes === true },
        serverUrl: command.serverUrl,
        ...(command.token !== undefined ? { token: command.token } : {}),
      },
      deps,
    );

  // A store artifact names its platform only once it is read; in project mode
  // the platform has to be settled before the project is read.
  let target: ReleasePlatform | undefined;
  if (command.artifact === undefined) {
    target = await resolveTarget({
      ...(command.platform !== undefined ? { platform: command.platform } : {}),
      ...(command.platformSource !== undefined
        ? { platformSource: command.platformSource }
        : {}),
    });
  }
  const resolved = await resolveRegistrationPayload(
    target?.platform !== undefined ? { ...command, platform: target.platform } : command,
    deps,
  );
  const projectApps = await loadProjectApps(command.projectRoot);
  assertAppMatchesArtifactPlatform(command, resolved.artifactPlatform, projectApps);
  if (target === undefined) {
    target = await resolveTarget(
      resolved.artifactPlatform !== null
        ? { platform: resolved.artifactPlatform, platformSource: "artifact" }
        : {},
    );
  }
  const platform = target.platform;

  const deploymentId = await resolveDeploymentId(
    target.deployment,
    command.serverUrl,
    command.token,
    deps,
    { nonInteractive: isNonInteractive || command.yes === true },
  );

  const sendRegister = async (options: {
    dryRun: boolean;
    force: boolean;
    previewToken?: string;
  }): Promise<unknown> => {
    const body: Record<string, unknown> = {
      dry_run: options.dryRun,
      fingerprint: resolved.fingerprint,
      fingerprint_source: resolved.fingerprintSource,
      force: options.force,
      version_source: resolved.versionSource,
    };
    if (!options.dryRun && options.previewToken !== undefined) {
      body.preview_token = options.previewToken;
    }
    if (resolved.engine !== null) {
      body.engine = resolved.engine;
    }
    if (resolved.buildNumber !== null) {
      body.build_number = resolved.buildNumber;
    }
    if (resolved.buildTime !== null) {
      body.build_time = resolved.buildTime;
    }
    if (resolved.artifactSha256 !== null) {
      body.artifact_sha256 = resolved.artifactSha256;
    }
    if (resolved.checkoutCommit !== null) {
      body.checkout_commit = resolved.checkoutCommit;
    }
    if (resolved.checkoutDirty !== null) {
      body.checkout_dirty = resolved.checkoutDirty;
    }
    if (resolved.embeddedBundle !== null) {
      body.embedded_package_hash = resolved.embeddedBundle.packageHash;
    }
    if (platform !== undefined) {
      body.platform = platform;
    }

    return withRequiredServerRoute(
      authenticatedRequest(deps, {
        init: {
          ...registerRequestBody(
            body,
            options.dryRun ? null : resolved.embeddedBundle,
          ),
          method: "PUT",
        },
        serverUrl: command.serverUrl,
        token: command.token,
        url: buildApiUrl(
          command.serverUrl,
          `/v1/deployments/${encodeURIComponent(deploymentId)}/binary-versions/${encodeURIComponent(resolved.binaryVersion)}`,
        ),
      }),
      BINARY_UNSUPPORTED_MESSAGE,
      command.serverUrl,
    );
  };

  const attachMeta = (response: unknown): unknown => {
    if (!isRecord(response)) {
      return response;
    }
    const result: Record<PropertyKey, unknown> =
      resolved.warnings.length > 0
        ? {
            ...response,
            warnings: [
              ...(Array.isArray(response.warnings) ? response.warnings : []),
              ...resolved.warnings,
            ],
          }
        : response;
    const meta: RegisterPresentationMeta = {
      appName:
        command.deployment.appName ??
        [projectApps.ios, projectApps.android].find(
          (config) => config?.app !== undefined && selectsApp(command.deployment, config),
        )?.app ??
        null,
      artifactPlatform: resolved.artifactPlatform,
      binaryVersion: resolved.binaryVersion,
      dryRun: command.dryRun,
      embeddedBundle: resolved.embeddedBundle,
      notes: notesWithEmbeddedBundle(resolved),
      projectVersionDiff: resolved.projectVersionDiff,
    };
    result[REGISTER_META] = meta;
    return result;
  };

  // A registration that carries a bundle is previewed first, also under --yes:
  // the answer shows whether the server registers embedded bundles, and a 409
  // arrives before the bundle is sent.
  const sendPreview = async (force: boolean): Promise<unknown> => {
    const preview = await sendRegister({ dryRun: true, force });
    if (resolved.embeddedBundle !== null && !registersEmbeddedBundles(preview)) {
      if (command.embeddedBundle === "on") {
        throw embeddedBundleUnsupportedError(command.serverUrl);
      }
      // The default drops the bundle for the rest of the run and registers the fingerprint alone.
      resolved.embeddedBundle = null;
      resolved.warnings.push({
        code: "embedded_bundle_not_supported",
        detail: EMBEDDED_BUNDLE_SKIPPED_MESSAGE,
      });
    }
    return preview;
  };

  if (command.dryRun) {
    try {
      return attachMeta(await sendPreview(command.force));
    } catch (error) {
      throw enhanceBinaryConflictError(error, resolved);
    }
  }

  if (command.yes === true) {
    try {
      if (resolved.embeddedBundle !== null) {
        await sendPreview(command.force);
      }
      // The preview token is not sent: a pipeline does not fail because
      // delivery moved between two of its own requests.
      return attachMeta(
        await sendRegister({ dryRun: false, force: command.force }),
      );
    } catch (error) {
      throw enhanceBinaryConflictError(error, resolved);
    }
  }

  // Interactive terminal without --yes: dry-run first, show consequences, then
  // confirm before mutating. If delivery changes between preview and confirm,
  // refresh the preview and re-confirm rather than writing blind.
  let effectiveForce = command.force;
  for (;;) {
    let preview: unknown;
    try {
      preview = await sendPreview(effectiveForce);
    } catch (error) {
      if (
        !effectiveForce &&
        isRegistrationConflictError(error) &&
        canPromptOnStderr(deps, isNonInteractive) &&
        deps.confirm !== undefined
      ) {
        const replaceConfirmed = await promptReplaceConflict(
          deps,
          error,
          resolved,
        );
        if (!replaceConfirmed) {
          throw new DeclinedError("Aborted: binary register was not confirmed.");
        }
        effectiveForce = true;
        continue;
      }
      throw enhanceBinaryConflictError(error, resolved);
    }

    writeRegisterPreviewNote(deps, preview, resolved, deploymentId);

    // assertMutationConfirmable already required deps.confirm on this path.
    const confirmed = await deps.confirm!({
      initial: false,
      message: `Proceed with binary register for ${resolved.binaryVersion}?`,
    });
    if (!confirmed) {
      throw new DeclinedError("Aborted: binary register was not confirmed.");
    }

    try {
      return attachMeta(
        await sendRegister({
          dryRun: false,
          force: effectiveForce,
          previewToken: readPreviewToken(preview),
        }),
      );
    } catch (error) {
      if (isPreviewChangedConflictError(error)) {
        if (deps.stderr !== undefined && isInteractiveOutput(deps.stderr)) {
          writeNote(
            deps.stderr,
            `Delivery for binary version ${resolved.binaryVersion} changed since the preview.`,
            ["Refreshing the preview before confirming again."],
          );
        }
        continue;
      }
      if (
        !effectiveForce &&
        isRegistrationConflictError(error) &&
        canPromptOnStderr(deps, isNonInteractive) &&
        deps.confirm !== undefined
      ) {
        const replaceConfirmed = await promptReplaceConflict(
          deps,
          error,
          resolved,
        );
        if (!replaceConfirmed) {
          throw new DeclinedError("Aborted: binary register was not confirmed.");
        }
        effectiveForce = true;
        continue;
      }
      throw enhanceBinaryConflictError(error, resolved);
    }
  }
}

/** JSON, or `metadata` then `embedded_bundle` as multipart when a bundle is sent. */
function registerRequestBody(
  body: Record<string, unknown>,
  embeddedBundle: EmbeddedBundleUpload | null,
): { body: FormData | string; headers?: Record<string, string> } {
  if (embeddedBundle === null) {
    return {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    };
  }

  const form = new FormData();
  form.set("metadata", JSON.stringify(body));
  form.set(
    "embedded_bundle",
    new Blob([embeddedBundle.zip], { type: "application/zip" }),
    "embedded-bundle.zip",
  );
  return { body: form };
}

/** A server without embedded bundles answers without the record's embedded keys. */
function registersEmbeddedBundles(preview: unknown): boolean {
  return (
    isRecord(preview) &&
    isRecord(preview.binary_version) &&
    "embedded_package_hash" in preview.binary_version
  );
}

function embeddedBundleUnsupportedError(
  serverUrl: string,
): ServerFeatureUnavailableError {
  return new ServerFeatureUnavailableError(
    new HttpProblemError(
      {
        detail: EMBEDDED_BUNDLE_UNSUPPORTED_MESSAGE,
        reason: "embedded_bundle_not_supported",
        title: "Not supported by this server",
      },
      200,
      serverUrl,
    ),
    EMBEDDED_BUNDLE_UNSUPPORTED_MESSAGE,
  );
}

/** The resolved notes, plus the artifact's embedded bundle while it is still sent. */
function notesWithEmbeddedBundle(resolved: ResolvedRegistrationPayload): string[] {
  const bundle = resolved.embeddedBundle;
  return bundle === null
    ? resolved.notes
    : [
        ...resolved.notes,
        `embedded bundle from artifact: ${formatFileCount(bundle.fileCount)}, ${formatBytes(bundle.zip.length)}`,
      ];
}

export async function executeBinaryList(
  command: BinaryListCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const deploymentId = await resolveDeploymentId(
    command.deployment,
    command.serverUrl,
    command.token,
    deps,
  );

  return withRequiredServerRoute(
    authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl: command.serverUrl,
      token: command.token,
      url: buildApiUrl(
        command.serverUrl,
        `/v1/deployments/${encodeURIComponent(deploymentId)}/binary-versions`,
      ),
    }),
    BINARY_UNSUPPORTED_MESSAGE,
    command.serverUrl,
  );
}

export async function executeBinaryRemove(
  command: BinaryRemoveCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const isNonInteractive =
    command.nonInteractive === true || command.machineOutput === true;

  assertMutationConfirmable(deps, {
    commandName: "binary remove",
    dryRun: command.dryRun,
    nonInteractive: isNonInteractive,
    yes: command.yes === true,
  });

  const deploymentId = await resolveDeploymentId(
    command.deployment,
    command.serverUrl,
    command.token,
    deps,
    { nonInteractive: isNonInteractive || command.yes === true },
  );

  const sendRemove = (options: {
    dryRun: boolean;
    previewToken?: string;
  }): Promise<unknown> => {
    const query = new URLSearchParams();
    if (options.dryRun) {
      query.set("dry_run", "true");
    } else if (options.previewToken !== undefined) {
      query.set("preview_token", options.previewToken);
    }
    const querySuffix = query.size > 0 ? `?${query.toString()}` : "";
    return withRequiredServerRoute(
      authenticatedRequest(deps, {
        init: { method: "DELETE" },
        serverUrl: command.serverUrl,
        token: command.token,
        url: buildApiUrl(
          command.serverUrl,
          `/v1/deployments/${encodeURIComponent(deploymentId)}/binary-versions/${encodeURIComponent(command.targetBinaryVersion)}${querySuffix}`,
        ),
      }),
      BINARY_UNSUPPORTED_MESSAGE,
      command.serverUrl,
    );
  };

  if (command.dryRun) {
    return sendRemove({ dryRun: true });
  }

  if (command.yes === true) {
    if (command.previewToken === undefined) {
      return sendRemove({ dryRun: false });
    }
    // A stale token is the caller's to re-check: no retry without it.
    try {
      return await sendRemove({
        dryRun: false,
        previewToken: command.previewToken,
      });
    } catch (error) {
      throw withStalePreviewTokenHint(error, command.targetBinaryVersion);
    }
  }

  for (;;) {
    const preview = await sendRemove({ dryRun: true });
    if (deps.stderr !== undefined && isInteractiveOutput(deps.stderr)) {
      const lines = [
        ...formatResponseDeliveryLines(preview),
        ...formatRemovedRegistrationLines(preview, command.targetBinaryVersion),
        `deploymentId: ${deploymentId}`,
        `binaryVersion: ${command.targetBinaryVersion}`,
      ];
      writeNote(
        deps.stderr,
        `binary remove will remove ${command.targetBinaryVersion}:`,
        lines,
      );
    }

    // assertMutationConfirmable already required deps.confirm on this path.
    const confirmed = await deps.confirm!({
      initial: false,
      message: `Proceed with binary remove for ${command.targetBinaryVersion}?`,
    });
    if (!confirmed) {
      throw new DeclinedError("Aborted: binary remove was not confirmed.");
    }

    try {
      return await sendRemove({
        dryRun: false,
        previewToken: readPreviewToken(preview),
      });
    } catch (error) {
      if (isPreviewChangedConflictError(error)) {
        if (deps.stderr !== undefined && isInteractiveOutput(deps.stderr)) {
          writeNote(
            deps.stderr,
            `Delivery for binary version ${command.targetBinaryVersion} changed since the preview.`,
            ["Refreshing the preview before confirming again."],
          );
        }
        continue;
      }
      throw error;
    }
  }
}

function withStalePreviewTokenHint(
  error: unknown,
  binaryVersion: string,
): unknown {
  if (!isPreviewChangedConflictError(error)) {
    return error;
  }
  return new HttpProblemError(
    {
      ...error.problem,
      hint: `Nothing was removed. Run \`cmpatch binary remove --target-binary-version ${binaryVersion} --dry-run --format json\` again with the same deployment flags, review the changes, then pass its new preview_token.`,
    },
    error.responseStatus,
    error.serverUrl,
  );
}

function formatRemovedRegistrationLines(
  response: unknown,
  binaryVersion: string,
): string[] {
  const lines = [
    `The next new release for ${binaryVersion} will infer a fingerprint again.`,
  ];
  const previous =
    isRecord(response) && isRecord(response.previous) ? response.previous : null;
  if (typeof previous?.embedded_package_hash === "string") {
    lines.push(
      `The registered embedded bundle (${previous.embedded_package_hash}) is removed with it.`,
    );
  }
  return lines;
}

export function formatDeliveryChangeLines(
  changes: readonly DeliveryChange[],
): string[] {
  if (changes.length === 0) {
    return ["no release changes"];
  }

  return changes.map((change) =>
    describeDeliveryChange({
      binaryVersion: change.binary_version,
      fallback: {
        after: toDeliveryChangeRelease(change.fallback.after),
        before: toDeliveryChangeRelease(change.fallback.before),
      },
      head: {
        after: toDeliveryChangeRelease(change.head.after),
        before: toDeliveryChangeRelease(change.head.before),
      },
    }),
  );
}

function formatResponseDeliveryLines(response: unknown): string[] {
  const changes = readDeliveryChanges(response);
  const lines = [
    ...(changes.length > 0 ? formatDeliveryChangeLines(changes) : []),
    ...readChainChanges(response).flatMap((change) =>
      describeChainChange({
        added: change.added.map(toChainChangeRelease),
        binaryVersion: change.binary_version,
        removed: change.removed.map(toChainChangeRelease),
      }),
    ),
  ];
  return lines.length > 0 ? lines : ["no release changes"];
}

function toDeliveryChangeRelease(
  ref: DeliveryReleaseRef | null,
): DeliveryChangeRelease | null {
  return ref === null ? null : { id: ref.id, label: ref.release_label };
}

function toChainChangeRelease(ref: ChainReleaseRef): ChainChangeRelease {
  return { id: ref.id, isMandatory: ref.is_mandatory, label: ref.release_label };
}

export function summarizeBinaryRegister(
  result: unknown,
  command: BinaryRegisterCommand,
): ActionSummary | null {
  if (!isRecord(result)) {
    return null;
  }

  const meta = (result as Record<PropertyKey, unknown>)[REGISTER_META] as
    | RegisterPresentationMeta
    | undefined;
  const record = isRecord(result.binary_version) ? result.binary_version : null;
  const previous = isRecord(result.previous) ? result.previous : null;
  const version =
    meta?.binaryVersion ??
    (typeof record?.binary_version === "string"
      ? record.binary_version
      : command.targetBinaryVersion ?? "binary version");
  const outcome = typeof result.result === "string" ? result.result : "registered";
  const details: string[] = [...formatResponseDeliveryLines(result)];
  const bundleReconcileLine = formatBundleReconcileLine(result, version);
  if (bundleReconcileLine !== null) {
    details.push(bundleReconcileLine);
  }

  if (previous !== null && outcome === "replaced") {
    const replacementLine = formatReplacedBuildLine(previous);
    if (replacementLine !== null) {
      details.push(replacementLine);
    }
  }

  if (meta?.projectVersionDiff !== null && meta?.projectVersionDiff !== undefined) {
    details.push(
      `Using --target-binary-version ${meta.projectVersionDiff.flagVersion} (project has ${meta.projectVersionDiff.projectVersion}).`,
    );
  }
  for (const note of meta?.notes ?? []) {
    details.push(note);
  }
  if (meta?.appName != null) {
    details.push(`app: ${meta.appName}`);
  }
  if (meta?.artifactPlatform != null) {
    details.push(`platform: ${meta.artifactPlatform}`);
  }
  if (record !== null) {
    if (typeof record.fingerprint === "string") {
      details.push(`fingerprint: ${record.fingerprint}`);
    }
    if (typeof record.engine === "string") {
      details.push(`engine: ${record.engine}`);
    }
    const embeddedLine = formatEmbeddedBundleLine(record, meta?.embeddedBundle ?? null);
    if (embeddedLine !== null) {
      details.push(embeddedLine);
      if (meta?.embeddedBundle != null) {
        details.push(
          `Devices on this build ask for a patch from the embedded bundle only if it was built with ${EMBEDDED_BUNDLE_PATCH_SDK}.`,
        );
      }
    }
    if (typeof record.build_number === "string") {
      details.push(`buildNumber: ${record.build_number}`);
    }
    if (typeof record.deployment_id === "string") {
      details.push(`deploymentId: ${record.deployment_id}`);
    }
  }

  const jobReleaseId = readJobReleaseId(result);
  const summary = command.dryRun
    ? outcome === "replaced"
      ? `Dry run: would replace binary version ${version}`
      : outcome === "unchanged"
        ? `Dry run: binary version ${version} already has this fingerprint${meta?.embeddedBundle != null ? " and embedded bundle" : ""}`
        : `Dry run: would register binary version ${version}`
    : outcome === "replaced"
      ? `Replaced binary version ${version}`
      : outcome === "unchanged"
        ? `Binary version ${version} unchanged`
        : `Registered binary version ${version}`;

  return {
    details,
    ...(jobReleaseId !== null && !command.dryRun
      ? {
          hint: `Wait for the reconcile job with \`${releaseInspectWaitCommand(jobReleaseId)}\`.`,
        }
      : {}),
    summary,
  };
}

export function summarizeBinaryRemove(
  result: unknown,
  command: BinaryRemoveCommand,
): ActionSummary | null {
  if (!isRecord(result)) {
    return null;
  }

  const previewToken = command.dryRun ? readPreviewToken(result) : undefined;
  const details = [
    ...formatResponseDeliveryLines(result),
    ...formatRemovedRegistrationLines(result, command.targetBinaryVersion),
    ...(previewToken !== undefined
      ? [`preview token: ${previewToken} (remove only if this still holds: --yes --preview-token <token>)`]
      : []),
  ];
  const jobReleaseId = readJobReleaseId(result);

  return {
    details,
    ...(jobReleaseId !== null && !command.dryRun
      ? {
          hint: `Wait for the reconcile job with \`${releaseInspectWaitCommand(jobReleaseId)}\`.`,
        }
      : {}),
    summary: command.dryRun
      ? `Dry run: would remove binary version ${command.targetBinaryVersion}`
      : `Removed binary version ${command.targetBinaryVersion}`,
  };
}

export function formatBinaryListRow(entry: Record<string, unknown>): string[] {
  const registeredBy =
    typeof entry.registered_by_email === "string"
      ? entry.registered_by_email
      : typeof entry.registered_by === "string"
        ? entry.registered_by
        : null;
  const updatedAt =
    typeof entry.updated_at === "string" ? entry.updated_at : null;
  const registered =
    registeredBy !== null && updatedAt !== null
      ? `${registeredBy} (${updatedAt})`
      : updatedAt ?? "-";
  const currentRelease = isRecord(entry.current_release)
    ? typeof entry.current_release.release_label === "string"
      ? entry.current_release.release_label
      : "-"
    : "-";

  return [
    readTextCell(entry.binary_version),
    readTextCell(entry.platform),
    readTextCell(entry.fingerprint),
    readTextCell(entry.source),
    readTextCell(entry.engine),
    readTextCell(entry.build_number),
    readTextCell(entry.build_time),
    typeof entry.embedded_package_hash === "string"
      ? typeof entry.embedded_bundle_size === "number"
        ? `${entry.embedded_package_hash} (${formatBytes(entry.embedded_bundle_size)})`
        : entry.embedded_package_hash
      : "-",
    registered,
    currentRelease,
  ];
}

/**
 * The embedded bundle of a record: the server's size and file count, or the
 * local ones on a dry run, where the server has not seen the bytes.
 */
function formatEmbeddedBundleLine(
  record: Record<string, unknown>,
  local: EmbeddedBundleUpload | null,
): string | null {
  if (typeof record.embedded_package_hash !== "string") {
    return null;
  }
  const size =
    typeof record.embedded_bundle_size === "number"
      ? record.embedded_bundle_size
      : local?.packageHash === record.embedded_package_hash
        ? local.zip.length
        : null;
  const fileCount =
    typeof record.embedded_file_count === "number"
      ? record.embedded_file_count
      : local?.packageHash === record.embedded_package_hash
        ? local.fileCount
        : null;
  const parts = [
    fileCount === null ? null : formatFileCount(fileCount),
    size === null ? null : formatBytes(size),
  ].filter((part): part is string => part !== null);
  return `embeddedPackageHash: ${record.embedded_package_hash}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}

/** What the registration does for the embedded bundle, from `bundle_reconcile`. */
function formatBundleReconcileLine(
  response: unknown,
  binaryVersion: string,
): string | null {
  if (!isRecord(response)) {
    return null;
  }
  switch (response.bundle_reconcile) {
    case "scheduled": {
      const release =
        isRecord(response.reconcile) && isRecord(response.reconcile.release)
          ? response.reconcile.release
          : null;
      const label =
        typeof release?.release_label === "string" ? release.release_label : null;
      return label === null
        ? "A reconcile job builds a patch from the embedded bundle to the current release."
        : `A reconcile job builds a patch from the embedded bundle to ${label}.`;
    }
    case "head_older_than_build":
      return `No patch from the embedded bundle yet: the current release of ${binaryVersion} is older than this build. The next release gets one.`;
    case "no_head":
      return `No patch from the embedded bundle yet: ${binaryVersion} has no release. Its first release gets one.`;
    default:
      return null;
  }
}

function formatFileCount(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}

async function resolveRegistrationPayload(
  command: BinaryRegisterCommand,
  deps: CommandDeps,
): Promise<ResolvedRegistrationPayload> {
  if (command.artifact !== undefined) {
    return resolveFromArtifact(command);
  }

  if (
    command.fingerprint !== undefined &&
    command.targetBinaryVersion !== undefined
  ) {
    assertExplicitBinaryVersion(command.targetBinaryVersion);
    return {
      artifactPlatform: null,
      artifactSha256: null,
      binaryVersion: command.targetBinaryVersion,
      buildNumber: null,
      buildTime: null,
      checkoutCommit: null,
      checkoutDirty: null,
      embeddedBundle: null,
      engine: null,
      fingerprint: command.fingerprint,
      fingerprintSource: "flag",
      notes: [],
      projectVersionDiff: null,
      versionSource: "flag",
      warnings: [],
    };
  }

  // Settled before this by the flag, the app or project config, or asked for.
  const platform = command.platform!;
  const projectRoot = await ensureReadableDirectory(
    deps,
    command.projectRoot,
    "project root",
  );

  let binaryVersion: string;
  let versionSource: ValueSource;
  let projectVersionDiff: { flagVersion: string; projectVersion: string } | null =
    null;

  if (command.targetBinaryVersion !== undefined) {
    assertExplicitBinaryVersion(command.targetBinaryVersion);
    binaryVersion = command.targetBinaryVersion;
    versionSource = "flag";
    try {
      const detected = await resolveTargetBinaryVersion(deps, {
        platform,
        projectRoot,
      });
      if (detected !== binaryVersion) {
        projectVersionDiff = {
          flagVersion: binaryVersion,
          projectVersion: detected,
        };
      }
    } catch {
      // Explicit --target-binary-version wins even if the native project files
      // cannot be parsed for a version comparison.
    }
  } else {
    binaryVersion = await detectProjectBinaryVersion(deps, platform, projectRoot);
    if (!isExplicitBinaryVersion(binaryVersion)) {
      throw new ValidationError(
        `The project's version "${binaryVersion}" is not an exact version like 1.2.0. Pass --target-binary-version.`,
      );
    }
    versionSource = "project";
  }

  if (command.fingerprint !== undefined) {
    return {
      artifactPlatform: null,
      artifactSha256: null,
      binaryVersion,
      buildNumber: null,
      buildTime: null,
      checkoutCommit: null,
      checkoutDirty: null,
      embeddedBundle: null,
      engine: null,
      fingerprint: command.fingerprint,
      fingerprintSource: "flag",
      notes: [],
      projectVersionDiff,
      versionSource,
      warnings: [],
    };
  }

  const gitState = await assertCleanCheckoutIfRequired(
    deps,
    projectRoot,
    command.allowDirty === true,
  );
  const details = await deps.computeFingerprintDetails({
    platform,
    projectRoot,
  });

  return {
    artifactPlatform: null,
    artifactSha256: null,
    binaryVersion,
    buildNumber: null,
    buildTime: null,
    checkoutCommit: gitState.commit,
    checkoutDirty: gitState.dirty,
    embeddedBundle: null,
    engine:
      typeof details.engine === "string" && details.engine.length > 0
        ? details.engine
        : null,
    fingerprint: details.fingerprint,
    fingerprintSource: "project",
    notes: gitState.notes,
    projectVersionDiff,
    versionSource,
    warnings: [],
  };
}

async function resolveFromArtifact(
  command: BinaryRegisterCommand,
): Promise<ResolvedRegistrationPayload> {
  const artifactPath = command.artifact!;
  const withEmbeddedBundle = command.embeddedBundle !== "off";
  let metadata: StoreArtifactMetadata;
  let embeddedBundle: EmbeddedBundleUpload | null = null;
  try {
    if (withEmbeddedBundle) {
      const read = await readStoreArtifactWithEmbeddedTree(artifactPath);
      metadata = read;
      if (read.embeddedTree !== null && read.embeddedPackageHash !== null) {
        embeddedBundle = zipEmbeddedTree(
          artifactPath,
          read.embeddedTree,
          read.embeddedPackageHash,
        );
      }
    } else {
      metadata = await readStoreArtifact(artifactPath);
    }
  } catch (error) {
    if (error instanceof StoreArtifactError) {
      throw new ValidationError(`${error.code}: ${error.message}`);
    }
    throw error;
  }
  const warnings: RegisterWarning[] =
    !withEmbeddedBundle || embeddedBundle !== null
      ? []
      : [
          metadata.metadataPresent
            ? { code: "embedded_bundle_not_in_record", detail: NOT_IN_RECORD_MESSAGE }
            : { code: "embedded_bundle_no_build_record", detail: NO_BUILD_RECORD_MESSAGE },
        ];

  if (!isExplicitBinaryVersion(metadata.binaryVersion)) {
    throw new ValidationError(
      `The artifact's version "${metadata.binaryVersion}" is not an exact version like 1.2.0, so it cannot be registered.`,
    );
  }

  if (
    command.targetBinaryVersion !== undefined &&
    command.targetBinaryVersion !== metadata.binaryVersion
  ) {
    throw new ValidationError(
      `--target-binary-version (${command.targetBinaryVersion}) does not match the artifact's binary version (${metadata.binaryVersion}). Remove the flag or pass the matching artifact.`,
    );
  }

  if (metadata.metadataPresent) {
    if (metadata.fingerprint === null) {
      throw new ValidationError(
        "The store artifact contains CodemagicPatchBuild.json with a null fingerprint; there is no fingerprint to register and no fallback.",
      );
    }

    if (
      command.fingerprint !== undefined &&
      command.fingerprint !== metadata.fingerprint
    ) {
      throw new ValidationError(
        `--fingerprint (${command.fingerprint}) does not match the artifact's fingerprint (${metadata.fingerprint}). Remove the flag or pass the matching artifact.`,
      );
    }

    return {
      artifactPlatform: metadata.platform,
      artifactSha256: metadata.sha256,
      binaryVersion: metadata.binaryVersion,
      buildNumber: metadata.buildNumber,
      buildTime:
        metadata.buildTime === null
          ? null
          : new Date(metadata.buildTime).toISOString(),
      checkoutCommit: null,
      checkoutDirty: null,
      embeddedBundle,
      engine: metadata.fingerprintEngine,
      fingerprint: metadata.fingerprint,
      fingerprintSource: "artifact",
      notes: ["fingerprint from artifact"],
      projectVersionDiff: null,
      versionSource: "artifact",
      warnings,
    };
  }

  // No CodemagicPatchBuild.json in the artifact.
  if (command.fingerprint !== undefined) {
    return {
      artifactPlatform: metadata.platform,
      artifactSha256: metadata.sha256,
      binaryVersion: metadata.binaryVersion,
      buildNumber: metadata.buildNumber,
      buildTime: null,
      checkoutCommit: null,
      checkoutDirty: null,
      embeddedBundle: null,
      engine: null,
      fingerprint: command.fingerprint,
      fingerprintSource: "flag",
      notes: [
        "The artifact has no build record (CodemagicPatchBuild.json). Run `cmpatch wire` so future builds embed one.",
      ],
      projectVersionDiff: null,
      versionSource: "artifact",
      warnings,
    };
  }

  // The checkout may not be the commit this build came from, so it never stands in.
  throw new ValidationError(
    `${artifactPath} has no build record (CodemagicPatchBuild.json), so its fingerprint cannot be read from it and it has no embedded bundle to register. To register this build's fingerprint, run from the commit it was built from with --platform ${metadata.platform} --target-binary-version ${metadata.binaryVersion} in place of --artifact, or add --fingerprint <hash> with the value \`cmpatch fingerprint --platform ${metadata.platform}\` prints at that commit. A build made with @codemagic/react-native-patch 0.8.0 or newer and its build metadata step carries the record.`,
  );
}

/**
 * Refuses an `--app` that this project's config assigns to the other platform
 * only. An app may record no platform, so a first registration in the wrong
 * app would otherwise be accepted.
 */
function assertAppMatchesArtifactPlatform(
  command: BinaryRegisterCommand,
  artifactPlatform: "android" | "ios" | null,
  apps: ProjectPlatformConfigMap,
): void {
  if (artifactPlatform === null) {
    return;
  }
  const otherPlatform = artifactPlatform === "ios" ? "android" : "ios";
  const names = (config: ProjectPlatformConfig | undefined) =>
    selectsApp(command.deployment, config);
  if (names(apps[otherPlatform]) && !names(apps[artifactPlatform])) {
    const app = command.deployment.appName ?? command.deployment.appId;
    throw new ValidationError(
      `${app} is this project's ${otherPlatform} app, and ${command.artifact} is an ${artifactPlatform} build. Pass the ${artifactPlatform} app with --app, or leave --app out to use the project's.`,
    );
  }
}

/** The project's per-platform apps; none when the config cannot be read, which is not this command's failure to report. */
async function loadProjectApps(projectRoot: string): Promise<ProjectPlatformConfigMap> {
  try {
    return (await loadProjectConfig(projectRoot)).apps ?? {};
  } catch {
    return {};
  }
}

function selectsApp(
  selector: DeploymentSelector,
  config: ProjectPlatformConfig | undefined,
): boolean {
  return (
    config !== undefined &&
    ((selector.appName !== undefined && selector.appName === config.app) ||
      (selector.appId !== undefined && selector.appId === config.appId))
  );
}

/**
 * Zips the extracted tree as a release bundle is zipped and checks that it
 * hashes to the record's `embeddedPackageHash`: what the server computes from
 * the upload is then what was checked here.
 */
function zipEmbeddedTree(
  artifactPath: string,
  tree: readonly EmbeddedTreeFile[],
  recordedHash: string,
): EmbeddedBundleUpload {
  const zip = createZipFromEntries(tree);
  const packageHash = computePackageHashFromZipBuffer(zip);
  if (packageHash !== recordedHash) {
    throw new StoreArtifactError(
      "embedded-package-hash-mismatch",
      artifactPath,
      `the embedded bundle hashes to ${packageHash}, not to the build record's embeddedPackageHash ${recordedHash}`,
    );
  }
  return { fileCount: tree.length, packageHash, zip };
}

async function detectProjectBinaryVersion(
  deps: CommandDeps,
  platform: "android" | "ios",
  projectRoot: string,
): Promise<string> {
  try {
    return await resolveTargetBinaryVersion(deps, { platform, projectRoot });
  } catch (error) {
    if (!(error instanceof ValidationError)) {
      throw error;
    }
    // The detector suggests release-only flags; this command accepts neither.
    const detail = error.message.replace(/\s+(?:Pass|Select) --.*$/su, "");
    throw new ValidationError(
      `${detail} Pass --target-binary-version, or --artifact <path> to read the version from the built app.`,
    );
  }
}

async function assertCleanCheckoutIfRequired(
  deps: Pick<CommandDeps, "runCommand">,
  projectRoot: string,
  allowDirty: boolean,
): Promise<{ commit: string | null; dirty: boolean | null; notes: string[] }> {
  const gitState = await readCheckoutGitState(deps, projectRoot);
  if (gitState.dirty === true && !allowDirty) {
    throw new ValidationError(
      "The working tree has uncommitted changes, so the computed fingerprint may not match the store build. Commit or stash your changes, or re-run with --allow-dirty.",
    );
  }
  return {
    ...gitState,
    notes:
      gitState.dirty === null && !allowDirty
        ? [
            `Could not read the git state of ${projectRoot}, so the uncommitted-changes check was skipped.`,
          ]
        : [],
  };
}

async function readCheckoutGitState(
  deps: Pick<CommandDeps, "runCommand">,
  projectRoot: string,
): Promise<{ commit: string | null; dirty: boolean | null }> {
  let statusResult: Awaited<ReturnType<CommandDeps["runCommand"]>>;
  try {
    statusResult = await deps.runCommand(
      "git",
      ["status", "--porcelain"],
      { cwd: projectRoot },
    );
  } catch {
    return { commit: null, dirty: null };
  }

  if (statusResult.exitCode !== 0) {
    return { commit: null, dirty: null };
  }

  const dirty = statusResult.stdout.trim().length > 0;
  let commit: string | null = null;
  try {
    const revResult = await deps.runCommand(
      "git",
      ["rev-parse", "HEAD"],
      { cwd: projectRoot },
    );
    if (revResult.exitCode === 0) {
      const trimmed = revResult.stdout.trim();
      if (trimmed.length > 0) {
        commit = trimmed;
      }
    }
  } catch {
    commit = null;
  }

  return { commit, dirty };
}

function writeRegisterPreviewNote(
  deps: CommandDeps,
  preview: unknown,
  resolved: ResolvedRegistrationPayload,
  deploymentId: string,
): void {
  if (deps.stderr === undefined || !isInteractiveOutput(deps.stderr)) {
    return;
  }

  const lines: string[] = [...formatResponseDeliveryLines(preview)];
  const bundleReconcileLine = formatBundleReconcileLine(
    preview,
    resolved.binaryVersion,
  );
  if (bundleReconcileLine !== null) {
    lines.push(bundleReconcileLine);
  }
  if (isRecord(preview) && isRecord(preview.previous)) {
    const outcome = typeof preview.result === "string" ? preview.result : null;
    if (outcome === "replaced") {
      const replacedLine = formatReplacedBuildLine(preview.previous);
      if (replacedLine !== null) {
        lines.push(replacedLine);
      }
    }
  }
  if (resolved.projectVersionDiff !== null) {
    lines.push(
      `targetBinaryVersion: ${resolved.projectVersionDiff.flagVersion} (overrides project version ${resolved.projectVersionDiff.projectVersion})`,
    );
  }
  for (const note of notesWithEmbeddedBundle(resolved)) {
    lines.push(note);
  }
  lines.push(`deploymentId: ${deploymentId}`);
  if (resolved.artifactPlatform !== null) {
    lines.push(`platform: ${resolved.artifactPlatform}`);
  }
  lines.push(`binaryVersion: ${resolved.binaryVersion}`);
  lines.push(`fingerprint: ${resolved.fingerprint}`);
  if (resolved.engine !== null) {
    lines.push(`engine: ${resolved.engine}`);
  }
  if (resolved.embeddedBundle !== null) {
    lines.push(`embeddedPackageHash: ${resolved.embeddedBundle.packageHash}`);
  }
  if (resolved.buildNumber !== null) {
    lines.push(`buildNumber: ${resolved.buildNumber}`);
  }

  writeNote(
    deps.stderr,
    `binary register will update ${resolved.binaryVersion}:`,
    lines,
  );
}

async function promptReplaceConflict(
  deps: CommandDeps,
  error: HttpProblemError,
  resolved: ResolvedRegistrationPayload,
): Promise<boolean> {
  return deps.confirm!({
    initial: false,
    message: [
      ...registrationConflictLines(error, resolved),
      "Replace the stored registration (--force)?",
    ].join("\n"),
  });
}

/** Which build is registered, what differs, and both values. */
function registrationConflictLines(
  error: HttpProblemError,
  resolved: ResolvedRegistrationPayload,
): string[] {
  if (error.problem.reason === "registered_embedded_bundle_differs") {
    return embeddedBundleConflictLines(error, resolved);
  }
  const stored = isRecord(error.problem.stored) ? error.problem.stored : null;
  const storedFingerprint =
    typeof error.problem.stored_fingerprint === "string"
      ? error.problem.stored_fingerprint
      : typeof stored?.fingerprint === "string"
        ? stored.fingerprint
        : null;
  const storedEngine =
    typeof error.problem.stored_engine === "string"
      ? error.problem.stored_engine
      : typeof stored?.engine === "string"
        ? stored.engine
        : null;
  const storedBuild =
    typeof stored?.build_number === "string" ? stored.build_number : null;
  const storedMeta = [
    storedBuild !== null ? `build ${storedBuild}` : null,
    storedEngine,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");
  const incomingMeta = [
    resolved.buildNumber !== null ? `build ${resolved.buildNumber}` : null,
    resolved.engine,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");

  const registered = `Binary version ${resolved.binaryVersion} is registered${storedBuild !== null ? ` from build ${storedBuild}` : ""}`;

  return [
    storedFingerprint === null
      ? `${registered} without a fingerprint, and this registration has one.`
      : `${registered} with a different fingerprint.`,
    `Stored: ${storedFingerprint ?? "no fingerprint"}${storedMeta.length > 0 ? ` (${storedMeta})` : ""}`,
    `Incoming: ${resolved.fingerprint}${incomingMeta.length > 0 ? ` (${incomingMeta})` : ""}`,
  ];
}

function embeddedBundleConflictLines(
  error: HttpProblemError,
  resolved: ResolvedRegistrationPayload,
): string[] {
  const stored = isRecord(error.problem.stored) ? error.problem.stored : null;
  const storedHash =
    typeof error.problem.stored_embedded_package_hash === "string"
      ? error.problem.stored_embedded_package_hash
      : typeof stored?.embedded_package_hash === "string"
        ? stored.embedded_package_hash
        : "-";
  const storedBuildNumber =
    typeof stored?.build_number === "string" ? stored.build_number : null;
  const storedBuild =
    storedBuildNumber !== null ? ` (build ${storedBuildNumber})` : "";
  const incomingBuild =
    resolved.buildNumber !== null ? ` (build ${resolved.buildNumber})` : "";
  const incomingHash = resolved.embeddedBundle?.packageHash ?? null;
  const registered = `Binary version ${resolved.binaryVersion} is registered${storedBuildNumber !== null ? ` from build ${storedBuildNumber}` : ""}`;

  return [
    incomingHash === null
      ? `${registered} with an embedded bundle, and this registration has none.`
      : `${registered} with a different embedded bundle.`,
    `Stored: ${storedHash}${storedBuild}`,
    `Incoming: ${incomingHash ?? "no embedded bundle"}${incomingBuild}`,
  ];
}

function isBinaryVersionConflictError(error: unknown): error is HttpProblemError {
  return (
    error instanceof HttpProblemError &&
    getProblemTypeSuffix(error.problem.type) === "binary-version-conflict"
  );
}

function isPreviewChangedConflictError(
  error: unknown,
): error is HttpProblemError {
  return (
    isBinaryVersionConflictError(error) &&
    error.problem.reason === "preview_changed"
  );
}

/** Another fingerprint or embedded bundle is registered; `--force` replaces it. */
function isRegistrationConflictError(
  error: unknown,
): error is HttpProblemError {
  return (
    isBinaryVersionConflictError(error) &&
    (error.problem.reason === "registered_fingerprint_differs" ||
      error.problem.reason === "registered_embedded_bundle_differs")
  );
}

function readPreviewToken(response: unknown): string | undefined {
  if (
    isRecord(response) &&
    typeof response.preview_token === "string" &&
    response.preview_token.length > 0
  ) {
    return response.preview_token;
  }
  return undefined;
}

function enhanceBinaryConflictError(
  error: unknown,
  resolved: ResolvedRegistrationPayload,
): unknown {
  if (!isRegistrationConflictError(error)) {
    return error;
  }

  const { binaryVersion } = resolved;
  // --force is right only when the registered build is not the one users run.
  const whenToForce =
    "if this build replaces the registered one (a test build, or a rebuild that never reached users)";
  const hint =
    error.problem.reason === "registered_fingerprint_differs"
      ? `Re-run with --force to replace the registered fingerprint for ${binaryVersion}, ${whenToForce}.`
      : resolved.embeddedBundle === null
        ? `Re-run with --embedded-bundle on and the store artifact to register the embedded bundle again, or with --force to drop the registered embedded bundle for ${binaryVersion}.`
        : `Re-run with --force to replace the registered embedded bundle for ${binaryVersion}, ${whenToForce}.`;
  return new BinaryVersionConflictError(
    new HttpProblemError(
      {
        ...error.problem,
        hint,
      },
      error.responseStatus,
      error.serverUrl,
    ),
    registrationConflictLines(error, resolved),
  );
}

function formatReplacedBuildLine(previous: Record<string, unknown>): string | null {
  const source = typeof previous.source === "string" ? previous.source : "stored";
  const fp = typeof previous.fingerprint === "string" ? previous.fingerprint : null;
  const build = typeof previous.build_number === "string" ? previous.build_number : null;
  const engine = typeof previous.engine === "string" ? previous.engine : null;
  const parts = [
    source,
    build !== null ? `build ${build}` : null,
    fp !== null ? `fingerprint ${fp}` : null,
    engine !== null ? `engine ${engine}` : null,
  ].filter((part): part is string => part !== null);

  return parts.length === 0 ? null : `Replaces ${parts.join(", ")}`;
}

function readDeliveryChanges(response: unknown): DeliveryChange[] {
  if (!isRecord(response) || !Array.isArray(response.delivery_changes)) {
    return [];
  }

  return response.delivery_changes.filter((entry): entry is DeliveryChange =>
    isRecord(entry) &&
    typeof entry.binary_version === "string" &&
    isRecord(entry.head) &&
    isRecord(entry.fallback),
  );
}

function readChainChanges(response: unknown): ChainChange[] {
  if (
    !isRecord(response) ||
    !isRecord(response.reconcile) ||
    !Array.isArray(response.reconcile.chain_changes)
  ) {
    return [];
  }

  return response.reconcile.chain_changes.filter((entry): entry is ChainChange =>
    isRecord(entry) &&
    typeof entry.binary_version === "string" &&
    isChainReleaseRefList(entry.added) &&
    isChainReleaseRefList(entry.removed),
  );
}

function isChainReleaseRefList(value: unknown): value is ChainReleaseRef[] {
  return (
    Array.isArray(value) &&
    value.every(
      (ref) =>
        isRecord(ref) &&
        typeof ref.id === "string" &&
        typeof ref.release_label === "string" &&
        typeof ref.is_mandatory === "boolean",
    )
  );
}

function readJobReleaseId(response: unknown): string | null {
  if (!isRecord(response) || !isRecord(response.job)) {
    return null;
  }
  return typeof response.job.release_id === "string" &&
    response.job.release_id.length > 0
    ? response.job.release_id
    : null;
}

function readTextCell(value: unknown): string {
  return typeof value === "string" && value.length > 0 ? value : "-";
}
