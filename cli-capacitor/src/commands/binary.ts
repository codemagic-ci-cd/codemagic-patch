// binary register | list | remove — cli/src/commands/binary.ts: the same endpoints, the
// same confirmation, preview token and conflict rules, and the server's response as the
// JSON output. A Capacitor registration is the embedded bundle and no fingerprint, read
// from the store artifact's build record, so nothing is read from the project.
// See cli-capacitor-tech-spec › Provenance.

import {
  describeChainChange,
  describeDeliveryChange,
  type DeliveryChangeRelease,
} from "@codemagic/patch-shared";
import {
  readStoreArtifactWithEmbeddedTree,
  StoreArtifactError,
  type StoreArtifactWithEmbeddedTree,
} from "@codemagic/patch-shared/store-artifact";

import { assertCanAuthenticate, authenticatedRequest, type ApiTarget } from "../authenticatedRequest";
import { assertExplicitBinaryVersion, isExplicitBinaryVersion } from "../binaryVersion";
import { CLI_NAME } from "../branding";
import {
  CONNECTION_FLAGS,
  DEPLOYMENT_SELECTOR_FLAGS,
  DEPLOYMENT_USAGE,
  describeSelector,
  FORMAT_FLAG,
  readApiTarget,
  readBoolean,
  readDeploymentSelector,
  readFormat,
  readRequestedFormat,
  readString,
  readValidatedInputs,
  requireString,
  YES_FLAG,
  type CommandDefinition,
  type CommandOutput,
  type FlagSpec,
} from "../command";
import type { CliDeps } from "../deps";
import { DeclinedError, UsageError, ValidationError } from "../errors";
import { withRequiredServerRoute } from "../api";
import { assertConsentPossible } from "../mutation";
import { formatBytes, isRecord, selectOutputFormat, writeLine } from "../output";
import { computePackageHashFromZipBuffer } from "../packageHash";
import {
  BinaryVersionConflictError,
  getProblemTypeSuffix,
  HttpProblemError,
  ServerFeatureUnavailableError,
} from "../problem-details";
import {
  pathWithQuery,
  resolveDeploymentAndApp,
  resolveDeploymentId,
  type SelectedApp,
} from "../resolveNames";
import { createZipFromEntries } from "../zip";

/** The first `@codemagic/capacitor-patch` whose `npx cap sync` writes the build record. */
export const BUILD_RECORD_SDK = "@codemagic/capacitor-patch 0.2.0 or newer";

/** The first `@codemagic/capacitor-patch` whose devices ask for a patch from the registered embedded bundle. */
export const EMBEDDED_BUNDLE_PATCH_SDK = "@codemagic/capacitor-patch 0.2.0 or newer";

const ROUTE_MISSING_MESSAGE = `This server does not register binary versions (server too old). Upgrade the server to use \`${CLI_NAME} binary\`.`;

const FINGERPRINT_REQUIRED_MESSAGE = `This server does not register embedded bundles: it asks every registration for a native fingerprint (server too old). Upgrade the server to use \`${CLI_NAME} binary register\`.`;

const DRY_RUN_FLAG: FlagSpec = {
  help: "Ask the server what would change, without changing anything",
  name: "dry-run",
  type: "boolean",
};

type Registration = {
  artifactSha256: string | null;
  binaryVersion: string;
  buildNumber: string | null;
  buildTime: string | null;
  embeddedPackageHash: string;
  fileCount: number;
  platform: "android" | "ios";
  zip: Uint8Array;
};

type ReleaseRef = { id: string; release_label: string };

const binaryRegister: CommandDefinition = {
  flags: [
    {
      help: "The built app: an .ipa, .apk or .aab file, or an .xcarchive directory",
      name: "artifact",
      type: "string",
      value: "path",
    },
    ...DEPLOYMENT_SELECTOR_FLAGS,
    {
      help: "Replace a stored registration with another embedded bundle or a native fingerprint",
      name: "force",
      type: "boolean",
    },
    DRY_RUN_FLAG,
    YES_FLAG,
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  notes: [
    "Registers the web bundle a store build embeds, so the server can build each release",
    "of that binary version as a patch from it. Platform, binary version and build number",
    "come from the artifact (Info.plist / AndroidManifest.xml and the file type); the",
    "bundle's hash, file list and build time come from the build record",
    `(CodemagicPatchBuild.json) that \`npx cap sync\` writes with ${BUILD_RECORD_SDK}.`,
    "Nothing is read from the project. The bundle is checked against the record's hash",
    "before anything is sent.",
    "",
    "The artifact's platform is sent with the registration. An app selected by name or id",
    "that records another platform is refused before anything is sent; for a deployment",
    "given by id the server refuses it. Registering never records the app's platform:",
    "`app setting --platform` does.",
    "",
    "Asks the server what would change first, also with --yes. Without --yes the change is",
    "shown and confirmed on the terminal.",
  ],
  path: ["binary", "register"],
  run: async (values, deps) => {
    const { artifactPath, selector, target } = readValidatedInputs({
      artifactPath: () => requireString(values, "artifact"),
      selector: () => readDeploymentSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const format = readFormat(values);
    const dryRun = readBoolean(values, "dry-run");
    const nonInteractive = readBoolean(values, "non-interactive");
    const yes = readBoolean(values, "yes");
    let force = readBoolean(values, "force");

    // Before the artifact is read: a run that can neither skip nor ask fails at once.
    assertConsentPossible(deps, {
      commandName: "binary register",
      dryRun,
      format,
      nonInteractive,
      yes,
    });
    // Validate the local artifact before touching the network (spec R4 / binary register),
    // cached per CliDeps run so a multi-team prompt retry does not re-read a large archive.
    const registration = await readCachedRegistration(deps, artifactPath);
    await assertCanAuthenticate(deps, target);
    const { app, deploymentId } = await resolveDeploymentAndApp(deps, target, selector);
    assertPlatformMatches(app, registration);
    const request = { deploymentId, deps, registration, target };
    const output = (result: unknown, isDryRun: boolean) => {
      // By the printed format: piped stdout is json too, and a json run prints nothing extra.
      const printed = selectOutputFormat(readRequestedFormat(values), deps.stdout);
      if (printed === "text" && app !== null && app.platform === null) {
        writeLine(deps.stderr, unrecordedPlatformHint(app, registration.platform));
      }
      return registerOutput(result, registration, deploymentId, isDryRun);
    };

    if (dryRun || yes) {
      try {
        if (dryRun) {
          return output(await previewRegistration(request, force), true);
        }
        // The preview reads the server's support and its conflicts before the upload;
        // its token is not sent: a pipeline does not fail because delivery moved meanwhile.
        await previewRegistration(request, force);
        reportProgress(deps, format, registration);
        return output(await uploadRegistration(request, force, undefined), false);
      } catch (error) {
        throw withConflictLines(error, registration);
      }
    }

    for (;;) {
      let preview: unknown;
      try {
        preview = await previewRegistration(request, force);
      } catch (error) {
        if (force || !isRegistrationConflict(error)) {
          throw withConflictLines(error, registration);
        }
        await confirmReplacement(deps, error, registration);
        force = true;
        continue;
      }

      deps.announceResolvedFlags?.();
      writeLine(deps.stderr, `binary register will update ${registration.binaryVersion}:`);
      for (const line of [
        ...describeRegistration(preview, registration, true),
        `deployment: ${describeSelector(selector)}`,
        `deploymentId: ${deploymentId}`,
      ]) {
        writeLine(deps.stderr, `  ${line}`);
      }
      if (!(await deps.confirm(`Proceed with binary register for ${registration.binaryVersion}?`))) {
        throw new DeclinedError("Aborted: binary register was not confirmed.");
      }

      try {
        reportProgress(deps, format, registration);
        return output(await uploadRegistration(request, force, readPreviewToken(preview)), false);
      } catch (error) {
        if (isPreviewChanged(error)) {
          writeLine(
            deps.stderr,
            `Delivery for binary version ${registration.binaryVersion} changed since the preview. Previewing again.`,
          );
          continue;
        }
        if (force || !isRegistrationConflict(error)) {
          throw withConflictLines(error, registration);
        }
        await confirmReplacement(deps, error, registration);
        force = true;
      }
    }
  },
  summary: "Register the embedded bundle of a store build",
  usage: `--artifact <path> ${DEPLOYMENT_USAGE} [--force] [--dry-run] [--yes] [flags]`,
};

const binaryList: CommandDefinition = {
  flags: [...DEPLOYMENT_SELECTOR_FLAGS, ...CONNECTION_FLAGS, FORMAT_FLAG],
  notes: [
    "A version a release named but no build was registered for shows as not registered.",
  ],
  path: ["binary", "list"],
  run: async (values, deps) => {
    const { selector, target } = readValidatedInputs({
      selector: () => readDeploymentSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const deploymentId = await resolveDeploymentId(deps, target, selector);
    const result = await withRequiredRoute(
      authenticatedRequest(
        deps,
        target,
        `/v1/deployments/${encodeURIComponent(deploymentId)}/binary-versions`,
        { method: "GET" },
      ),
      target,
    );
    const entries =
      isRecord(result) && Array.isArray(result.binary_versions)
        ? result.binary_versions.filter(isRecord)
        : [];

    return {
      columns: [
        { header: "VERSION", path: "binary_version" },
        { header: "PLATFORM", path: "platform" },
        { header: "STATUS", path: "status" },
        { header: "EMBEDDED BUNDLE", path: "embedded_package_hash" },
        { header: "FILES", path: "embedded_file_count" },
        { header: "SIZE", path: "size" },
        { header: "BUILD", path: "build_number" },
        { header: "BUILD TIME", path: "build_time" },
        { header: "CURRENT RELEASE", path: "current_release" },
      ],
      empty: `No binary versions recorded yet. Register one with \`${CLI_NAME} binary register --artifact <path> --deployment-id ${deploymentId}\`.`,
      json: result,
      kind: "list",
      rows: entries.map(listRow),
    };
  },
  summary: "List a deployment's binary versions and their embedded bundles",
  usage: `${DEPLOYMENT_USAGE} [flags]`,
};

const binaryRemove: CommandDefinition = {
  flags: [
    {
      help: "Binary version to remove, e.g. 1.4.0",
      name: "target-binary-version",
      type: "string",
      validate: assertExplicitBinaryVersion,
      value: "version",
    },
    ...DEPLOYMENT_SELECTOR_FLAGS,
    DRY_RUN_FLAG,
    YES_FLAG,
    {
      help: "With --yes: remove only if delivery still matches the dry run that returned this preview_token",
      name: "preview-token",
      type: "string",
      value: "token",
    },
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  notes: [
    "Removes the version's entry and its embedded bundle. Devices on that build get",
    "full bundles; the next release for the version records it again as not registered.",
    "",
    "To remove unattended only what a dry run showed, pass the dry run's preview_token:",
    `  ${CLI_NAME} binary remove --target-binary-version 1.4.0 --deployment-id <id> --dry-run --format json`,
    `  ${CLI_NAME} binary remove --target-binary-version 1.4.0 --deployment-id <id> --yes --preview-token <token>`,
    "If delivery changed since, nothing is removed and the command fails; run the dry run again.",
  ],
  path: ["binary", "remove"],
  run: async (values, deps) => {
    const format = readFormat(values);
    const dryRun = readBoolean(values, "dry-run");
    const nonInteractive = readBoolean(values, "non-interactive");
    const yes = readBoolean(values, "yes");
    const { binaryVersion, previewToken, selector, target } = readValidatedInputs({
      selector: () => readDeploymentSelector(values),
      binaryVersion: () => {
        const version = requireString(values, "target-binary-version");
        assertExplicitBinaryVersion(version);
        return version;
      },
      previewToken: () => readRemovePreviewToken(values, { dryRun, yes }),
      target: () => readApiTarget(values, deps),
    });

    assertConsentPossible(deps, {
      commandName: "binary remove",
      dryRun,
      format,
      nonInteractive,
      yes,
    });
    const deploymentId = await resolveDeploymentId(deps, target, selector);
    const send = (query: { dry_run?: string; preview_token?: string }) =>
      withRequiredRoute(
        authenticatedRequest(
          deps,
          target,
          pathWithQuery(
            `/v1/deployments/${encodeURIComponent(deploymentId)}/binary-versions/${encodeURIComponent(binaryVersion)}`,
            query,
          ),
          { method: "DELETE" },
        ),
        target,
      );
    const output = (result: unknown, isDryRun: boolean) =>
      removeOutput(result, binaryVersion, isDryRun);

    if (dryRun) {
      return output(await send({ dry_run: "true" }), true);
    }

    if (yes) {
      if (previewToken === undefined) {
        return output(await send({}), false);
      }
      // A stale token is the caller's to re-check: no retry without it.
      try {
        return output(await send({ preview_token: previewToken }), false);
      } catch (error) {
        throw withStalePreviewTokenHint(error, binaryVersion);
      }
    }

    for (;;) {
      const preview = await send({ dry_run: "true" });
      deps.announceResolvedFlags?.();
      writeLine(deps.stderr, `binary remove will remove ${binaryVersion}:`);
      for (const line of [
        ...describeRemoval(preview, binaryVersion),
        `deployment: ${describeSelector(selector)}`,
        `deploymentId: ${deploymentId}`,
      ]) {
        writeLine(deps.stderr, `  ${line}`);
      }
      if (!(await deps.confirm(`Proceed with binary remove for ${binaryVersion}?`))) {
        throw new DeclinedError("Aborted: binary remove was not confirmed.");
      }

      try {
        const token = readPreviewToken(preview);
        return output(await send(token === undefined ? {} : { preview_token: token }), false);
      } catch (error) {
        if (!isPreviewChanged(error)) {
          throw error;
        }
        writeLine(
          deps.stderr,
          `Delivery for binary version ${binaryVersion} changed since the preview. Previewing again.`,
        );
      }
    }
  },
  summary: "Remove a binary version's entry and its embedded bundle",
  usage: `--target-binary-version <version> ${DEPLOYMENT_USAGE} [--dry-run] [--yes] [flags]`,
};

export const binaryCommands: readonly CommandDefinition[] = [
  binaryRegister,
  binaryList,
  binaryRemove,
];

// ---------------------------------------------------------------------------
// The artifact
// ---------------------------------------------------------------------------

const registrationCacheByRun = new WeakMap<CliDeps, Map<string, Registration>>();

async function readCachedRegistration(
  deps: CliDeps,
  artifactPath: string,
): Promise<Registration> {
  let byPath = registrationCacheByRun.get(deps);
  const cached = byPath?.get(artifactPath);
  if (cached !== undefined) {
    return cached;
  }
  const registration = await readRegistration(artifactPath);
  if (byPath === undefined) {
    byPath = new Map();
    registrationCacheByRun.set(deps, byPath);
  }
  byPath.set(artifactPath, registration);
  return registration;
}

async function readRegistration(artifactPath: string): Promise<Registration> {
  let artifact: StoreArtifactWithEmbeddedTree;
  let zip: Uint8Array;
  try {
    artifact = await readStoreArtifactWithEmbeddedTree(artifactPath, { framework: "capacitor" });
    if (!artifact.metadataPresent) {
      throw new ValidationError(
        `${artifactPath} has no build record (CodemagicPatchBuild.json in its web directory), so there is no embedded bundle to register. Build the app with ${BUILD_RECORD_SDK}: its \`npx cap sync\` writes the record. If the app already uses that SDK, run \`${CLI_NAME} doctor\` to see why the record was not included.`,
      );
    }
    if (artifact.embeddedTree === null || artifact.embeddedPackageHash === null) {
      throw new ValidationError(
        `The build record of ${artifactPath} names no embedded bundle (embeddedPackageHash is null), so there is nothing to register.`,
      );
    }

    zip = createZipFromEntries(artifact.embeddedTree);
    const packageHash = computePackageHashFromZipBuffer(zip);
    if (packageHash !== artifact.embeddedPackageHash) {
      throw new StoreArtifactError(
        "embedded-package-hash-mismatch",
        artifactPath,
        `the embedded bundle hashes to ${packageHash}, not to the record's embeddedPackageHash ${artifact.embeddedPackageHash}`,
      );
    }
  } catch (error) {
    if (error instanceof StoreArtifactError) {
      throw new ValidationError(`${error.code}: ${error.message}`);
    }
    throw error;
  }

  if (!isExplicitBinaryVersion(artifact.binaryVersion)) {
    throw new ValidationError(
      `The artifact's version "${artifact.binaryVersion}" is not an exact version like 1.2.0, so it cannot be registered.`,
    );
  }

  return {
    artifactSha256: artifact.sha256,
    binaryVersion: artifact.binaryVersion,
    buildNumber: artifact.buildNumber,
    buildTime: artifact.buildTime === null ? null : new Date(artifact.buildTime).toISOString(),
    embeddedPackageHash: artifact.embeddedPackageHash,
    fileCount: artifact.embeddedTree.length,
    platform: artifact.platform,
    zip,
  };
}

/** Refused here only when the app was named and records another platform; the server checks the rest. */
function assertPlatformMatches(app: SelectedApp | null, registration: Registration): void {
  if (app === null || app.platform === null || app.platform === undefined) {
    return;
  }
  if (app.platform !== registration.platform) {
    throw new ValidationError(
      `The artifact is an ${registration.platform} build, but app ${describeApp(app)} is recorded as ${app.platform}. Register it to a deployment of the ${registration.platform} app, or correct the app's platform with \`${CLI_NAME} app setting --app-id ${app.id} --platform <ios|android>\`.`,
    );
  }
}

function unrecordedPlatformHint(app: SelectedApp, platform: Registration["platform"]): string {
  return `hint: app ${describeApp(app)} has no platform recorded; record it with \`${CLI_NAME} app setting --app-id ${app.id} --platform ${platform}\`.`;
}

function describeApp(app: SelectedApp): string {
  return app.name === app.id ? app.id : `"${app.name}" (${app.id})`;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

type RegisterRequest = {
  deploymentId: string;
  deps: CliDeps;
  registration: Registration;
  target: ApiTarget;
};

function registrationPath(request: RegisterRequest): string {
  return `/v1/deployments/${encodeURIComponent(request.deploymentId)}/binary-versions/${encodeURIComponent(request.registration.binaryVersion)}`;
}

/** No fingerprint: the embedded bundle is the registration. */
function registrationMetadata(
  registration: Registration,
  options: { dryRun: boolean; force: boolean; previewToken?: string },
): Record<string, unknown> {
  return {
    dry_run: options.dryRun,
    embedded_package_hash: registration.embeddedPackageHash,
    force: options.force,
    platform: registration.platform,
    version_source: "artifact",
    ...(registration.buildNumber !== null ? { build_number: registration.buildNumber } : {}),
    ...(registration.buildTime !== null ? { build_time: registration.buildTime } : {}),
    ...(registration.artifactSha256 !== null ? { artifact_sha256: registration.artifactSha256 } : {}),
    ...(options.previewToken !== undefined ? { preview_token: options.previewToken } : {}),
  };
}

/** The JSON dry run, which carries the hash and not the bytes. */
async function previewRegistration(request: RegisterRequest, force: boolean): Promise<unknown> {
  try {
    return await withRequiredRoute(
      authenticatedRequest(request.deps, request.target, registrationPath(request), {
        body: JSON.stringify(registrationMetadata(request.registration, { dryRun: true, force })),
        headers: { "content-type": "application/json" },
        method: "PUT",
      }),
      request.target,
    );
  } catch (error) {
    // A server that predates embedded bundles ignores the hash and asks for a fingerprint.
    if (error instanceof HttpProblemError && namesField(error.problem, "fingerprint")) {
      throw new ServerFeatureUnavailableError(
        new HttpProblemError(
          {
            detail: FINGERPRINT_REQUIRED_MESSAGE,
            reason: "embedded_bundle_not_supported",
            title: "Not supported by this server",
          },
          error.responseStatus,
          error.serverUrl,
        ),
        FINGERPRINT_REQUIRED_MESSAGE,
      );
    }
    throw error;
  }
}

/** `metadata` first, then the bundle: the server answers a conflict before it stores anything. */
function uploadRegistration(
  request: RegisterRequest,
  force: boolean,
  previewToken: string | undefined,
): Promise<unknown> {
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify(
      registrationMetadata(request.registration, {
        dryRun: false,
        force,
        ...(previewToken !== undefined ? { previewToken } : {}),
      }),
    ),
  );
  form.set(
    "embedded_bundle",
    new Blob([request.registration.zip], { type: "application/zip" }),
    "bundle.zip",
  );

  return withRequiredRoute(
    authenticatedRequest(request.deps, request.target, registrationPath(request), {
      body: form,
      method: "PUT",
    }),
    request.target,
  );
}

function withRequiredRoute<T>(pending: Promise<T>, target: ApiTarget): Promise<T> {
  return withRequiredServerRoute(pending, target.serverUrl, ROUTE_MISSING_MESSAGE);
}

function namesField(problem: Record<string, unknown>, field: string): boolean {
  return (
    getProblemTypeSuffix(problem.type) === "validation-error" &&
    Array.isArray(problem.errors) &&
    problem.errors.some((entry) => isRecord(entry) && entry.field === field)
  );
}

function isRegistrationConflict(error: unknown): error is HttpProblemError {
  return (
    error instanceof HttpProblemError &&
    getProblemTypeSuffix(error.problem.type) === "binary-version-conflict" &&
    (error.problem.reason === "registered_embedded_bundle_differs" ||
      error.problem.reason === "registered_fingerprint_differs")
  );
}

function isPreviewChanged(error: unknown): error is HttpProblemError {
  return (
    error instanceof HttpProblemError &&
    getProblemTypeSuffix(error.problem.type) === "binary-version-conflict" &&
    error.problem.reason === "preview_changed"
  );
}

/** `--preview-token`: opaque, sent exactly as given, and only on a `--yes` removal. */
function readRemovePreviewToken(
  values: Parameters<typeof readString>[0],
  options: { dryRun: boolean; yes: boolean },
): string | undefined {
  const token = readString(values, "preview-token");
  if (token === undefined) {
    return undefined;
  }
  if (options.dryRun) {
    throw new UsageError(
      "--preview-token cannot be combined with --dry-run: the dry run prints the token; pass it with --yes on the run that removes.",
    );
  }
  if (!options.yes) {
    throw new UsageError(
      "--preview-token requires --yes: without --yes the command previews and asks on the terminal itself.",
    );
  }
  return token;
}

function withStalePreviewTokenHint(error: unknown, binaryVersion: string): unknown {
  if (!isPreviewChanged(error)) {
    return error;
  }
  return new HttpProblemError(
    {
      ...error.problem,
      hint: `Nothing was removed. Run \`${CLI_NAME} binary remove --target-binary-version ${binaryVersion} --dry-run --format json\` again with the same deployment flags, review the changes, then pass its new preview_token.`,
    },
    error.responseStatus,
    error.serverUrl,
  );
}

function readPreviewToken(response: unknown): string | undefined {
  return isRecord(response) &&
    typeof response.preview_token === "string" &&
    response.preview_token.length > 0
    ? response.preview_token
    : undefined;
}

/** Both sides of a conflict, then the question; a "no" ends the command. */
async function confirmReplacement(
  deps: CliDeps,
  error: HttpProblemError,
  registration: Registration,
): Promise<void> {
  deps.announceResolvedFlags?.();
  for (const line of conflictLines(error.problem, registration)) {
    writeLine(deps.stderr, line);
  }

  if (!(await deps.confirm("Replace the stored registration (--force)?"))) {
    throw new DeclinedError("Aborted: binary register was not confirmed.");
  }
}

/** What is registered, then the stored and the incoming registration. */
function conflictLines(problem: Record<string, unknown>, registration: Registration): string[] {
  const stored = isRecord(problem.stored) ? problem.stored : {};
  const storedHash = textOrNull(problem.stored_embedded_package_hash) ?? textOrNull(stored.embedded_package_hash);
  const storedFingerprint = textOrNull(problem.stored_fingerprint) ?? textOrNull(stored.fingerprint);
  const storedBuild = textOrNull(stored.build_number);

  return [
    problem.reason === "registered_fingerprint_differs"
      ? `Binary version ${registration.binaryVersion} is registered with a native fingerprint.`
      : `Binary version ${registration.binaryVersion} is registered with another embedded bundle.`,
    `  stored:   ${joinParts([
      storedHash === null ? "no embedded bundle" : `embedded bundle ${storedHash}`,
      storedFingerprint === null ? null : `fingerprint ${storedFingerprint}`,
      storedBuild === null ? null : `build ${storedBuild}`,
    ])}`,
    `  incoming: ${joinParts([
      `embedded bundle ${registration.embeddedPackageHash}`,
      registration.buildNumber === null ? null : `build ${registration.buildNumber}`,
    ])}`,
  ];
}

/** A conflict that ends the command reads as `conflictLines`; json keeps the problem. */
function withConflictLines(error: unknown, registration: Registration): unknown {
  return isRegistrationConflict(error)
    ? new BinaryVersionConflictError(error, conflictLines(error.problem, registration))
    : error;
}

function reportProgress(
  deps: CliDeps,
  format: "json" | "text",
  registration: Registration,
): void {
  if (format === "text") {
    writeLine(
      deps.stderr,
      `Uploading the embedded bundle (${countFiles(registration.fileCount)}, ${formatBytes(registration.zip.byteLength)})`,
    );
  }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function registerOutput(
  result: unknown,
  registration: Registration,
  deploymentId: string,
  dryRun: boolean,
): CommandOutput {
  const version = registration.binaryVersion;
  const outcome = isRecord(result) && typeof result.result === "string" ? result.result : "created";
  const summary =
    outcome === "unchanged"
      ? dryRun
        ? `Dry run: binary version ${version} already has this embedded bundle.`
        : `Binary version ${version} already has this embedded bundle; nothing changed.`
      : outcome === "replaced"
        ? dryRun
          ? `Dry run: would replace the registration of binary version ${version} with this embedded bundle.`
          : `Replaced the registration of binary version ${version} with this embedded bundle.`
        : dryRun
          ? `Dry run: would register the embedded bundle of binary version ${version}.`
          : `Registered the embedded bundle of binary version ${version}.`;
  const jobReleaseId = readJobReleaseId(result);

  return {
    details: [
      ...describeRegistration(result, registration, dryRun),
      `deployment id: ${deploymentId}`,
      ...(dryRun ? ["nothing was uploaded"] : []),
      ...(jobReleaseId === null || dryRun
        ? []
        : [`next: \`${CLI_NAME} release inspect --release-id ${jobReleaseId} --wait\` reports when the job is done`]),
    ],
    json: result,
    kind: "action",
    summary,
  };
}

function describeRegistration(
  response: unknown,
  registration: Registration,
  dryRun: boolean,
): string[] {
  const outcome = isRecord(response) ? response.result : undefined;
  const previous = isRecord(response) && isRecord(response.previous) ? response.previous : null;

  return [
    ...describeDelivery(response),
    ...(outcome === "replaced" && previous !== null ? [describeReplaced(previous)] : []),
    ...describeBundleReconcile(response, registration.binaryVersion, dryRun),
    `platform: ${registration.platform}`,
    `embedded bundle: ${registration.embeddedPackageHash} (${countFiles(registration.fileCount)}, ${formatBytes(registration.zip.byteLength)})`,
    ...(registration.buildNumber === null ? [] : [`build: ${registration.buildNumber}`]),
  ];
}

function describeReplaced(previous: Record<string, unknown>): string {
  if (previous.source !== "registered") {
    return "replaces the entry a release recorded (not registered)";
  }

  const build = textOrNull(previous.build_number);
  const hash = textOrNull(previous.embedded_package_hash);
  const fingerprint = textOrNull(previous.fingerprint);
  return `replaces ${joinParts([
    build === null ? "the registered build" : `the registered build ${build}`,
    hash === null ? "no embedded bundle" : `embedded bundle ${hash}`,
    fingerprint === null ? null : `fingerprint ${fingerprint}`,
  ])}`;
}

/** What the registration does about the patch from this bundle (`bundle_reconcile`). */
function describeBundleReconcile(response: unknown, version: string, dryRun: boolean): string[] {
  if (!isRecord(response)) {
    return [];
  }

  switch (response.bundle_reconcile) {
    case "scheduled": {
      const release =
        isRecord(response.reconcile) && isReleaseRef(response.reconcile.release)
          ? response.reconcile.release.release_label
          : "the latest release";
      return [
        `patch from this bundle: ${dryRun ? "would be built by a job" : "will be built by a queued job"} on release ${release}`,
      ];
    }
    case "head_older_than_build":
      return [
        `patch from this bundle: none now; the latest release for ${version} is older than this build, so the next release gets one`,
      ];
    case "no_head":
      return [`patch from this bundle: none now; ${version} has no release yet, so its first release gets one`];
    default:
      return [];
  }
}

function removeOutput(result: unknown, version: string, dryRun: boolean): CommandOutput {
  const jobReleaseId = readJobReleaseId(result);

  const previewToken = dryRun ? readPreviewToken(result) : undefined;

  return {
    details: [
      ...describeRemoval(result, version),
      ...(previewToken === undefined
        ? []
        : [`preview token: ${previewToken} (remove only if this still holds: --yes --preview-token <token>)`]),
      ...(jobReleaseId === null || dryRun
        ? []
        : [`next: \`${CLI_NAME} release inspect --release-id ${jobReleaseId} --wait\` reports when the job is done`]),
    ],
    json: result,
    kind: "action",
    summary: dryRun
      ? `Dry run: would remove binary version ${version}.`
      : `Removed binary version ${version}.`,
  };
}

function describeRemoval(response: unknown, version: string): string[] {
  const previous = isRecord(response) && isRecord(response.previous) ? response.previous : null;
  const hash = previous === null ? null : textOrNull(previous.embedded_package_hash);

  return [
    ...describeDelivery(response),
    ...(hash === null ? [] : [`its embedded bundle ${hash} is deleted too`]),
    `the next release for ${version} records it again, as not registered`,
  ];
}

function describeDelivery(response: unknown): string[] {
  const deliveryChanges =
    isRecord(response) && Array.isArray(response.delivery_changes)
      ? response.delivery_changes.filter(
          (entry): entry is Record<string, unknown> & { binary_version: string; fallback: Record<string, unknown>; head: Record<string, unknown> } =>
            isRecord(entry) &&
            typeof entry.binary_version === "string" &&
            isRecord(entry.head) &&
            isRecord(entry.fallback),
        )
      : [];
  const chainChanges =
    isRecord(response) && isRecord(response.reconcile) && Array.isArray(response.reconcile.chain_changes)
      ? response.reconcile.chain_changes.filter(isRecord)
      : [];

  const lines = [
    ...deliveryChanges.map((change) =>
      describeDeliveryChange({
        binaryVersion: change.binary_version,
        fallback: { after: toRelease(change.fallback.after), before: toRelease(change.fallback.before) },
        head: { after: toRelease(change.head.after), before: toRelease(change.head.before) },
      }),
    ),
    ...chainChanges.flatMap((change) =>
      typeof change.binary_version === "string" && Array.isArray(change.added) && Array.isArray(change.removed)
        ? describeChainChange({
            added: change.added.filter(isReleaseRef).map(toChainRelease),
            binaryVersion: change.binary_version,
            removed: change.removed.filter(isReleaseRef).map(toChainRelease),
          })
        : [],
    ),
  ];

  return lines.length > 0 ? lines : ["no release changes"];
}

function listRow(entry: Record<string, unknown>): Record<string, unknown> {
  const size = entry.embedded_bundle_size;

  return {
    binary_version: entry.binary_version,
    build_number: entry.build_number,
    build_time: entry.build_time,
    current_release: isReleaseRef(entry.current_release) ? entry.current_release.release_label : null,
    embedded_file_count: entry.embedded_file_count,
    embedded_package_hash: entry.embedded_package_hash,
    platform: entry.platform,
    size: typeof size === "number" ? formatBytes(size) : null,
    // An inferred row's fingerprint is this CLI's `binary-version:` label, not a registration.
    status: entry.source === "registered" ? "registered" : "not registered",
  };
}

function isReleaseRef(value: unknown): value is ReleaseRef & Record<string, unknown> {
  return isRecord(value) && typeof value.id === "string" && typeof value.release_label === "string";
}

function toRelease(value: unknown): DeliveryChangeRelease | null {
  return isReleaseRef(value) ? { id: value.id, label: value.release_label } : null;
}

function toChainRelease(value: ReleaseRef & Record<string, unknown>) {
  return { id: value.id, isMandatory: value.is_mandatory === true, label: value.release_label };
}

function readJobReleaseId(response: unknown): string | null {
  return isRecord(response) && isRecord(response.job) ? textOrNull(response.job.release_id) : null;
}

function countFiles(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function joinParts(parts: ReadonlyArray<string | null>): string {
  return parts.filter((part): part is string => part !== null).join(", ");
}
