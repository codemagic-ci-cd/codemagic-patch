import type { FastifyBaseLogger, FastifyRequest } from "fastify";

import type { StorageAdapter } from "../../adapters";
import type { ProblemDetails } from "../../app/problemDetails";
import type {
  BinaryVersionRegisterHandlerInput,
  BinaryVersionRouteHandlers,
} from "../../app/types";
import type { RegisterBinaryVersionResult } from "../../repositories";
import { readBundleTreeFromZipBuffer } from "../../worker/bundleTree";
import { makeEmbeddedBundleInternalKey } from "../../worker/artifactKeys";
import { createEmbeddedBundleId } from "./releaseIds";
import {
  createAggregateSizeLimitedStream,
  createPayloadTooLargeProblem,
  drainMultipartPart,
  isPayloadTooLargeError,
  parseMultipartJson,
  AggregateUploadSizeLimitExceededError,
} from "./releaseUpload";
import {
  DUPLICATE_METADATA_PART_ERROR,
  INVALID_METADATA_PART_ERROR,
  INVALID_MULTIPART_ORDER_ERROR,
} from "./routeSupport";
import { singleFieldValidationProblem } from "./routeValidation";

const MISSING_EMBEDDED_BUNDLE_MULTIPART_FIELDS_ERROR =
  "multipart registration requires metadata and one embedded_bundle file part";

export type RegisterRouteOutcome =
  | { kind: "error"; problem: ProblemDetails }
  | {
      input: BinaryVersionRegisterHandlerInput;
      kind: "success";
      result: RegisterBinaryVersionResult;
    };

type MultipartRegistrationInput = {
  conflictProblem: (
    result: Extract<RegisterBinaryVersionResult, { outcome: "conflict" }>,
  ) => ProblemDetails;
  deploymentId: string;
  deploymentNotFoundProblem: ProblemDetails;
  handlers: BinaryVersionRouteHandlers;
  maxUploadSizeBytes: number;
  parseMetadata: (
    body: Record<string, unknown>,
  ) =>
    | { kind: "error"; problem: ProblemDetails }
    | { kind: "success"; value: BinaryVersionRegisterHandlerInput };
  request: FastifyRequest;
  storage: StorageAdapter;
};

/**
 * A registration with its embedded bundle: `metadata`, then `embedded_bundle`.
 * After `metadata` a dry run answers every `409` before the bundle is stored;
 * those `409`s read the rest of the body first, so a fetch client receives
 * them instead of a reset connection. No storage call runs inside the
 * registration's transaction: the bundle is verified and copied to its own key
 * before it, and the keys no row names are deleted after it.
 *
 * Two objects are written here and each has one owner. The staged upload is
 * never named by a row, so it goes on every exit. The copy at the bundle's key
 * goes only when the database says no row names it.
 */
export async function registerBinaryVersionMultipart(
  input: MultipartRegistrationInput,
): Promise<RegisterRouteOutcome> {
  const bundleId = createEmbeddedBundleId();
  const stagedKey = `_internal/uploads/binary-versions/${bundleId}/bundle.zip`;
  const staging = { key: stagedKey, written: false };
  try {
    return await receiveAndRegister(input, bundleId, staging);
  } finally {
    if (staging.written) {
      await deleteQuietly(input.storage, stagedKey, input.request.log);
    }
  }
}

async function receiveAndRegister(
  input: MultipartRegistrationInput,
  bundleId: string,
  staging: { key: string; written: boolean },
): Promise<RegisterRouteOutcome> {
  const stagedKey = staging.key;
  const { storage } = input;
  const uploadSizeState = { maxBytes: input.maxUploadSizeBytes, totalBytes: 0 };
  let metadata: BinaryVersionRegisterHandlerInput | null = null;
  let preview: Extract<RegisterBinaryVersionResult, { previewToken: string }> | null =
    null;
  let pendingProblem: ProblemDetails | null = null;
  let staged = false;
  let partIndex = 0;

  try {
    for await (const part of input.request.parts()) {
      partIndex += 1;

      if (partIndex === 1 && part.fieldname !== "metadata") {
        await drainMultipartPart(part, uploadSizeState);
        return errorOutcome(
          singleFieldValidationProblem(
            INVALID_MULTIPART_ORDER_ERROR,
            "metadata",
            "invalid_multipart_order",
          ),
        );
      }

      if (pendingProblem !== null) {
        await drainMultipartPart(part, uploadSizeState);
        continue;
      }

      if (part.fieldname === "metadata") {
        if (metadata) {
          await drainMultipartPart(part, uploadSizeState);
          return errorOutcome(
            singleFieldValidationProblem(
              DUPLICATE_METADATA_PART_ERROR,
              "metadata",
              "duplicate_part",
            ),
          );
        }

        let body: Record<string, unknown>;
        try {
          if (part.type !== "field") {
            throw new Error("metadata must be a field");
          }
          body = parseMultipartJson(part.value);
        } catch {
          await drainMultipartPart(part, uploadSizeState);
          return errorOutcome(
            singleFieldValidationProblem(
              INVALID_METADATA_PART_ERROR,
              "metadata",
              "invalid_json",
            ),
          );
        }

        const parsed = input.parseMetadata(body);
        if (parsed.kind === "error") {
          return errorOutcome(parsed.problem);
        }
        if (parsed.value.dryRun) {
          return errorOutcome(
            singleFieldValidationProblem(
              "dry_run is not accepted with an embedded bundle; preview with a JSON body",
              "dry_run",
              "invalid_combination",
            ),
          );
        }
        if (!parsed.value.embeddedBundle) {
          return errorOutcome(
            singleFieldValidationProblem(
              "embedded_package_hash is required with an embedded_bundle part",
              "embedded_package_hash",
              "required",
            ),
          );
        }
        metadata = parsed.value;

        const previewResult = await input.handlers.register({
          ...metadata,
          dryRun: true,
        });
        if (previewResult.outcome === "not_found") {
          return errorOutcome(input.deploymentNotFoundProblem);
        }
        if (previewResult.outcome === "conflict") {
          pendingProblem = input.conflictProblem(previewResult);
        } else if (
          metadata.previewToken !== undefined &&
          metadata.previewToken !== previewResult.previewToken
        ) {
          pendingProblem = input.conflictProblem({
            outcome: "conflict",
            reason: "preview_changed",
          });
        } else {
          preview = previewResult;
        }
        continue;
      }

      if (part.fieldname === "embedded_bundle" && part.type === "file" && !staged) {
        staged = true;
        staging.written = true;
        await storage.put(
          stagedKey,
          createAggregateSizeLimitedStream(part.file, uploadSizeState),
          { contentType: part.mimetype },
        );
        continue;
      }

      await drainMultipartPart(part, uploadSizeState);
      return errorOutcome(missingPartsProblem());
    }
  } catch (error) {
    if (
      isPayloadTooLargeError(error) ||
      error instanceof AggregateUploadSizeLimitExceededError
    ) {
      return errorOutcome(createPayloadTooLargeProblem());
    }
    throw error;
  }

  if (pendingProblem !== null) {
    return errorOutcome(pendingProblem);
  }
  if (!metadata || !preview || !staged) {
    return errorOutcome(missingPartsProblem());
  }

  const packageHash = metadata.embeddedBundle!.packageHash;
  const bundleKey = makeEmbeddedBundleInternalKey(input.deploymentId, bundleId);
  const zip = await storage.getBuffer(stagedKey);
  if (!zip) {
    throw new Error(`Expected staged embedded bundle to exist: ${stagedKey}`);
  }

  let tree: ReturnType<typeof readBundleTreeFromZipBuffer>;
  try {
    tree = readBundleTreeFromZipBuffer(zip);
  } catch {
    return errorOutcome(
      singleFieldValidationProblem(
        "embedded_bundle archive is invalid",
        "embedded_bundle",
        "invalid_archive",
      ),
    );
  }
  if (tree.packageHash !== packageHash) {
    return errorOutcome(
      singleFieldValidationProblem(
        `embedded_bundle hashes to ${tree.packageHash}, not to embedded_package_hash ${packageHash}`,
        "embedded_bundle",
        "invalid_value",
      ),
    );
  }

  // From here the copy exists, and everything up to the registration's answer
  // is inside the block that decides what becomes of it.
  await storage.copy(stagedKey, bundleKey);
  let registerInput: BinaryVersionRegisterHandlerInput;
  let result: RegisterBinaryVersionResult;
  try {
    const stored = preview.previous;
    const storedBundleCheck =
      stored?.embeddedPackageHash === packageHash && stored.embeddedBundleId !== null
        ? {
            bundleId: stored.embeddedBundleId,
            exists:
              (await storage.head(
                makeEmbeddedBundleInternalKey(input.deploymentId, stored.embeddedBundleId),
              )) !== null,
          }
        : null;

    registerInput = {
      ...metadata,
      embeddedBundle: {
        packageHash,
        upload: { bundleId, fileCount: tree.entries.length, size: zip.length },
      },
      storedBundleCheck,
    };
    result = await input.handlers.register(registerInput);
  } catch (error) {
    await deleteCopyUnlessNamed(input, metadata.binaryVersion, bundleId);
    throw error;
  }
  await deleteUnnamedBundles(
    storage,
    input.request.log,
    input.deploymentId,
    bundleId,
    result,
  );

  return { input: registerInput, kind: "success", result };
}

/**
 * The registration did not answer. That is not a rollback: the row can be
 * committed when what failed came after the commit, or when only its
 * acknowledgement was lost. So the database is asked, and the copy goes only
 * when the row names another bundle or none. With no answer it stays: an
 * object no row names is harmless, a row whose object is gone is not.
 */
async function deleteCopyUnlessNamed(
  input: Pick<MultipartRegistrationInput, "deploymentId" | "handlers" | "request" | "storage">,
  binaryVersion: string,
  bundleId: string,
): Promise<void> {
  const found = await input.handlers
    .get(input.deploymentId, binaryVersion)
    .catch(() => null);
  if (found === null) {
    return;
  }

  const named = found.outcome === "found" ? found.record.embeddedBundleId : null;
  if (named !== bundleId) {
    await deleteQuietly(
      input.storage,
      makeEmbeddedBundleInternalKey(input.deploymentId, bundleId),
      input.request.log,
    );
  }
}

/**
 * After the transaction: deletes the copy this request wrote unless the row
 * now names it, and the key the row named before when the row moved off it.
 * Best effort; an object no row names is harmless.
 */
export async function deleteUnnamedBundles(
  storage: StorageAdapter | undefined,
  log: FastifyBaseLogger,
  deploymentId: string,
  writtenBundleId: string | null,
  result: RegisterBinaryVersionResult,
): Promise<void> {
  if (!storage) {
    return;
  }

  const unnamed = new Set<string>();
  if (!("record" in result)) {
    if (writtenBundleId) {
      unnamed.add(writtenBundleId);
    }
  } else {
    const named = result.record.embeddedBundleId;
    if (writtenBundleId && writtenBundleId !== named) {
      unnamed.add(writtenBundleId);
    }
    const before = result.previous?.embeddedBundleId ?? null;
    if (before && before !== named) {
      unnamed.add(before);
    }
  }

  await Promise.all(
    [...unnamed].map((id) =>
      deleteQuietly(storage, makeEmbeddedBundleInternalKey(deploymentId, id), log),
    ),
  );
}

// Never fails the request: an object no row names is harmless, but an operator
// should see that it is left behind.
export async function deleteQuietly(
  storage: StorageAdapter,
  key: string,
  log: FastifyBaseLogger,
): Promise<void> {
  await storage.delete(key).catch((error: unknown) => {
    log.warn(
      { error: error instanceof Error ? error.message : String(error), key },
      "embedded bundle cleanup failed",
    );
  });
}

function missingPartsProblem(): ProblemDetails {
  return singleFieldValidationProblem(
    MISSING_EMBEDDED_BUNDLE_MULTIPART_FIELDS_ERROR,
    "embedded_bundle",
    "required",
  );
}

function errorOutcome(problem: ProblemDetails): RegisterRouteOutcome {
  return { kind: "error", problem };
}
