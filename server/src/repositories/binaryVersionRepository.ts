import { createHash, randomUUID } from "node:crypto";

import type { Pool } from "pg";

import type { DatabasePool } from "../db";
import { withTransaction } from "../db";
import type {
  AppPlatform,
  BinaryVersionFingerprint,
  BinaryVersionPlatform,
  BinaryVersionRegistrationValueSource,
  DeploymentId,
  Release,
  ReleaseId,
  ReleaseJob,
  ReleaseJobId,
  ReleaseStatus,
  ReleaseTarget,
  TeamId,
  UserId,
} from "../domain";
import {
  collectCountingTargetIdsByVersion,
  compareBinaryVersions,
  computeVersionChain,
  embeddedBaselineAccepts,
  releaseQualifiesForFingerprintTarget,
  resolveTargetsForRelease,
  sortBinaryVersions,
  type BinaryVersionRegistryEntry,
} from "../worker/index";
import { findPlatformMismatch, type PlatformMismatch } from "../platformMismatch";
import { loadActiveTargetsByBinaryVersion } from "./deliveryState";
import {
  mapBinaryVersionFingerprintRow,
  mapReleaseJobRow,
  mapReleaseRow,
  type BinaryVersionFingerprintRow,
  type DeploymentRow,
  type ReleaseJobRow,
  type ReleaseRow,
} from "./rowMappers";

export interface BinaryVersionDeliveryReleaseRef {
  id: ReleaseId;
  releaseLabel: string;
  status: ReleaseStatus;
  targetPackageHash: string | null;
  createdAt: Date;
  isMandatory: boolean;
}

export interface BinaryVersionDeliveryChange {
  binaryVersion: string;
  head: {
    before: BinaryVersionDeliveryReleaseRef | null;
    after: BinaryVersionDeliveryReleaseRef | null;
  };
  fallback: {
    before: BinaryVersionDeliveryReleaseRef | null;
    after: BinaryVersionDeliveryReleaseRef | null;
  };
}

// Releases that join or leave a version's chain behind its head and rollout
// fallback; they change manifests (the mandatory flag) without a delivery change.
export interface BinaryVersionChainChange {
  added: BinaryVersionDeliveryReleaseRef[];
  binaryVersion: string;
  removed: BinaryVersionDeliveryReleaseRef[];
}

export interface BinaryVersionReconcilePlan {
  chainChanges: BinaryVersionChainChange[];
  release: BinaryVersionDeliveryReleaseRef;
}

export interface BinaryVersionRecord extends BinaryVersionFingerprint {
  registeredByEmail: string | null;
}

export interface BinaryVersionListEntry extends BinaryVersionRecord {
  currentRelease: BinaryVersionDeliveryReleaseRef | null;
}

// What a registration does for its embedded bundle: a job on the head after
// it, or nothing because that head is older than the build or there is none.
export type BinaryVersionBundleReconcile =
  | "head_older_than_build"
  | "no_head"
  | "scheduled";

export interface ActiveJobConflictInfo {
  jobId: ReleaseJobId;
  releaseId: ReleaseId;
  status: "queued" | "running";
}

export interface RegisterBinaryVersionInput {
  artifactSha256: string | null;
  binaryVersion: string;
  buildNumber: string | null;
  buildTime: Date | null;
  checkoutCommit: string | null;
  checkoutDirty: boolean | null;
  deploymentId: DeploymentId;
  dryRun: boolean;
  embeddedBundle: RegisterEmbeddedBundleInput | null;
  engine: string | null;
  fingerprint: string | null;
  fingerprintSource: BinaryVersionRegistrationValueSource | null;
  force: boolean;
  jobId: ReleaseJobId;
  now: Date;
  /** The platform the registration names, kept on the row; refused when the app records the other one, also under `force`. */
  platform: BinaryVersionPlatform | null;
  previewToken?: string;
  registeredBy: UserId | null;
  /** The request's look at the stored bundle before the transaction, when it kept the incoming hash. */
  storedBundleCheck: StoredEmbeddedBundleCheck | null;
  versionSource: BinaryVersionRegistrationValueSource;
}

export interface RegisterEmbeddedBundleInput {
  packageHash: string;
  /** The verified upload, already at its own key; null only on a dry run. */
  upload: { bundleId: string; fileCount: number; size: number } | null;
}

export interface StoredEmbeddedBundleCheck {
  bundleId: string;
  exists: boolean;
}

export interface BinaryVersionIncomingProvenance {
  artifactSha256: string | null;
  buildNumber: string | null;
  buildTime: Date | null;
  checkoutCommit: string | null;
  checkoutDirty: boolean | null;
  embeddedPackageHash: string | null;
  engine: string | null;
  fingerprint: string | null;
  fingerprintSource: BinaryVersionRegistrationValueSource | null;
  platform: BinaryVersionPlatform | null;
  versionSource: BinaryVersionRegistrationValueSource;
}

export type RegisterBinaryVersionResult =
  | {
      bundleReconcile: BinaryVersionBundleReconcile | null;
      deliveryChanges: BinaryVersionDeliveryChange[];
      job: ReleaseJob | null;
      outcome: "created" | "replaced" | "unchanged";
      previewToken: string;
      previous: BinaryVersionRecord | null;
      reconcile: BinaryVersionReconcilePlan | null;
      record: BinaryVersionRecord;
      teamId: TeamId;
    }
  | {
      activeJob: ActiveJobConflictInfo;
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      incoming: BinaryVersionIncomingProvenance;
      outcome: "conflict";
      reason: "registered_embedded_bundle_differs" | "registered_fingerprint_differs";
      stored: BinaryVersionRecord;
    }
  | {
      incomingPlatform: BinaryVersionPlatform;
      outcome: "conflict";
      reason: "platform_differs";
      stored: BinaryVersionRecord;
    }
  | {
      outcome: "conflict";
      reason: "preview_changed";
    }
  | (PlatformMismatch & {
      outcome: "conflict";
      reason: "platform_mismatch";
    })
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export type ListBinaryVersionsResult =
  | {
      binaryVersions: BinaryVersionListEntry[];
      outcome: "found";
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface RemoveBinaryVersionInput {
  binaryVersion: string;
  deploymentId: DeploymentId;
  dryRun: boolean;
  jobId: ReleaseJobId;
  now: Date;
  previewToken?: string;
  requestedBy: UserId | null;
}

export type GetBinaryVersionResult =
  | {
      outcome: "found";
      record: BinaryVersionFingerprint;
    }
  | {
      outcome: "not_found";
      reason: "binary_version_not_found" | "deployment_not_found";
    };

export type RemoveBinaryVersionResult =
  | {
      deliveryChanges: BinaryVersionDeliveryChange[];
      job: ReleaseJob | null;
      outcome: "removed";
      previewToken: string;
      previous: BinaryVersionRecord;
      reconcile: BinaryVersionReconcilePlan | null;
      teamId: TeamId;
    }
  | {
      activeJob: ActiveJobConflictInfo;
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "conflict";
      reason: "preview_changed";
    }
  | {
      outcome: "not_found";
      reason: "binary_version_not_found" | "deployment_not_found";
    };

export interface BinaryVersionRepository {
  getBinaryVersion(
    deploymentId: DeploymentId,
    binaryVersion: string,
  ): Promise<GetBinaryVersionResult>;
  listBinaryVersions(deploymentId: DeploymentId): Promise<ListBinaryVersionsResult>;
  registerBinaryVersion(
    input: RegisterBinaryVersionInput,
  ): Promise<RegisterBinaryVersionResult>;
  removeBinaryVersion(
    input: RemoveBinaryVersionInput,
  ): Promise<RemoveBinaryVersionResult>;
}

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

type BinaryVersionWithEmailRow = BinaryVersionFingerprintRow & {
  registered_by_email: string | null;
};

const REGISTRATION_JOB_SAVEPOINT = "binary_version_job_insert";
const ACTIVE_RELEASE_JOB_CONSTRAINT = "idx_release_job_deployment_active";

export function createPostgresBinaryVersionRepository(
  pool: DatabasePool | Pool,
): BinaryVersionRepository {
  return {
    async listBinaryVersions(deploymentId) {
      return withTransaction(pool, async (client) => {
        const deploymentResult = await client.query<{ id: string }>(
          "SELECT id FROM deployment WHERE id = $1",
          [deploymentId],
        );
        if (!deploymentResult.rows[0]) {
          return { outcome: "not_found", reason: "deployment_not_found" };
        }

        const rows = await loadBinaryVersionRows(client, deploymentId);
        const { activeTargetsByBinaryVersion, publishedReleases } =
          await loadPublishedDeliveryState(client, deploymentId);
        const registry = buildRegistryMap(rows);
        const releasesById = new Map(publishedReleases.map((r) => [r.id, r]));
        const counting = collectCountingTargetIdsByVersion(
          activeTargetsByBinaryVersion,
          releasesById,
          registry,
        );

        const entries: BinaryVersionListEntry[] = rows
          .map((row) => {
            const chain = computeVersionChain(
              row.binaryVersion,
              publishedReleases,
              counting,
            );
            return {
              ...row,
              currentRelease: toDeliveryReleaseRef(chain[0] ?? null),
            };
          })
          .sort((left, right) =>
            compareBinaryVersions(right.binaryVersion, left.binaryVersion),
          );

        return {
          binaryVersions: entries,
          outcome: "found",
        };
      });
    },

    async getBinaryVersion(deploymentId, binaryVersion) {
      // One row while the deployment exists; its columns are null without a registration.
      const result = await pool.query<BinaryVersionFingerprintRow>(
        `
          SELECT bvf.*
          FROM deployment d
          LEFT JOIN binary_version_fingerprint bvf
            ON bvf.deployment_id = d.id AND bvf.binary_version = $2
          WHERE d.id = $1
        `,
        [deploymentId, binaryVersion],
      );
      const row = result.rows[0];
      if (!row) {
        return { outcome: "not_found", reason: "deployment_not_found" };
      }
      if (row.id === null) {
        return { outcome: "not_found", reason: "binary_version_not_found" };
      }
      return { outcome: "found", record: mapBinaryVersionFingerprintRow(row) };
    },

    async registerBinaryVersion(input) {
      if (!input.dryRun && input.embeddedBundle && !input.embeddedBundle.upload) {
        throw new Error("a registration that names an embedded hash needs its verified upload");
      }

      return withTransaction(pool, async (client) => {
        const deploymentResult = await client.query<DeploymentRow>(
          "SELECT * FROM deployment WHERE id = $1 FOR UPDATE",
          [input.deploymentId],
        );
        const deploymentRow = deploymentResult.rows[0];
        if (!deploymentRow) {
          return { outcome: "not_found", reason: "deployment_not_found" };
        }

        const appResult = await client.query<{ platform: AppPlatform | null }>(
          "SELECT platform FROM app WHERE id = $1",
          [deploymentRow.app_id],
        );
        const platformMismatch = findPlatformMismatch(
          appResult.rows[0]?.platform ?? null,
          input.platform,
        );
        if (platformMismatch) {
          return {
            ...platformMismatch,
            outcome: "conflict",
            reason: "platform_mismatch",
          };
        }

        const existingRows = await loadBinaryVersionRows(client, input.deploymentId);
        const existing =
          existingRows.find((row) => row.binaryVersion === input.binaryVersion) ?? null;

        // A deployment key ships in the binaries of one platform. --force
        // replaces this version's own row, so that row does not count then.
        const otherPlatformRow =
          input.platform === null
            ? undefined
            : existingRows.find(
                (row) =>
                  row.platform !== null &&
                  row.platform !== input.platform &&
                  !(input.force && row.binaryVersion === input.binaryVersion),
              );
        if (otherPlatformRow && input.platform !== null) {
          return {
            incomingPlatform: input.platform,
            outcome: "conflict",
            reason: "platform_differs",
            stored: otherPlatformRow,
          };
        }

        const actorEmail = input.registeredBy
          ? await findUserEmail(client, input.registeredBy)
          : null;

        const incomingHash = input.embeddedBundle?.packageHash ?? null;
        const sameFingerprint =
          existing !== null && existing.fingerprint === input.fingerprint;
        const sameEmbeddedHash =
          existing !== null && existing.embeddedPackageHash === incomingHash;

        // Only the fingerprint sets or keeps the floor.
        const expansionFloor =
          input.fingerprint === null
            ? null
            : sameFingerprint
              ? existing.expansionFloor
              : computeExpansionFloor(input.buildTime, input.now);
        const nextRecord: BinaryVersionRecord = {
          artifactSha256: input.artifactSha256,
          binaryVersion: input.binaryVersion,
          buildNumber: input.buildNumber,
          buildTime: input.buildTime,
          checkoutCommit: input.checkoutCommit,
          checkoutDirty: input.checkoutDirty,
          createdAt: existing ? existing.createdAt : input.now,
          deploymentId: input.deploymentId,
          ...chooseEmbeddedBundle(existing, input),
          engine: input.engine,
          expansionFloor,
          fingerprint: input.fingerprint,
          fingerprintSource: input.fingerprintSource,
          id: existing ? existing.id : createBinaryVersionFingerprintId(),
          inferredFromReleaseId: null,
          // A registration from flags or the project names no platform; the row keeps the one it has.
          platform: input.platform ?? existing?.platform ?? null,
          registeredBy: input.registeredBy,
          registeredByEmail: actorEmail,
          source: "registered",
          updatedAt: input.now,
          versionSource: input.versionSource,
        };

        const beforeRegistry = buildRegistryMap(existingRows);
        const afterRegistry = new Map(beforeRegistry);
        afterRegistry.set(input.binaryVersion, toRegistryEntry(nextRecord));

        const { activeTargetsByBinaryVersion, publishedReleases } =
          await loadPublishedDeliveryState(client, input.deploymentId);
        const transition = planRegistryTransition({
          activeTargetsByBinaryVersion,
          afterRegistry,
          baselineAfter: toBaseline(nextRecord),
          baselineBefore: existing ? toBaseline(existing) : null,
          beforeRegistry,
          binaryVersion: input.binaryVersion,
          publishedReleases,
        });
        const previewToken = computePreviewToken({
          binaryVersion: input.binaryVersion,
          incomingEmbeddedHash: incomingHash,
          incomingFingerprint: input.fingerprint,
          op: "register",
          stored: existing,
          transition,
        });

        // Same fingerprint and embedded hash, and no job needed for the
        // bundle: delivery cannot change, so an active job does not refuse it.
        if (
          existing &&
          sameFingerprint &&
          sameEmbeddedHash &&
          transition.bundleReconcile !== "scheduled"
        ) {
          if (isStalePreview(input, previewToken)) {
            return { outcome: "conflict", reason: "preview_changed" };
          }

          if (!input.dryRun) {
            await updateBinaryVersionRow(client, nextRecord);
          }

          return {
            bundleReconcile: transition.bundleReconcile,
            deliveryChanges: [],
            job: null,
            outcome: existing.source === "inferred" ? "replaced" : "unchanged",
            previewToken,
            previous: existing,
            reconcile: null,
            record: nextRecord,
            teamId: deploymentRow.team_id as TeamId,
          };
        }

        if (existing && existing.source === "registered" && !input.force) {
          const reason = !sameFingerprint
            ? "registered_fingerprint_differs"
            : existing.embeddedPackageHash !== null && !sameEmbeddedHash
              ? "registered_embedded_bundle_differs"
              : null;
          if (reason) {
            return {
              incoming: {
                artifactSha256: input.artifactSha256,
                buildNumber: input.buildNumber,
                buildTime: input.buildTime,
                checkoutCommit: input.checkoutCommit,
                checkoutDirty: input.checkoutDirty,
                embeddedPackageHash: incomingHash,
                engine: input.engine,
                fingerprint: input.fingerprint,
                fingerprintSource: input.fingerprintSource,
                platform: input.platform,
                versionSource: input.versionSource,
              },
              outcome: "conflict",
              reason,
              stored: existing,
            };
          }
        }

        const activeJob = await findActiveDeploymentJob(client, input.deploymentId);
        if (activeJob) {
          return {
            activeJob,
            outcome: "conflict",
            reason: "active_release_job_exists",
          };
        }

        if (isStalePreview(input, previewToken)) {
          return { outcome: "conflict", reason: "preview_changed" };
        }

        let job: ReleaseJob | null = null;
        if (!input.dryRun) {
          await client.query(`SAVEPOINT ${REGISTRATION_JOB_SAVEPOINT}`);

          if (existing) {
            await updateBinaryVersionRow(client, nextRecord);
          } else {
            await insertBinaryVersionRow(client, nextRecord);
          }

          if (transition.anchor) {
            const enqueued = await insertRegistrationJob(client, {
              deploymentId: input.deploymentId,
              jobId: input.jobId,
              now: input.now,
              patchChanges: {
                delivered_binary_versions: transition.deliveredBinaryVersions!,
              },
              releaseId: transition.anchor.id,
              requestedBy: input.registeredBy,
            });
            if (enqueued.outcome === "conflict") {
              return enqueued;
            }
            job = enqueued.job;
          }
        }

        return {
          bundleReconcile: transition.bundleReconcile,
          deliveryChanges: transition.deliveryChanges,
          job,
          outcome: existing ? "replaced" : "created",
          previewToken,
          previous: existing,
          reconcile: toReconcilePlan(transition),
          record: nextRecord,
          teamId: deploymentRow.team_id as TeamId,
        };
      });
    },

    async removeBinaryVersion(input) {
      return withTransaction(pool, async (client) => {
        const deploymentResult = await client.query<DeploymentRow>(
          "SELECT * FROM deployment WHERE id = $1 FOR UPDATE",
          [input.deploymentId],
        );
        const deploymentRow = deploymentResult.rows[0];
        if (!deploymentRow) {
          return { outcome: "not_found", reason: "deployment_not_found" };
        }

        const existingRows = await loadBinaryVersionRows(client, input.deploymentId);
        const existing =
          existingRows.find((row) => row.binaryVersion === input.binaryVersion) ?? null;
        if (!existing) {
          return { outcome: "not_found", reason: "binary_version_not_found" };
        }

        const activeJob = await findActiveDeploymentJob(client, input.deploymentId);
        if (activeJob) {
          return {
            activeJob,
            outcome: "conflict",
            reason: "active_release_job_exists",
          };
        }

        const beforeRegistry = buildRegistryMap(existingRows);
        const afterRegistry = new Map(beforeRegistry);
        afterRegistry.delete(input.binaryVersion);

        const { activeTargetsByBinaryVersion, publishedReleases } =
          await loadPublishedDeliveryState(client, input.deploymentId);
        const transition = planRegistryTransition({
          activeTargetsByBinaryVersion,
          afterRegistry,
          baselineAfter: null,
          baselineBefore: toBaseline(existing),
          beforeRegistry,
          binaryVersion: input.binaryVersion,
          publishedReleases,
        });
        const previewToken = computePreviewToken({
          binaryVersion: input.binaryVersion,
          incomingEmbeddedHash: null,
          incomingFingerprint: null,
          op: "remove",
          stored: existing,
          transition,
        });
        if (isStalePreview(input, previewToken)) {
          return { outcome: "conflict", reason: "preview_changed" };
        }

        let job: ReleaseJob | null = null;
        if (!input.dryRun) {
          await client.query(`SAVEPOINT ${REGISTRATION_JOB_SAVEPOINT}`);

          await client.query(
            `
              DELETE FROM binary_version_fingerprint
              WHERE deployment_id = $1 AND binary_version = $2
            `,
            [input.deploymentId, input.binaryVersion],
          );

          if (transition.anchor) {
            const enqueued = await insertRegistrationJob(client, {
              deploymentId: input.deploymentId,
              jobId: input.jobId,
              now: input.now,
              patchChanges: {
                delivered_binary_versions: transition.deliveredBinaryVersions!,
              },
              releaseId: transition.anchor.id,
              requestedBy: input.requestedBy,
            });
            if (enqueued.outcome === "conflict") {
              return enqueued;
            }
            job = enqueued.job;
          }
        }

        return {
          deliveryChanges: transition.deliveryChanges,
          job,
          outcome: "removed",
          previewToken,
          previous: existing,
          reconcile: toReconcilePlan(transition),
          teamId: deploymentRow.team_id as TeamId,
        };
      });
    },
  };
}

function computeExpansionFloor(buildTime: Date | null, now: Date): Date {
  if (buildTime !== null && buildTime.getTime() <= now.getTime()) {
    return buildTime;
  }

  return now;
}

interface RegistryTransition {
  anchor: Release | null;
  bundleReconcile: BinaryVersionBundleReconcile | null;
  chainAfterIds: ReleaseId[];
  chainBeforeIds: ReleaseId[];
  chainChanges: BinaryVersionChainChange[];
  deliveredBinaryVersions: { from: string[]; to: string[] } | null;
  deliveryChanges: BinaryVersionDeliveryChange[];
}

// Binds a confirm to its preview. The token hashes what the response shows
// (the stored row, the delivery changes and the planned reconcile, with every
// field of each release ref) and not a list of ids, so nothing a preview
// displays can change without changing the token.
function computePreviewToken(input: {
  binaryVersion: string;
  incomingEmbeddedHash: string | null;
  incomingFingerprint: string | null;
  op: "register" | "remove";
  stored: BinaryVersionRecord | null;
  transition: RegistryTransition;
}): string {
  const { transition } = input;
  const canonical = canonicalJson({
    binaryVersion: input.binaryVersion,
    bundleReconcile: transition.bundleReconcile,
    chainAfter: transition.chainAfterIds,
    chainBefore: transition.chainBeforeIds,
    delivered: transition.deliveredBinaryVersions,
    deliveryChanges: transition.deliveryChanges,
    incomingEmbeddedHash: input.incomingEmbeddedHash,
    incomingFingerprint: input.incomingFingerprint,
    op: input.op,
    reconcile: toReconcilePlan(transition),
    stored: input.stored,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

// JSON with object keys sorted, so the digest does not depend on the order a
// record or ref happens to be built in. Dates serialize as ISO strings.
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, raw: unknown) =>
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? Object.fromEntries(
          Object.entries(raw).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        )
      : raw,
  );
}

function isStalePreview(
  input: { dryRun: boolean; previewToken?: string },
  previewToken: string,
): boolean {
  return (
    !input.dryRun &&
    input.previewToken !== undefined &&
    input.previewToken !== previewToken
  );
}

function planRegistryTransition(input: {
  activeTargetsByBinaryVersion: Map<string, ReleaseTarget[]>;
  afterRegistry: Map<string, BinaryVersionRegistryEntry>;
  baselineAfter: EmbeddedBaseline | null;
  baselineBefore: EmbeddedBaseline | null;
  beforeRegistry: Map<string, BinaryVersionRegistryEntry>;
  binaryVersion: string;
  publishedReleases: Release[];
}): RegistryTransition {
  const {
    activeTargetsByBinaryVersion,
    afterRegistry,
    beforeRegistry,
    binaryVersion,
    publishedReleases,
  } = input;
  const releasesById = new Map(publishedReleases.map((r) => [r.id, r]));
  const countingBefore = collectCountingTargetIdsByVersion(
    activeTargetsByBinaryVersion,
    releasesById,
    beforeRegistry,
  );
  const countingAfterBase = collectCountingTargetIdsByVersion(
    activeTargetsByBinaryVersion,
    releasesById,
    afterRegistry,
  );

  const chainBefore = computeVersionChain(
    binaryVersion,
    publishedReleases,
    countingBefore,
  );
  const chainAfterStored = computeVersionChain(
    binaryVersion,
    publishedReleases,
    countingAfterBase,
  );

  // Candidate: the newest published release that qualifies for V under the new
  // row and has no stored target on V. Joins only when newer than every
  // release in chainAfterStored (so only as the head).
  const afterEntry = afterRegistry.get(binaryVersion);
  const storedTargetReleaseIdsOnVersion = new Set(
    (activeTargetsByBinaryVersion.get(binaryVersion) ?? []).map((t) => t.releaseId),
  );
  const candidate = afterEntry
    ? (publishedReleases.find(
        (release) =>
          !storedTargetReleaseIdsOnVersion.has(release.id) &&
          releaseQualifiesForFingerprintTarget(release, afterEntry),
      ) ?? null)
    : null;

  const candidateIsHead =
    candidate !== null &&
    (chainAfterStored.length === 0 ||
      publishedReleases.indexOf(candidate) <
        publishedReleases.indexOf(chainAfterStored[0]!));
  const chainAfter = candidateIsHead
    ? [candidate!, ...chainAfterStored]
    : chainAfterStored;

  const chainBeforeIds = chainBefore.map((release) => release.id);
  const chainAfterIds = chainAfter.map((release) => release.id);
  const chainUnchanged =
    chainBeforeIds.length === chainAfterIds.length &&
    chainBeforeIds.every((id, index) => id === chainAfterIds[index]);

  const headAfter = chainAfter[0] ?? null;
  const bundleReconcile = planBundleReconcile(
    input.baselineBefore,
    input.baselineAfter,
    headAfter,
  );
  // A job for the bundle runs on the head after, where its patch is built;
  // otherwise CMP-6's anchor when the chain changes.
  const anchor =
    bundleReconcile === "scheduled"
      ? headAfter
      : chainUnchanged
        ? null
        : candidateIsHead
          ? candidate!
          : chainBefore.length > 0
            ? chainBefore[0]!
            : chainAfter[0]!;

  if (!anchor) {
    return {
      anchor: null,
      bundleReconcile,
      chainAfterIds,
      chainBeforeIds,
      chainChanges: [],
      deliveredBinaryVersions: null,
      deliveryChanges: [],
    };
  }

  const anchorResolvedAfter = resolveTargetsForRelease(anchor, afterRegistry);
  const anchorResolvedVersionsAfter = new Set(
    anchorResolvedAfter.map((target) => target.binaryVersion),
  );

  const versionsToCompare = new Set<string>([
    binaryVersion,
    ...anchorResolvedVersionsAfter,
    ...countingBefore.keys(),
    ...countingAfterBase.keys(),
  ]);
  for (const [version, targets] of activeTargetsByBinaryVersion) {
    if (targets.some((target) => target.releaseId === anchor.id)) {
      versionsToCompare.add(version);
    }
  }

  const deliveryChanges: BinaryVersionDeliveryChange[] = [];
  const chainChanges: BinaryVersionChainChange[] = [];
  for (const version of sortBinaryVersions(versionsToCompare)) {
    const beforeChain = computeVersionChain(
      version,
      publishedReleases,
      countingBefore,
    );
    const afterChain = computeVersionChain(
      version,
      publishedReleases,
      countingAfterBase,
      {
        releaseId: anchor.id,
        resolvedTargetVersions: anchorResolvedVersionsAfter,
      },
    );

    const headBefore = beforeChain[0] ?? null;
    const headAfter = afterChain[0] ?? null;
    const fallbackBefore = beforeChain[1] ?? null;
    const fallbackAfter = afterChain[1] ?? null;

    if (headBefore?.id !== headAfter?.id || fallbackBefore?.id !== fallbackAfter?.id) {
      deliveryChanges.push({
        binaryVersion: version,
        fallback: {
          after: toDeliveryReleaseRef(fallbackAfter),
          before: toDeliveryReleaseRef(fallbackBefore),
        },
        head: {
          after: toDeliveryReleaseRef(headAfter),
          before: toDeliveryReleaseRef(headBefore),
        },
      });
    }

    const toldByDeliveryChange = new Set(
      [headBefore, fallbackBefore, headAfter, fallbackAfter].map(
        (release) => release?.id,
      ),
    );
    const beforeIds = new Set(beforeChain.map((release) => release.id));
    const afterIds = new Set(afterChain.map((release) => release.id));
    const removed = beforeChain.filter(
      (release) => !afterIds.has(release.id) && !toldByDeliveryChange.has(release.id),
    );
    const added = afterChain.filter(
      (release) => !beforeIds.has(release.id) && !toldByDeliveryChange.has(release.id),
    );
    if (removed.length > 0 || added.length > 0) {
      chainChanges.push({
        added: added.map(toReleaseRef),
        binaryVersion: version,
        removed: removed.map(toReleaseRef),
      });
    }
  }

  const fromVersions: string[] = [];
  for (const [version, releaseIds] of countingBefore) {
    if (releaseIds.has(anchor.id)) {
      fromVersions.push(version);
    }
  }

  return {
    anchor,
    bundleReconcile,
    chainAfterIds,
    chainBeforeIds,
    chainChanges,
    deliveredBinaryVersions: {
      from: sortBinaryVersions(fromVersions),
      to: sortBinaryVersions(anchorResolvedVersionsAfter),
    },
    deliveryChanges,
  };
}

interface EmbeddedBaseline {
  buildTime: Date | null;
  packageHash: string;
}

function toBaseline(
  record: Pick<BinaryVersionRecord, "buildTime" | "embeddedPackageHash">,
): EmbeddedBaseline | null {
  return record.embeddedPackageHash === null
    ? null
    : { buildTime: record.buildTime, packageHash: record.embeddedPackageHash };
}

function planBundleReconcile(
  before: EmbeddedBaseline | null,
  after: EmbeddedBaseline | null,
  headAfter: Release | null,
): BinaryVersionBundleReconcile | null {
  if (!after) {
    return null;
  }

  const hashChanged = before?.packageHash !== after.packageHash;
  if (
    headAfter !== null &&
    embeddedBaselineAccepts(after, headAfter) &&
    (hashChanged || (before !== null && !embeddedBaselineAccepts(before, headAfter)))
  ) {
    return "scheduled";
  }
  if (!hashChanged) {
    return null;
  }
  return headAfter === null ? "no_head" : "head_older_than_build";
}

// A registration that keeps the stored hash keeps the row's bundle key, unless
// the key this request checked is still the row's and its object was missing.
function chooseEmbeddedBundle(
  existing: BinaryVersionRecord | null,
  input: RegisterBinaryVersionInput,
): Pick<
  BinaryVersionRecord,
  "embeddedBundleId" | "embeddedBundleSize" | "embeddedFileCount" | "embeddedPackageHash"
> {
  const bundle = input.embeddedBundle;
  if (!bundle) {
    return {
      embeddedBundleId: null,
      embeddedBundleSize: null,
      embeddedFileCount: null,
      embeddedPackageHash: null,
    };
  }

  const storedObjectMissing =
    input.storedBundleCheck !== null &&
    input.storedBundleCheck.bundleId === existing?.embeddedBundleId &&
    !input.storedBundleCheck.exists;
  if (existing?.embeddedPackageHash === bundle.packageHash && !storedObjectMissing) {
    return {
      embeddedBundleId: existing.embeddedBundleId,
      embeddedBundleSize: existing.embeddedBundleSize,
      embeddedFileCount: existing.embeddedFileCount,
      embeddedPackageHash: existing.embeddedPackageHash,
    };
  }

  return {
    embeddedBundleId: bundle.upload?.bundleId ?? null,
    embeddedBundleSize: bundle.upload?.size ?? null,
    embeddedFileCount: bundle.upload?.fileCount ?? null,
    embeddedPackageHash: bundle.packageHash,
  };
}

async function loadBinaryVersionRows(
  client: Queryable,
  deploymentId: DeploymentId,
): Promise<BinaryVersionRecord[]> {
  const result = await client.query<BinaryVersionWithEmailRow>(
    `
      SELECT
        bvf.*,
        u.email AS registered_by_email
      FROM binary_version_fingerprint bvf
      LEFT JOIN user_account u
        ON u.id = bvf.registered_by
      WHERE bvf.deployment_id = $1
      ORDER BY bvf.binary_version ASC
    `,
    [deploymentId],
  );

  return result.rows.map((row) => ({
    ...mapBinaryVersionFingerprintRow(row),
    registeredByEmail: row.registered_by_email,
  }));
}

async function loadPublishedDeliveryState(
  client: Queryable,
  deploymentId: DeploymentId,
): Promise<{
  activeTargetsByBinaryVersion: Map<string, ReleaseTarget[]>;
  publishedReleases: Release[];
}> {
  const releaseRows = await client.query<ReleaseRow>(
    `
      SELECT *
      FROM release
      WHERE deployment_id = $1
        AND status = 'published'
      ORDER BY created_at DESC, id DESC
    `,
    [deploymentId],
  );

  const activeTargetsByBinaryVersion = await loadActiveTargetsByBinaryVersion(
    client,
    deploymentId,
  );

  return {
    activeTargetsByBinaryVersion,
    publishedReleases: releaseRows.rows.map(mapReleaseRow),
  };
}

function buildRegistryMap(
  rows: readonly BinaryVersionRecord[],
): Map<string, BinaryVersionRegistryEntry> {
  return new Map(rows.map((row) => [row.binaryVersion, toRegistryEntry(row)]));
}

function toRegistryEntry(row: BinaryVersionRecord): BinaryVersionRegistryEntry {
  return {
    binaryVersion: row.binaryVersion,
    buildTime: row.buildTime,
    embeddedBundleId: row.embeddedBundleId,
    embeddedPackageHash: row.embeddedPackageHash,
    engine: row.engine,
    expansionFloor: row.expansionFloor,
    fingerprint: row.fingerprint,
    source: row.source,
  };
}

async function insertBinaryVersionRow(
  client: Queryable,
  record: BinaryVersionRecord,
): Promise<void> {
  await client.query(
    `
      INSERT INTO binary_version_fingerprint (
        id,
        deployment_id,
        binary_version,
        fingerprint,
        source,
        engine,
        expansion_floor,
        inferred_from_release_id,
        registered_by,
        fingerprint_source,
        version_source,
        artifact_sha256,
        platform,
        build_number,
        build_time,
        checkout_commit,
        checkout_dirty,
        embedded_package_hash,
        embedded_bundle_size,
        embedded_file_count,
        embedded_bundle_id,
        created_at,
        updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9,
        $10, $11, $12, $13, $14, $15, $16, $17, $18,
        $19, $20, $21, $22, $23
      )
    `,
    [
      record.id,
      record.deploymentId,
      record.binaryVersion,
      record.fingerprint,
      record.source,
      record.engine,
      record.expansionFloor,
      record.inferredFromReleaseId,
      record.registeredBy,
      record.fingerprintSource,
      record.versionSource,
      record.artifactSha256,
      record.platform,
      record.buildNumber,
      record.buildTime,
      record.checkoutCommit,
      record.checkoutDirty,
      record.embeddedPackageHash,
      record.embeddedBundleSize,
      record.embeddedFileCount,
      record.embeddedBundleId,
      record.createdAt,
      record.updatedAt,
    ],
  );
}

async function updateBinaryVersionRow(
  client: Queryable,
  record: BinaryVersionRecord,
): Promise<void> {
  await client.query(
    `
      UPDATE binary_version_fingerprint
      SET fingerprint = $2,
          source = $3,
          engine = $4,
          expansion_floor = $5,
          inferred_from_release_id = $6,
          registered_by = $7,
          fingerprint_source = $8,
          version_source = $9,
          artifact_sha256 = $10,
          build_number = $11,
          build_time = $12,
          checkout_commit = $13,
          checkout_dirty = $14,
          embedded_package_hash = $15,
          embedded_bundle_size = $16,
          embedded_file_count = $17,
          embedded_bundle_id = $18,
          updated_at = $19,
          platform = $20
      WHERE id = $1
    `,
    [
      record.id,
      record.fingerprint,
      record.source,
      record.engine,
      record.expansionFloor,
      record.inferredFromReleaseId,
      record.registeredBy,
      record.fingerprintSource,
      record.versionSource,
      record.artifactSha256,
      record.buildNumber,
      record.buildTime,
      record.checkoutCommit,
      record.checkoutDirty,
      record.embeddedPackageHash,
      record.embeddedBundleSize,
      record.embeddedFileCount,
      record.embeddedBundleId,
      record.updatedAt,
      record.platform,
    ],
  );
}

async function insertRegistrationJob(
  client: Queryable,
  input: {
    deploymentId: DeploymentId;
    jobId: ReleaseJobId;
    now: Date;
    patchChanges: Record<string, { from: unknown; to: unknown }>;
    releaseId: ReleaseId;
    requestedBy: UserId | null;
  },
): Promise<
  | { job: ReleaseJob; outcome: "inserted" }
  | {
      activeJob: ActiveJobConflictInfo;
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
> {
  // Caller took SAVEPOINT REGISTRATION_JOB_SAVEPOINT before writing
  // binary_version_fingerprint, so rolling back to it undoes both writes.
  try {
    const jobResult = await client.query<ReleaseJobRow>(
      `
        INSERT INTO release_job (
          id,
          release_id,
          deployment_id,
          trigger_type,
          status,
          attempt_count,
          claim_generation,
          max_total_attempts,
          lease_expires_at,
          last_heartbeat_at,
          failure_stage,
          failure_reason,
          requested_by,
          patch_changes,
          created_at,
          updated_at
        ) VALUES (
          $1, $2, $3, 'binary_version_registered', 'queued', 0, 0, 15,
          NULL, NULL, NULL, NULL, $4, $5, $6, $6
        )
        RETURNING *
      `,
      [
        input.jobId,
        input.releaseId,
        input.deploymentId,
        input.requestedBy,
        input.patchChanges,
        input.now,
      ],
    );

    const row = jobResult.rows[0];
    if (!row) {
      throw new Error("Expected release_job row to exist");
    }

    return { job: mapReleaseJobRow(row), outcome: "inserted" };
  } catch (error) {
    if (isActiveReleaseJobConflict(error)) {
      await client.query(`ROLLBACK TO SAVEPOINT ${REGISTRATION_JOB_SAVEPOINT}`);
      const activeJob = await findActiveDeploymentJob(client, input.deploymentId);
      if (activeJob) {
        return {
          activeJob,
          outcome: "conflict",
          reason: "active_release_job_exists",
        };
      }
    }

    throw error;
  }
}

async function findActiveDeploymentJob(
  client: Queryable,
  deploymentId: DeploymentId,
): Promise<ActiveJobConflictInfo | null> {
  const result = await client.query<{
    id: string;
    release_id: string;
    status: "queued" | "running";
  }>(
    `
      SELECT id, release_id, status
      FROM release_job
      WHERE deployment_id = $1
        AND status IN ('queued', 'running')
      ORDER BY created_at ASC, id ASC
      LIMIT 1
    `,
    [deploymentId],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    jobId: row.id as ReleaseJobId,
    releaseId: row.release_id as ReleaseId,
    status: row.status,
  };
}

async function findUserEmail(
  client: Queryable,
  userId: UserId,
): Promise<string | null> {
  const result = await client.query<{ email: string }>(
    "SELECT email FROM user_account WHERE id = $1",
    [userId],
  );
  return result.rows[0]?.email ?? null;
}

function toDeliveryReleaseRef(
  release: Release | null,
): BinaryVersionDeliveryReleaseRef | null {
  if (!release) {
    return null;
  }

  return toReleaseRef(release);
}

function toReleaseRef(release: Release): BinaryVersionDeliveryReleaseRef {
  return {
    createdAt: release.createdAt,
    id: release.id,
    isMandatory: release.isMandatory,
    releaseLabel: release.releaseLabel,
    status: release.status,
    targetPackageHash: release.targetPackageHash,
  };
}

function toReconcilePlan(
  transition: RegistryTransition,
): BinaryVersionReconcilePlan | null {
  if (!transition.anchor) {
    return null;
  }

  return {
    chainChanges: transition.chainChanges,
    release: toReleaseRef(transition.anchor),
  };
}

function createBinaryVersionFingerprintId(): string {
  return `bvf_${randomUUID().replace(/-/g, "")}`;
}

function isActiveReleaseJobConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    error.constraint === ACTIVE_RELEASE_JOB_CONSTRAINT
  );
}
