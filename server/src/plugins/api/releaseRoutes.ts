import type { FastifyInstance } from "fastify";

import { createProblem, sendProblem, type ProblemDetails } from "../../app/problemDetails";
import type { AppId, DeploymentId, TeamId } from "../../domain";
import { parsePaginationQuery, parseReleasePreviewInput } from "./releaseInput";
import { singleFieldValidationProblem } from "./routeValidation";
import {
  cleanupReleaseUploadArtifacts,
  parseReleaseCreationMultipartInput,
} from "./releaseUpload";
import {
  deploymentRollbackIdempotencyFingerprint,
  parseDeploymentRollbackInput,
  parseReleaseListInput,
  parseReleasePatchInput,
  parseReleasePromoteInput,
  prepareReleaseCreationResponse,
  prepareReleaseLifecycleCreateResponse,
  problemForReleasePreview,
  releaseCreationIdempotencyFingerprint,
  releasePatchAuditAction,
  releasePatchInvalidProblem,
  releasePromoteIdempotencyFingerprint,
} from "./releaseSupport";
import {
  authorizeResourceAccess,
  completeIdempotentRequestIfStarted,
  createAuthorizationProblem,
  createDeploymentNotFoundProblem,
  createReleaseNotFoundProblem,
  createRequestBodyHash,
  RELEASE_MULTIPART_REQUIRED_ERROR,
  requireControlPlanePrincipal,
  sendPreparedJsonResponse,
  startIdempotentRequestIfPresent,
  writeAuditEventIfConfigured,
} from "./routeSupport";
import type {
  ApiRoutesOptions,
  DeploymentParams,
  DeploymentRollbackBody,
  PaginationQuery,
  ReleaseCreationParams,
  ReleaseListQuery,
  ReleasePatchBody,
  ReleasePromoteBody,
  ReleaseReadParams,
} from "./routeTypes";
import {
  toActiveJobWire,
  toReleaseCreationWarningWire,
  toReleaseJobWire,
  toReleaseMetricsWire,
  toReleasePreviewWire,
  toReleaseTargetWire,
  toReleaseWire,
} from "./wireSerializers";

export function registerReleaseRoutes(
  controlPlane: FastifyInstance,
  options: ApiRoutesOptions,
): void {
  controlPlane.post<{
    Body: unknown;
    Params: DeploymentParams;
  }>(
    "/deployments/:deploymentId/release-preview",
    { config: { allowApiToken: true } },
    async (request, reply) => {
      if (!options.releasePreviewHandler) {
        return sendProblem(
          reply,
          createProblem({
            status: 501,
            detail: "Release preview is unavailable.",
          }),
        );
      }

      const { deploymentId } = request.params;
      const authorization = await authorizeResourceAccess(
        options.authorizationService,
        request.controlPlanePrincipal,
        "release.view",
        () => options.authorizationService!.resolveDeploymentScope(deploymentId),
        createDeploymentNotFoundProblem(),
      );
      if (authorization.kind === "error") {
        return sendProblem(reply, authorization.problem);
      }

      const parsed = parseReleasePreviewInput(request.body);
      if (parsed.kind === "error") {
        return sendProblem(reply, parsed.problem);
      }

      const principal = request.controlPlanePrincipal;
      const result = await options.releasePreviewHandler({
        actorUserId: principal?.userId ?? null,
        blockOnFingerprintMismatch: parsed.value.blockOnFingerprintMismatch,
        deploymentId,
        fingerprint: parsed.value.fingerprint,
        fingerprintEngine: parsed.value.fingerprintEngine,
        noDuplicateReleaseError: parsed.value.noDuplicateReleaseError,
        packageHash: parsed.value.packageHash,
        platform: parsed.value.platform,
        signed: parsed.value.signed,
        targetBinaryVersion: parsed.value.targetBinaryVersion,
      });
      if (result.outcome === "not_found") {
        return sendProblem(reply, createDeploymentNotFoundProblem());
      }

      let { canDeploy, deployBlockerReason } = result.preview;
      let deployAuthProblem: ProblemDetails | null = null;
      if (options.authorizationService && principal) {
        const deployAuth = await options.authorizationService.authorize(
          principal,
          "release.deploy",
          {
            appId: result.preview.deployment.appId as AppId,
            deploymentId: result.preview.deployment.id as DeploymentId,
            teamId: result.preview.deployment.teamId as TeamId,
            type: "deployment",
          },
        );
        if (deployAuth.outcome !== "authorized") {
          canDeploy = false;
          deployBlockerReason = "permission_denied";
          deployAuthProblem = createAuthorizationProblem(
            deployAuth,
            createDeploymentNotFoundProblem(),
          );
        }
      }

      const finalPreview = {
        ...result.preview,
        canDeploy,
        deployBlockerReason,
      };
      const problem = problemForReleasePreview({
        deployAuthProblem,
        fingerprint: parsed.value.fingerprint,
        fingerprintEngine: parsed.value.fingerprintEngine,
        packageHash: parsed.value.packageHash,
        preview: finalPreview,
        targetBinaryVersion: parsed.value.targetBinaryVersion,
      });

      return toReleasePreviewWire(finalPreview, problem);
    },
  );

  controlPlane.get<{
    Params: DeploymentParams;
    Querystring: PaginationQuery & { target_release_label?: unknown };
  }>("/deployments/:deploymentId/rollback-preview", async (request, reply) => {
    if (!options.rollbackPreviewHandler) {
      return sendProblem(
        reply,
        createProblem({ status: 501, detail: "Rollback preview is unavailable." }),
      );
    }
    const { deploymentId } = request.params;
    const authorization = await authorizeResourceAccess(
      options.authorizationService,
      request.controlPlanePrincipal,
      "release.deploy",
      () => options.authorizationService!.resolveDeploymentScope(deploymentId),
      createDeploymentNotFoundProblem(),
    );
    if (authorization.kind === "error") return sendProblem(reply, authorization.problem);
    const label = request.query.target_release_label;
    if (label !== undefined && (typeof label !== "string" || !label.trim())) {
      return sendProblem(
        reply,
        singleFieldValidationProblem(
          "Expected a non-empty release label",
          "target_release_label",
          "invalid_value",
        ),
      );
    }
    const page = parsePaginationQuery(request.query);
    if (page.kind === "error") return sendProblem(reply, page.problem);
    const preview = await options.rollbackPreviewHandler(
      deploymentId,
      label?.trim() ?? null,
      request.query.limit !== undefined || request.query.offset !== undefined
        ? page.value
        : undefined,
    );
    if (preview.failure?.reason === "deployment_not_found")
      return sendProblem(reply, createDeploymentNotFoundProblem());
    const target = preview.target;
    return {
      eligible: !preview.failure,
      ...(preview.failure && {
        reason: preview.failure.reason,
        problem: prepareReleaseLifecycleCreateResponse(preview.failure).body,
      }),
      ...(target && {
        target: {
          id: target.id,
          release_label: target.releaseLabel,
          target_package_hash: target.targetPackageHash,
          target_binary_version: target.targetBinaryVersion,
          is_mandatory: target.isMandatory,
          release_notes: target.releaseNotes,
          fingerprint: target.fingerprint,
          fingerprint_engine: target.fingerprintEngine ?? null,
          signature: target.signature,
          signature_hash_algorithm: target.signatureHashAlgorithm,
          rollout_percentage: 100,
        },
      }),
      ...(preview.candidates && { candidates: preview.candidates }),
    };
  });

  controlPlane.post<{
    Body: DeploymentRollbackBody;
    Params: DeploymentParams;
  }>("/deployments/:deploymentId/rollback", { config: { allowApiToken: true } }, async (request, reply) => {
    if (!options.deploymentRollbackHandler) {
      return sendProblem(
        reply,
        createProblem({
          detail: "deployment rollback is not implemented",
          status: 501,
        }),
      );
    }

    const input = parseDeploymentRollbackInput(
      request.params.deploymentId,
      request.body,
      requireControlPlanePrincipal(request).userId,
    );
    if (input.kind === "error") {
      return sendProblem(reply, input.problem);
    }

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

    const idempotency = await startIdempotentRequestIfPresent(
      request,
      options.idempotencyHandler,
      createRequestBodyHash(deploymentRollbackIdempotencyFingerprint(input.value)),
    );
    if (idempotency.kind === "terminal") {
      return sendPreparedJsonResponse(reply, idempotency.response);
    }

    const result = await options.deploymentRollbackHandler(input.value);
    if (result.outcome === "created") {
      await writeAuditEventIfConfigured(
        options.auditEventWriteHandler,
        request,
        {
          action: "release.rolled_back",
          afterState: result.release as unknown as Record<string, unknown>,
          beforeState: null,
          resourceId: result.release.id,
          resourceType: "release",
          result: "success",
          teamId: result.release.teamId,
        },
      );
    }

    const response = prepareReleaseLifecycleCreateResponse(result);
    await completeIdempotentRequestIfStarted(
      options.idempotencyHandler,
      idempotency,
      response,
    );

    return sendPreparedJsonResponse(reply, response);
  });

  controlPlane.post<{ Params: ReleaseCreationParams }>(
    "/deployments/:deploymentId/releases",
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

      if (options.releaseGateCheckHandler) {
        const userId = requireControlPlanePrincipal(request).userId;
        const gate = await options.releaseGateCheckHandler({
          deploymentId: request.params.deploymentId,
          mutation: "create",
          userId,
        });
        if (gate.outcome === "denied") {
          request.log.warn(
            {
              deploymentId: request.params.deploymentId,
              event: "release_gate.refused",
              mutation: "create",
              reason: gate.problem.reason,
              userId,
            },
            "release creation refused by deployment guardrail",
          );
          return sendProblem(reply, gate.problem);
        }
        if (gate.outcome === "not_found") {
          return sendProblem(
            reply,
            gate.reason === "deployment_not_found"
              ? createDeploymentNotFoundProblem()
              : createProblem({
                  detail: "user was not found",
                  status: 404,
                  typeSuffix: "not-found",
                }),
          );
        }
      }

      const hasRuntimeBackedUploadPath =
        options.releaseUploadStorage !== undefined;
      const releaseUploadStorage = options.releaseUploadStorage;

      if (request.isMultipart() && !options.releaseCreationHandler) {
        return sendProblem(
          reply,
          createProblem({
            detail: "release creation is not implemented",
            status: 501,
          }),
        );
      }

      if (hasRuntimeBackedUploadPath && !request.isMultipart()) {
        return sendProblem(
          reply,
          createProblem({
            detail: RELEASE_MULTIPART_REQUIRED_ERROR,
            status: 415,
          }),
        );
      }

      if (!request.isMultipart()) {
        return sendProblem(
          reply,
          createProblem({
            detail: "release creation is not implemented",
            status: 501,
          }),
        );
      }

      const multipartInput = await parseReleaseCreationMultipartInput(
        request,
        request.params.deploymentId,
        requireControlPlanePrincipal(request).userId,
        releaseUploadStorage,
        options.releaseCreationPreflightHandler,
        options.maxUploadSizeBytes,
      );

      if (multipartInput.kind === "error") {
        return sendProblem(reply, multipartInput.problem);
      }

      const stagedReleaseUploadStorage = releaseUploadStorage;
      if (!stagedReleaseUploadStorage) {
        return sendProblem(
          reply,
          createProblem({
            detail: "release creation is not implemented",
            status: 501,
          }),
        );
      }

      if (!options.releaseCreationHandler) {
        await cleanupReleaseUploadArtifacts(
          stagedReleaseUploadStorage,
          multipartInput.stagedBundleStorageKey,
          multipartInput.stagedSourceMapStorageKey,
        );

        return sendProblem(
          reply,
          createProblem({
            detail: "release creation is not implemented",
            status: 501,
          }),
        );
      }

      const idempotency = await startIdempotentRequestIfPresent(
        request,
        options.idempotencyHandler,
        createRequestBodyHash(
          releaseCreationIdempotencyFingerprint(multipartInput.input),
        ),
      );
      if (idempotency.kind === "terminal") {
        await cleanupReleaseUploadArtifacts(
          stagedReleaseUploadStorage,
          multipartInput.stagedBundleStorageKey,
          multipartInput.stagedSourceMapStorageKey,
        );
        return sendPreparedJsonResponse(reply, idempotency.response);
      }

      const result = await options
        .releaseCreationHandler(multipartInput.input)
        .catch(async (error) => {
          await cleanupReleaseUploadArtifacts(
            stagedReleaseUploadStorage,
            multipartInput.stagedBundleStorageKey,
            multipartInput.stagedSourceMapStorageKey,
          );
          throw error;
        });

      if (result.outcome !== "created") {
        await cleanupReleaseUploadArtifacts(
          stagedReleaseUploadStorage,
          multipartInput.stagedBundleStorageKey,
          multipartInput.stagedSourceMapStorageKey,
        );
      }

      if (result.outcome === "created") {
        await writeAuditEventIfConfigured(
          options.auditEventWriteHandler,
          request,
          {
            action: "release.created",
            afterState: result.release as unknown as Record<string, unknown>,
            beforeState: null,
            resourceId: result.release.id,
            resourceType: "release",
            result: "success",
            teamId: result.release.teamId,
          },
        );
      }

      const response = prepareReleaseCreationResponse(result);
      await completeIdempotentRequestIfStarted(
        options.idempotencyHandler,
        idempotency,
        response,
      );

      return sendPreparedJsonResponse(reply, response);
    },
  );

  controlPlane.get<{
    Params: ReleaseCreationParams;
    Querystring: ReleaseListQuery;
  }>("/deployments/:deploymentId/releases", async (request, reply) => {
    const input = parseReleaseListInput(
      request.params.deploymentId,
      request.query,
    );
    if (input.kind === "error") {
      return sendProblem(reply, input.problem);
    }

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

    if (!options.releaseListHandler) {
      return sendProblem(
        reply,
        createProblem({
          detail: "release list is not implemented",
          status: 501,
        }),
      );
    }

    const result = await options.releaseListHandler(input.value);

    if (result.outcome === "not_found") {
      return sendProblem(reply, createDeploymentNotFoundProblem());
    }

    return {
      pagination: result.pagination,
      releases: result.releases.map((entry) => ({
        job: entry.job ? toReleaseJobWire(entry.job) : null,
        ...(entry.metrics ? { metrics: toReleaseMetricsWire(entry.metrics) } : {}),
        release: toReleaseWire(entry.release),
      })),
    };
  });

  controlPlane.get<{ Params: ReleaseReadParams }>(
    "/releases/:releaseId",
    async (request, reply) => {
      if (!options.releaseReadHandler) {
        return sendProblem(
          reply,
          createProblem({
            detail: "release lookup is not implemented",
            status: 501,
          }),
        );
      }

      const authorization = await authorizeResourceAccess(
        options.authorizationService,
        request.controlPlanePrincipal,
        "release.view",
        () =>
          options.authorizationService!.resolveReleaseScope(
            request.params.releaseId,
          ),
        createReleaseNotFoundProblem(),
      );
      if (authorization.kind === "error") {
        return sendProblem(reply, authorization.problem);
      }

      const result = await options.releaseReadHandler(
        request.params.releaseId,
      );

      if (result.outcome === "not_found") {
        return sendProblem(
          reply,
          createProblem({
            detail: "release was not found",
            extensions: {
              outcome: result.outcome,
              reason: result.reason,
            },
            status: 404,
            typeSuffix: "not-found",
          }),
        );
      }

      return {
        job: result.job ? toReleaseJobWire(result.job) : null,
        release: toReleaseWire(result.release, result.phasedRollout ?? null),
        targets: (result.targets ?? []).map(toReleaseTargetWire),
      };
    },
  );

  controlPlane.post<{
    Body: ReleasePromoteBody;
    Params: ReleaseReadParams;
  }>("/releases/:releaseId/promote", { config: { allowApiToken: true } }, async (request, reply) => {
    if (!options.releasePromoteHandler) {
      return sendProblem(
        reply,
        createProblem({
          detail: "release promote is not implemented",
          status: 501,
        }),
      );
    }

    const input = parseReleasePromoteInput(
      request.params.releaseId,
      request.body,
      requireControlPlanePrincipal(request).userId,
    );
    if (input.kind === "error") {
      return sendProblem(reply, input.problem);
    }

    const sourceAuthorization = await authorizeResourceAccess(
      options.authorizationService,
      request.controlPlanePrincipal,
      "release.view",
      () =>
        options.authorizationService!.resolveReleaseScope(
          request.params.releaseId,
        ),
      createReleaseNotFoundProblem(),
    );
    if (sourceAuthorization.kind === "error") {
      return sendProblem(reply, sourceAuthorization.problem);
    }

    const destinationAuthorization = await authorizeResourceAccess(
      options.authorizationService,
      request.controlPlanePrincipal,
      "release.deploy",
      () =>
        options.authorizationService!.resolveDeploymentScope(
          input.value.destinationDeploymentId,
        ),
      createDeploymentNotFoundProblem(),
    );
    if (destinationAuthorization.kind === "error") {
      return sendProblem(reply, destinationAuthorization.problem);
    }

    if (options.releaseGateCheckHandler) {
      const userId = requireControlPlanePrincipal(request).userId;
      const gate = await options.releaseGateCheckHandler({
        deploymentId: input.value.destinationDeploymentId,
        mutation: "promote",
        userId,
      });
      if (gate.outcome === "denied") {
        request.log.warn(
          {
            deploymentId: input.value.destinationDeploymentId,
            event: "release_gate.refused",
            mutation: "promote",
            reason: gate.problem.reason,
            userId,
          },
          "release promotion refused by deployment guardrail",
        );
        return sendProblem(reply, gate.problem);
      }
      if (gate.outcome === "not_found") {
        return sendProblem(
          reply,
          gate.reason === "deployment_not_found"
            ? createDeploymentNotFoundProblem()
            : createProblem({
                detail: "user was not found",
                status: 404,
                typeSuffix: "not-found",
              }),
        );
      }
    }

    const idempotency = await startIdempotentRequestIfPresent(
      request,
      options.idempotencyHandler,
      createRequestBodyHash(releasePromoteIdempotencyFingerprint(input.value)),
    );
    if (idempotency.kind === "terminal") {
      return sendPreparedJsonResponse(reply, idempotency.response);
    }

    const result = await options.releasePromoteHandler(input.value);
    if (result.outcome === "created") {
      await writeAuditEventIfConfigured(
        options.auditEventWriteHandler,
        request,
        {
          action: "release.promoted",
          afterState: result.release as unknown as Record<string, unknown>,
          beforeState: null,
          resourceId: result.release.id,
          resourceType: "release",
          result: "success",
          teamId: result.release.teamId,
        },
      );
    }

    const response = prepareReleaseLifecycleCreateResponse(result);
    await completeIdempotentRequestIfStarted(
      options.idempotencyHandler,
      idempotency,
      response,
    );

    return sendPreparedJsonResponse(reply, response);
  });

  controlPlane.patch<{ Body: { paused?: unknown }; Params: ReleaseReadParams }>(
    "/releases/:releaseId/phased-rollout", { config: { allowApiToken: true } }, async (request, reply) => {
      const { releaseId } = request.params;
      const authorization = await authorizeResourceAccess(
        options.authorizationService, request.controlPlanePrincipal, "release.deploy",
        () => options.authorizationService!.resolveReleaseScope(releaseId), createReleaseNotFoundProblem(),
      );
      if (authorization.kind === "error") return sendProblem(reply, authorization.problem);
      const paused = request.body?.paused;
      if (typeof paused !== "boolean") {
        return sendProblem(reply, singleFieldValidationProblem("paused must be a boolean", "paused", "invalid_type"));
      }
      if (!options.rolloutPauseHandler) {
        return sendProblem(reply, createProblem({ status: 501, detail: "Phased rollout is unavailable." }));
      }
      const result = await options.rolloutPauseHandler(releaseId, paused);
      if (result.outcome === "not_found") return sendProblem(reply, createReleaseNotFoundProblem());
      await writeAuditEventIfConfigured(options.auditEventWriteHandler, request, {
        action: paused ? "release.phased_rollout_paused" : "release.phased_rollout_resumed",
        afterState: { paused }, beforeState: null, resourceId: releaseId,
        resourceType: "release", result: "success", teamId: result.release.teamId,
      });
      return { release: toReleaseWire(result.release, result.phasedRollout ?? null) };
    },
  );

  controlPlane.patch<{
    Body: ReleasePatchBody;
    Params: ReleaseReadParams;
  }>("/releases/:releaseId", { config: { allowApiToken: true } }, async (request, reply) => {
    const authorization = await authorizeResourceAccess(
      options.authorizationService,
      request.controlPlanePrincipal,
      "release.deploy",
      () =>
        options.authorizationService!.resolveReleaseScope(
          request.params.releaseId,
        ),
      createReleaseNotFoundProblem(),
    );
    if (authorization.kind === "error") {
      return sendProblem(reply, authorization.problem);
    }

    const input = parseReleasePatchInput(
      request.params.releaseId,
      request.body,
      requireControlPlanePrincipal(request).userId,
    );

    if (input.kind === "error") {
      return sendProblem(reply, input.problem);
    }

    if (input.kind === "not_modified") {
      reply.status(204);
      return reply.send();
    }

    if (!options.releasePatchHandler) {
      return sendProblem(
        reply,
        createProblem({
          detail: "release patch is not implemented",
          status: 501,
        }),
      );
    }

    const result = await options.releasePatchHandler(input.value);

    if (result.outcome === "updated") {
      await writeAuditEventIfConfigured(
        options.auditEventWriteHandler,
        request,
        {
          action: releasePatchAuditAction(input.value),
          afterState: result.release as unknown as Record<string, unknown>,
          beforeState: null,
          resourceId: result.release.id,
          resourceType: "release",
          result: "success",
          teamId: result.release.teamId,
        },
      );

      return {
        job: result.job ? toReleaseJobWire(result.job) : null,
        release: toReleaseWire(result.release),
        ...(result.warnings?.length
          ? { warnings: result.warnings.map(toReleaseCreationWarningWire) }
          : {}),
      };
    }

    if (result.outcome === "not_modified") {
      reply.status(204);
      return reply.send();
    }

    if (result.outcome === "not_found") {
      return sendProblem(
        reply,
        createProblem({
          detail: "release was not found",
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

    return sendProblem(
      reply,
      result.reason === "status_transition_not_allowed"
        ? createProblem({
            detail: "status transition is not allowed for this release",
            status: 400,
            typeSuffix: "invalid-status-transition",
          })
        : releasePatchInvalidProblem(result.reason),
    );
  });
}
