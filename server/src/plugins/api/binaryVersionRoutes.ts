import type { FastifyInstance } from "fastify";

import {
  createProblem,
  sendProblem,
  type ProblemDetails,
} from "../../app/problemDetails";
import type { BinaryVersionRegisterHandlerInput } from "../../app/types";
import type { BinaryVersionRegistrationValueSource } from "../../domain";
import type { RegisterBinaryVersionResult } from "../../repositories";
import { makeEmbeddedBundleInternalKey } from "../../worker/artifactKeys";
import { isValidBinaryVersion } from "./binaryVersion";
import {
  deleteQuietly,
  deleteUnnamedBundles,
  registerBinaryVersionMultipart,
  type RegisterRouteOutcome,
} from "./binaryVersionUpload";
import { createReleaseJobId } from "./releaseIds";
import { INVALID_BINARY_VERSION_ERROR } from "./routeConstants";
import {
  authorizeResourceAccess,
  createDeploymentNotFoundProblem,
  createPlatformMismatchProblem,
  requireControlPlanePrincipal,
  writeAuditEventIfConfigured,
} from "./routeSupport";
import type { ApiRoutesOptions, DeploymentParams } from "./routeTypes";
import {
  isJsonObject,
  parseOptionalAppPlatform,
  requiredStringFieldError,
  singleFieldValidationProblem,
  validationProblem,
} from "./routeValidation";
import {
  toActiveJobWire,
  toBinaryVersionDeliveryChangeWire,
  toBinaryVersionListEntryWire,
  toBinaryVersionReconcileWire,
  toBinaryVersionWire,
  toReleaseJobWire,
} from "./wireSerializers";

interface BinaryVersionParams extends DeploymentParams {
  binaryVersion: string;
}

interface BinaryVersionRemoveQuery {
  dry_run?: unknown;
  preview_token?: unknown;
}

const VALUE_SOURCES = new Set<BinaryVersionRegistrationValueSource>([
  "artifact",
  "project",
  "flag",
]);

const ISO_8601_UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function registerBinaryVersionRoutes(
  controlPlane: FastifyInstance,
  options: ApiRoutesOptions,
): void {
  controlPlane.get<{ Params: DeploymentParams }>(
    "/deployments/:deploymentId/binary-versions",
    async (request, reply) => {
      const authorization = await authorizeResourceAccess(
        options.authorizationService,
        request.controlPlanePrincipal,
        "release.view",
        () =>
          options.authorizationService!.resolveDeploymentScope(
            request.params.deploymentId,
          ),
        createDeploymentNotFoundProblem(),
      );
      if (authorization.kind === "error") {
        return sendProblem(reply, authorization.problem);
      }

      if (!options.binaryVersionHandlers) {
        return sendProblem(
          reply,
          createProblem({
            detail: "binary version listing is not implemented",
            status: 501,
          }),
        );
      }

      const result = await options.binaryVersionHandlers.list(
        request.params.deploymentId,
      );
      if (result.outcome === "not_found") {
        return sendProblem(reply, createDeploymentNotFoundProblem());
      }

      return {
        binary_versions: result.binaryVersions.map(toBinaryVersionListEntryWire),
      };
    },
  );

  controlPlane.put<{
    Body: unknown;
    Params: BinaryVersionParams;
  }>(
    "/deployments/:deploymentId/binary-versions/:binaryVersion",
    { config: { allowApiToken: true } },
    async (request, reply) => {
      const authorization = await authorizeResourceAccess(
        options.authorizationService,
        request.controlPlanePrincipal,
        "release.deploy",
        () =>
          options.authorizationService!.resolveDeploymentScope(
            request.params.deploymentId,
          ),
        createDeploymentNotFoundProblem(),
      );
      if (authorization.kind === "error") {
        return sendProblem(reply, authorization.problem);
      }

      if (!options.binaryVersionHandlers) {
        return sendProblem(
          reply,
          createProblem({
            detail: "binary version registration is not implemented",
            status: 501,
          }),
        );
      }

      const registeredBy = requireControlPlanePrincipal(request).userId;
      const parseBody = (body: unknown) =>
        parseRegisterBinaryVersionInput(
          request.params.deploymentId,
          request.params.binaryVersion,
          body,
          registeredBy,
        );

      let outcome: RegisterRouteOutcome;
      if (request.isMultipart()) {
        if (!options.releaseUploadStorage) {
          return sendProblem(
            reply,
            createProblem({
              detail: "embedded bundle registration is not implemented",
              status: 501,
            }),
          );
        }
        if (!isValidBinaryVersion(request.params.binaryVersion)) {
          return sendProblem(reply, invalidBinaryVersionProblem());
        }
        outcome = await registerBinaryVersionMultipart({
          conflictProblem: (conflict) =>
            problemForRegisterConflict(conflict, request.params.binaryVersion),
          deploymentId: request.params.deploymentId,
          deploymentNotFoundProblem: createDeploymentNotFoundProblem(),
          handlers: options.binaryVersionHandlers,
          maxUploadSizeBytes: options.maxUploadSizeBytes,
          parseMetadata: parseBody,
          request,
          storage: options.releaseUploadStorage,
        });
      } else {
        const parsed = parseBody(request.body);
        if (parsed.kind === "error") {
          return sendProblem(reply, parsed.problem);
        }
        if (parsed.value.embeddedBundle && !parsed.value.dryRun) {
          return sendProblem(
            reply,
            singleFieldValidationProblem(
              "embedded_bundle is required with embedded_package_hash; send the registration as multipart/form-data",
              "embedded_bundle",
              "required",
            ),
          );
        }
        const result = await options.binaryVersionHandlers.register(parsed.value);
        if (!parsed.value.dryRun) {
          await deleteUnnamedBundles(
            options.releaseUploadStorage,
            request.log,
            parsed.value.deploymentId,
            null,
            result,
          );
        }
        outcome = { input: parsed.value, kind: "success", result };
      }

      if (outcome.kind === "error") {
        return sendProblem(reply, outcome.problem);
      }
      const { input, result } = outcome;

      if (result.outcome === "not_found") {
        return sendProblem(reply, createDeploymentNotFoundProblem());
      }

      if (result.outcome === "conflict") {
        return sendProblem(
          reply,
          problemForRegisterConflict(result, input.binaryVersion),
        );
      }

      if (!input.dryRun) {
        await writeAuditEventIfConfigured(
          options.auditEventWriteHandler,
          request,
          {
            action: "binary_version.registered",
            afterState: result.record as unknown as Record<string, unknown>,
            beforeState: result.previous as unknown as Record<string, unknown> | null,
            resourceId: result.record.id,
            resourceType: "binary_version",
            result: "success",
            teamId: result.teamId,
          },
        );
      }

      reply.status(!input.dryRun && result.outcome === "created" ? 201 : 200);
      return {
        binary_version: toBinaryVersionWire(result.record),
        bundle_reconcile: result.bundleReconcile,
        delivery_changes: result.deliveryChanges.map(
          toBinaryVersionDeliveryChangeWire,
        ),
        job: result.job ? toReleaseJobWire(result.job) : null,
        preview_token: result.previewToken,
        previous: result.previous ? toBinaryVersionWire(result.previous) : null,
        reconcile: toBinaryVersionReconcileWire(result.reconcile),
        result: result.outcome,
      };
    },
  );

  controlPlane.get<{ Params: BinaryVersionParams }>(
    "/deployments/:deploymentId/binary-versions/:binaryVersion/embedded-bundle",
    async (request, reply) => {
      const authorization = await authorizeResourceAccess(
        options.authorizationService,
        request.controlPlanePrincipal,
        "release.view",
        () =>
          options.authorizationService!.resolveDeploymentScope(
            request.params.deploymentId,
          ),
        createDeploymentNotFoundProblem(),
      );
      if (authorization.kind === "error") {
        return sendProblem(reply, authorization.problem);
      }

      if (!options.binaryVersionHandlers || !options.releaseUploadStorage) {
        return sendProblem(
          reply,
          createProblem({
            detail: "embedded bundle download is not implemented",
            status: 501,
          }),
        );
      }

      if (!isValidBinaryVersion(request.params.binaryVersion)) {
        return sendProblem(reply, invalidBinaryVersionProblem());
      }

      const found = await options.binaryVersionHandlers.get(
        request.params.deploymentId,
        request.params.binaryVersion,
      );
      if (found.outcome === "not_found" && found.reason === "deployment_not_found") {
        return sendProblem(reply, createDeploymentNotFoundProblem());
      }
      const bundleId = found.outcome === "found" ? found.record.embeddedBundleId : null;
      const object = bundleId
        ? await options.releaseUploadStorage.get(
            makeEmbeddedBundleInternalKey(request.params.deploymentId, bundleId),
          )
        : null;
      if (!object) {
        return sendProblem(
          reply,
          createProblem({
            detail: `binary version ${request.params.binaryVersion} has no embedded bundle in this deployment`,
            extensions: {
              outcome: "not_found",
              reason: "embedded_bundle_not_found",
            },
            status: 404,
            typeSuffix: "not-found",
          }),
        );
      }

      reply.header("content-type", "application/zip");
      if (object.size !== null) {
        reply.header("content-length", object.size);
      }
      return reply.send(object.body);
    },
  );

  controlPlane.delete<{
    Params: BinaryVersionParams;
    Querystring: BinaryVersionRemoveQuery;
  }>(
    "/deployments/:deploymentId/binary-versions/:binaryVersion",
    { config: { allowApiToken: true } },
    async (request, reply) => {
      const authorization = await authorizeResourceAccess(
        options.authorizationService,
        request.controlPlanePrincipal,
        "release.deploy",
        () =>
          options.authorizationService!.resolveDeploymentScope(
            request.params.deploymentId,
          ),
        createDeploymentNotFoundProblem(),
      );
      if (authorization.kind === "error") {
        return sendProblem(reply, authorization.problem);
      }

      if (!options.binaryVersionHandlers) {
        return sendProblem(
          reply,
          createProblem({
            detail: "binary version removal is not implemented",
            status: 501,
          }),
        );
      }

      if (!isValidBinaryVersion(request.params.binaryVersion)) {
        return sendProblem(reply, invalidBinaryVersionProblem());
      }

      const dryRun = parseDryRunQuery(request.query.dry_run);
      if (dryRun.kind === "error") {
        return sendProblem(reply, dryRun.problem);
      }

      const previewToken = parseOptionalPreviewToken(request.query.preview_token);
      if (previewToken.kind === "error") {
        return sendProblem(reply, previewToken.problem);
      }

      const result = await options.binaryVersionHandlers.remove({
        binaryVersion: request.params.binaryVersion,
        deploymentId: request.params.deploymentId,
        dryRun: dryRun.value,
        jobId: createReleaseJobId(),
        ...(previewToken.value !== undefined
          ? { previewToken: previewToken.value }
          : {}),
        requestedBy: requireControlPlanePrincipal(request).userId,
      });

      if (result.outcome === "not_found") {
        return sendProblem(
          reply,
          result.reason === "deployment_not_found"
            ? createDeploymentNotFoundProblem()
            : createProblem({
                detail: "binary version was not found in this deployment",
                extensions: {
                  outcome: result.outcome,
                  reason: result.reason,
                },
                status: 404,
                typeSuffix: "not-found",
              }),
        );
      }

      if (result.outcome === "conflict") {
        if (result.reason === "preview_changed") {
          return sendProblem(
            reply,
            createPreviewChangedProblem(request.params.binaryVersion),
          );
        }

        return sendProblem(
          reply,
          createProblem({
            detail:
              "deployment already has an active queued or running release job",
            extensions: {
              active_job: toActiveJobWire(result.activeJob),
            },
            status: 409,
            typeSuffix: "active-release-job",
          }),
        );
      }

      if (!dryRun.value) {
        if (options.releaseUploadStorage && result.previous.embeddedBundleId) {
          await deleteQuietly(
            options.releaseUploadStorage,
            makeEmbeddedBundleInternalKey(
              request.params.deploymentId,
              result.previous.embeddedBundleId,
            ),
            request.log,
          );
        }
        await writeAuditEventIfConfigured(
          options.auditEventWriteHandler,
          request,
          {
            action: "binary_version.removed",
            afterState: null,
            beforeState: result.previous as unknown as Record<string, unknown>,
            resourceId: result.previous.id,
            resourceType: "binary_version",
            result: "success",
            teamId: result.teamId,
          },
        );
      }

      return {
        delivery_changes: result.deliveryChanges.map(
          toBinaryVersionDeliveryChangeWire,
        ),
        job: result.job ? toReleaseJobWire(result.job) : null,
        preview_token: result.previewToken,
        previous: toBinaryVersionWire(result.previous),
        reconcile: toBinaryVersionReconcileWire(result.reconcile),
      };
    },
  );
}

function invalidBinaryVersionProblem(): ProblemDetails {
  return singleFieldValidationProblem(
    INVALID_BINARY_VERSION_ERROR,
    "binaryVersion",
    "invalid_format",
  );
}

function problemForRegisterConflict(
  result: Extract<RegisterBinaryVersionResult, { outcome: "conflict" }>,
  binaryVersion: string,
): ProblemDetails {
  if (result.reason === "active_release_job_exists") {
    return createProblem({
      detail: "deployment already has an active queued or running release job",
      extensions: {
        active_job: toActiveJobWire(result.activeJob),
      },
      status: 409,
      typeSuffix: "active-release-job",
    });
  }

  if (result.reason === "preview_changed") {
    return createPreviewChangedProblem(binaryVersion);
  }

  if (result.reason === "platform_differs") {
    return createProblem({
      detail: `this deployment has a registered ${result.stored.platform} build (binary version ${result.stored.binaryVersion}), and the artifact is an ${result.incomingPlatform} build; a deployment holds the builds of one platform`,
      extensions: {
        binary_version: binaryVersion,
        incoming_platform: result.incomingPlatform,
        reason: result.reason,
        stored: toBinaryVersionWire(result.stored),
        stored_binary_version: result.stored.binaryVersion,
        stored_platform: result.stored.platform,
      },
      status: 409,
      typeSuffix: "binary-version-conflict",
    });
  }

  if (result.reason === "platform_mismatch") {
    return createPlatformMismatchProblem(result, "request");
  }

  const [storedValue, incomingValue, name] =
    result.reason === "registered_fingerprint_differs"
      ? [result.stored.fingerprint, result.incoming.fingerprint, "fingerprint"]
      : [result.stored.embeddedPackageHash, result.incoming.embeddedPackageHash, "embedded bundle"];
  const article = name === "fingerprint" ? "a" : "an";
  const differs =
    incomingValue === null
      ? `is registered with ${article} ${name} and this registration has none`
      : storedValue === null
        ? `is registered without ${article} ${name} and this registration has one`
        : `is already registered with a different ${name}`;
  return createProblem({
    detail: `binary version ${result.stored.binaryVersion} ${differs}; pass force to replace it`,
    extensions: {
      binary_version: result.stored.binaryVersion,
      incoming: {
        artifact_sha256: result.incoming.artifactSha256,
        build_number: result.incoming.buildNumber,
        build_time: result.incoming.buildTime?.toISOString() ?? null,
        checkout_commit: result.incoming.checkoutCommit,
        checkout_dirty: result.incoming.checkoutDirty,
        embedded_package_hash: result.incoming.embeddedPackageHash,
        engine: result.incoming.engine,
        fingerprint: result.incoming.fingerprint,
        fingerprint_source: result.incoming.fingerprintSource,
        platform: result.incoming.platform,
        version_source: result.incoming.versionSource,
      },
      incoming_embedded_package_hash: result.incoming.embeddedPackageHash,
      incoming_engine: result.incoming.engine,
      incoming_fingerprint: result.incoming.fingerprint,
      reason: result.reason,
      stored: toBinaryVersionWire(result.stored),
      stored_embedded_package_hash: result.stored.embeddedPackageHash,
      stored_engine: result.stored.engine,
      stored_fingerprint: result.stored.fingerprint,
      stored_source: result.stored.source,
    },
    status: 409,
    typeSuffix: "binary-version-conflict",
  });
}

function createPreviewChangedProblem(binaryVersion: string): ProblemDetails {
  return createProblem({
    detail: `delivery for binary version ${binaryVersion} changed since the preview; preview again before confirming`,
    extensions: {
      binary_version: binaryVersion,
      reason: "preview_changed",
    },
    status: 409,
    typeSuffix: "binary-version-conflict",
  });
}

function parseOptionalPreviewToken(
  raw: unknown,
): { kind: "error"; problem: ProblemDetails } | { kind: "success"; value: string | undefined } {
  if (raw === undefined) {
    return { kind: "success", value: undefined };
  }
  if (typeof raw !== "string" || raw.length === 0) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "preview_token must be a non-empty string when provided",
        "preview_token",
        typeof raw === "string" ? "invalid_value" : "invalid_type",
      ),
    };
  }
  return { kind: "success", value: raw };
}

function parseDryRunQuery(
  raw: unknown,
): { kind: "error"; problem: ProblemDetails } | { kind: "success"; value: boolean } {
  if (raw === undefined || raw === "false") {
    return { kind: "success", value: false };
  }
  if (raw === "true") {
    return { kind: "success", value: true };
  }
  return {
    kind: "error",
    problem: singleFieldValidationProblem(
      "dry_run must be 'true' or 'false'",
      "dry_run",
      "invalid_value",
    ),
  };
}

function parseRegisterBinaryVersionInput(
  deploymentId: string,
  binaryVersion: string,
  body: unknown,
  registeredBy: string | null,
):
  | { kind: "error"; problem: ProblemDetails }
  | { kind: "success"; value: BinaryVersionRegisterHandlerInput } {
  if (!isValidBinaryVersion(binaryVersion)) {
    return { kind: "error", problem: invalidBinaryVersionProblem() };
  }

  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "request body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const embeddedPackageHash = parseOptionalSha256(
    body.embedded_package_hash,
    "embedded_package_hash",
  );
  if (embeddedPackageHash.kind === "error") {
    return embeddedPackageHash;
  }

  // A registration needs a fingerprint or an embedded hash; which one is the CLI's.
  const hasFingerprint =
    embeddedPackageHash.value === null ||
    (body.fingerprint !== undefined && body.fingerprint !== null);
  let fingerprint: string | null = null;
  let fingerprintSource: BinaryVersionRegistrationValueSource | null = null;
  if (hasFingerprint) {
    const fingerprintError = requiredStringFieldError(
      "fingerprint",
      body.fingerprint,
      "fingerprint is required",
    );
    if (fingerprintError) {
      return {
        kind: "error",
        problem: validationProblem(fingerprintError.message, [fingerprintError]),
      };
    }
    fingerprint = body.fingerprint as string;

    const parsedSource = parseValueSource(body.fingerprint_source, "fingerprint_source");
    if (parsedSource.kind === "error") {
      return parsedSource;
    }
    fingerprintSource = parsedSource.value;
  } else if (body.fingerprint_source !== undefined && body.fingerprint_source !== null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "fingerprint_source must be absent without a fingerprint",
        "fingerprint_source",
        "invalid_combination",
      ),
    };
  }

  const versionSource = parseValueSource(body.version_source, "version_source");
  if (versionSource.kind === "error") {
    return versionSource;
  }

  const engine = parseOptionalNonEmptyString(body.engine, "engine");
  if (engine.kind === "error") {
    return engine;
  }

  const buildNumber = parseOptionalNonEmptyString(body.build_number, "build_number");
  if (buildNumber.kind === "error") {
    return buildNumber;
  }

  const buildTime = parseOptionalIsoTimestamp(body.build_time, "build_time");
  if (buildTime.kind === "error") {
    return buildTime;
  }

  const artifactSha256 = parseOptionalSha256(body.artifact_sha256, "artifact_sha256");
  if (artifactSha256.kind === "error") {
    return artifactSha256;
  }

  const checkoutCommit = parseOptionalNonEmptyString(
    body.checkout_commit,
    "checkout_commit",
  );
  if (checkoutCommit.kind === "error") {
    return checkoutCommit;
  }

  if (
    body.checkout_dirty !== undefined &&
    body.checkout_dirty !== null &&
    typeof body.checkout_dirty !== "boolean"
  ) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "checkout_dirty must be a boolean when provided",
        "checkout_dirty",
        "invalid_type",
      ),
    };
  }

  if (body.force !== undefined && typeof body.force !== "boolean") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "force must be a boolean when provided",
        "force",
        "invalid_type",
      ),
    };
  }

  if (body.dry_run !== undefined && typeof body.dry_run !== "boolean") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "dry_run must be a boolean when provided",
        "dry_run",
        "invalid_type",
      ),
    };
  }

  const previewToken = parseOptionalPreviewToken(body.preview_token);
  if (previewToken.kind === "error") {
    return previewToken;
  }

  const platform = parseOptionalAppPlatform(body.platform, "platform");
  if (platform.kind === "error") {
    return platform;
  }

  return {
    kind: "success",
    value: {
      artifactSha256: artifactSha256.value,
      binaryVersion,
      buildNumber: buildNumber.value,
      buildTime: buildTime.value,
      checkoutCommit: checkoutCommit.value,
      checkoutDirty:
        typeof body.checkout_dirty === "boolean" ? body.checkout_dirty : null,
      deploymentId,
      dryRun: body.dry_run === true,
      embeddedBundle:
        embeddedPackageHash.value === null
          ? null
          : { packageHash: embeddedPackageHash.value, upload: null },
      engine: engine.value,
      fingerprint,
      fingerprintSource,
      force: body.force === true,
      jobId: createReleaseJobId(),
      platform: platform.value,
      ...(previewToken.value !== undefined
        ? { previewToken: previewToken.value }
        : {}),
      registeredBy,
      storedBundleCheck: null,
      versionSource: versionSource.value,
    },
  };
}

function parseValueSource(
  raw: unknown,
  field: string,
):
  | { kind: "error"; problem: ProblemDetails }
  | { kind: "success"; value: BinaryVersionRegistrationValueSource } {
  if (typeof raw !== "string") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${field} must be one of 'artifact', 'project', or 'flag'`,
        field,
        raw === undefined ? "required" : "invalid_type",
      ),
    };
  }
  if (!VALUE_SOURCES.has(raw as BinaryVersionRegistrationValueSource)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${field} must be one of 'artifact', 'project', or 'flag'`,
        field,
        "invalid_value",
      ),
    };
  }
  return { kind: "success", value: raw as BinaryVersionRegistrationValueSource };
}

function parseOptionalNonEmptyString(
  raw: unknown,
  field: string,
): { kind: "error"; problem: ProblemDetails } | { kind: "success"; value: string | null } {
  if (raw === undefined || raw === null) {
    return { kind: "success", value: null };
  }
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${field} must be a non-empty string when provided`,
        field,
        typeof raw === "string" ? "invalid_value" : "invalid_type",
      ),
    };
  }
  return { kind: "success", value: raw.trim() };
}

function parseOptionalIsoTimestamp(
  raw: unknown,
  field: string,
): { kind: "error"; problem: ProblemDetails } | { kind: "success"; value: Date | null } {
  if (raw === undefined || raw === null) {
    return { kind: "success", value: null };
  }
  if (typeof raw !== "string") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${field} must be an ISO 8601 UTC timestamp string`,
        field,
        "invalid_type",
      ),
    };
  }
  const ms = Date.parse(raw);
  if (!ISO_8601_UTC_RE.test(raw) || Number.isNaN(ms)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${field} must be an ISO 8601 UTC timestamp string`,
        field,
        "invalid_format",
      ),
    };
  }
  return { kind: "success", value: new Date(ms) };
}

function parseOptionalSha256(
  raw: unknown,
  field: string,
): { kind: "error"; problem: ProblemDetails } | { kind: "success"; value: string | null } {
  if (raw === undefined || raw === null) {
    return { kind: "success", value: null };
  }
  if (typeof raw !== "string") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${field} must be a 64-character lowercase hexadecimal SHA-256 digest`,
        field,
        "invalid_type",
      ),
    };
  }
  if (!SHA256_HEX_RE.test(raw)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        `${field} must be a 64-character lowercase hexadecimal SHA-256 digest`,
        field,
        "invalid_format",
      ),
    };
  }
  return { kind: "success", value: raw };
}
