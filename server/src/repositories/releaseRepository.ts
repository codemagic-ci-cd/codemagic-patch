import { listAutoDisableCandidates, phasedDecision } from "./autoDisable";
import { decidePhasedRollout, parseStoredPhasedRollout, startingPercentage, type PhasedRolloutDecision } from "../app/phasedRolloutPolicy";
import type { Pool } from "pg";

import type {
  AppPlatform,
  BinaryVersionFilter,
  BinaryVersionFingerprintSource,
  BinaryVersionRegistrationValueSource,
  DeploymentId,
  Release,
  ReleaseId,
  ReleaseJob,
  ReleaseJobId,
  ReleaseJobTriggerType,
  ReleaseStatus,
  ReleaseTargetResolutionSource,
  UserId,
} from "../domain";
import {
  evaluateReleasePreview,
  type ReleasePreviewBinaryVersionRow,
  type ReleasePreviewResult,
} from "../app/releasePreview";
import type { DatabasePool } from "../db";
import { withTransaction } from "../db";
import {
  fingerprintDisagreementDetail,
  type FingerprintDisagreement,
} from "../fingerprintDisagreement";
import { findPlatformMismatch, type PlatformMismatch } from "../platformMismatch";
import {
  sortBinaryVersions,
  targetCountsForVersion,
} from "../worker/index";
import {
  binaryVersionFilterValues,
  binaryVersionMatchSql,
} from "./binaryVersionFilterSql";
import { loadBinaryVersionRegistry, loadLatestActiveTargets } from "./deliveryState";
import {
  mapReleaseJobRow,
  mapReleaseRow,
  type DeploymentRow,
  type ReleaseJobRow,
  type ReleaseRow,
} from "./rowMappers";

/**
 * Matches a release (`r`) whose explicit target or latest active resolved
 * target set (fingerprint expansion included) satisfies the filter params.
 */
function releaseTargetsMatchSql(exactParam: string, prefixParam: string): string {
  return `(${binaryVersionMatchSql("r.target_binary_version", exactParam, prefixParam)}
    OR EXISTS (
      SELECT 1
      FROM release_target rt
      WHERE rt.release_id = r.id
        AND rt.status = 'active'
        AND rt.reconcile_generation = (
          SELECT MAX(latest.reconcile_generation)
          FROM release_target latest
          WHERE latest.release_id = r.id
            AND latest.status = 'active'
        )
        AND ${binaryVersionMatchSql("rt.binary_version", exactParam, prefixParam)}
    ))`;
}

export interface CreateReleaseInput {
  bundleStorageKey: string;
  createdAt: Date;
  createdBy: UserId | null;
  deploymentId: DeploymentId;
  fingerprint: string | null;
  fingerprintEngine?: string | null;
  releaseId: ReleaseId;
  isMandatory: boolean;
  jobId: ReleaseJobId;
  noDuplicateReleaseError: boolean;
  /** Refused when the app records the other platform. */
  platform?: AppPlatform | null;
  releaseNotes: string | null;
  rolloutPercentage?: number;
  // Required so a caller cannot silently fall into the unsafe warning-only
  // branch by omission; "warn" must be an explicit choice.
  safetyPolicy: {
    fingerprintMismatch: "block" | "warn";
  };
  signature: string | null;
  signatureHashAlgorithm: string | null;
  sourceMapStorageKey: string | null;
  status: "disabled" | "uploaded";
  targetBinaryVersion: string;
  targetPackageHash: string | null;
}

export type ReleaseCreationWarning =
  | {
      code: "duplicate-release";
      detail: string;
    }
  | {
      code: "fingerprint-disagreement";
      detail: string;
      binaryVersion: string;
      storedFingerprint: string;
      storedSource: BinaryVersionFingerprintSource;
      storedEngine: string | null;
      releaseFingerprint: string;
      releaseEngine: string | null;
    };

export interface ReleaseTargetView {
  binaryVersion: string;
  resolutionSource: ReleaseTargetResolutionSource;
  delivered: boolean;
  storedFingerprintMatches: boolean | null;
  storedSource: BinaryVersionFingerprintSource | null;
}

export interface LatestReleasePackageHash {
  releaseId: ReleaseId;
  releaseLabel: string;
  targetPackageHash: string;
}

export interface PreflightCreateReleaseInput {
  deploymentId: DeploymentId;
  fingerprint: string | null;
  fingerprintEngine?: string | null;
  platform?: AppPlatform | null;
  // Required (like CreateReleaseInput.safetyPolicy) so a blocking caller
  // cannot silently skip the fingerprint check by omitting a field.
  safetyPolicy: {
    fingerprintMismatch: "block" | "warn";
  };
  signature: string | null;
  targetBinaryVersion: string;
}

export type CreateReleaseResult =
  | {
      job: ReleaseJob;
      outcome: "created";
      release: Release;
      phasedRollout?: PhasedRolloutDecision | null;
      warnings?: ReleaseCreationWarning[];
    }
  | {
      activeJob: {
        jobId: ReleaseJobId;
        releaseId: ReleaseId;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "conflict";
      reason: "active_rollout_exists";
    }
  | {
      latestRelease: LatestReleasePackageHash;
      outcome: "conflict";
      reason: "duplicate_release";
    }
  | (FingerprintDisagreement & {
      outcome: "conflict";
      reason: "fingerprint_disagreement";
    })
  | (PlatformMismatch & {
      outcome: "conflict";
      reason: "platform_mismatch";
    })
  | {
      outcome: "invalid";
      reason: "signature_required";
    }
  | {
      outcome: "not_created";
      reason: "deployment_not_found";
    };

export type PreflightCreateReleaseResult =
  | {
      outcome: "accepted";
    }
  | Exclude<CreateReleaseResult, { outcome: "created" }>;

export type GetReleaseResult =
  | {
      job: ReleaseJob | null;
      outcome: "found";
      release: Release;
      phasedRollout?: PhasedRolloutDecision | null;
      targets: ReleaseTargetView[];
    }
  | {
      outcome: "not_found";
      reason: "release_not_found";
    };

export interface ListReleasesForDeploymentInput {
  /** Omitted or null lists every release. */
  binaryVersion?: BinaryVersionFilter | null;
  deploymentId: DeploymentId;
  limit: number;
  offset: number;
}

export type ListReleasesForDeploymentResult =
  | {
      outcome: "found";
      releases: Array<{
        release: Release;
        job: ReleaseJob | null;
      }>;
      pagination: {
        limit: number;
        offset: number;
        total: number;
      };
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface PatchReleaseInput {
  /** Set when auto-disable trips. A successful enable job clears it. */
  autoDisabled?: {
    at: Date;
    reports: number;
    rate: number;
  };
  createdAt: Date;
  createdBy: UserId | null;
  isMandatory?: boolean;
  jobId: ReleaseJobId;
  precondition?: (
    client: Queryable, release: Release, now: Date,
  ) => Promise<boolean | NonNullable<ReleaseJobRow["automation"]>>;
  releaseId: ReleaseId;
  releaseNotes?: string | null;
  rolloutPercentage?: number;
  status?: "disabled" | "published";
  targetBinaryVersion?: string;
}

export interface PromoteReleaseInput {
  createdAt: Date;
  createdBy: UserId | null;
  destinationDeploymentId: DeploymentId;
  disabled: boolean;
  isMandatory?: boolean;
  jobId: ReleaseJobId;
  noDuplicateReleaseError: boolean;
  releaseId: ReleaseId;
  releaseNotes?: string | null;
  rolloutPercentage?: number;
  sourceReleaseId: ReleaseId;
  targetBinaryVersion?: string;
}

export interface RollbackDeploymentInput {
  expectedTargetReleaseId?: string;
  createdAt: Date;
  createdBy: UserId | null;
  deploymentId: DeploymentId;
  jobId: ReleaseJobId;
  releaseId: ReleaseId;
  targetReleaseLabel: string | null;
}

export type PatchReleaseResult =
  | {
      job: ReleaseJob;
      outcome: "updated";
      release: Release;
      warnings?: ReleaseCreationWarning[];
    }
  | {
      activeJob: {
        jobId: ReleaseJobId;
        releaseId: ReleaseId;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "invalid";
      reason:
        | "automation_not_applicable"
        | "release_not_patchable"
        | "rollout_percentage_decrease"
        | "signature_required"
        | "status_transition_not_allowed";
    }
  | {
      outcome: "not_found";
      reason: "release_not_found";
    }
  | {
      outcome: "not_modified";
    };

export type ReleaseLifecycleCreateResult =
  | {
      job: ReleaseJob;
      outcome: "created";
      release: Release;
      phasedRollout?: PhasedRolloutDecision | null;
      warnings?: ReleaseCreationWarning[];
    }
  | {
      activeJob: {
        jobId: ReleaseJobId;
        releaseId: ReleaseId;
        status: "queued" | "running";
      };
      outcome: "conflict";
      reason: "active_release_job_exists";
    }
  | {
      outcome: "conflict";
      reason: "active_rollout_exists";
    }
  | {
      latestRelease: LatestReleasePackageHash;
      outcome: "conflict";
      reason: "duplicate_release";
    }
  | {
      outcome: "conflict";
      reason: "rollback_no_op";
      noPreviousTarget?: true;
    }
  | {
      outcome: "conflict";
      reason: "rollback_target_changed";
    }
  | (PlatformMismatch & {
      outcome: "conflict";
      reason: "platform_mismatch";
    })
  | {
      outcome: "invalid";
      reason: "release_not_promotable" | "signature_required";
    }
  | {
      outcome: "not_found";
      reason:
        | "deployment_not_found"
        | "release_not_found"
        | "rollback_target_not_found";
    };

export interface ReleaseIdentity {
  createdAt: Date;
  id: string;
  releaseLabel: string;
  targetPackageHash: string | null;
}

export type ListReleaseIdentitiesResult =
  | {
      outcome: "found";
      releases: ReleaseIdentity[];
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

type RollbackSelection = Pick<RollbackDeploymentInput, "deploymentId" | "targetReleaseLabel">;
type LifecycleFailure = Exclude<ReleaseLifecycleCreateResult, { outcome: "created" }>;
export interface RollbackPreview {
  failure?: LifecycleFailure;
  target?: Release;
  candidates?: { labels: string[]; offset: number; has_more: boolean };
}

export interface PreviewCreateReleaseInput {
  actorUserId: string | null;
  blockOnFingerprintMismatch: boolean;
  deploymentId: DeploymentId;
  fingerprint: string | null;
  fingerprintEngine: string | null;
  noDuplicateReleaseError: boolean;
  packageHash: string | null;
  platform: AppPlatform | null;
  signed: boolean;
  targetBinaryVersion: string | null;
}

export type PreviewCreateReleaseResult =
  | {
      outcome: "found";
      preview: ReleasePreviewResult;
    }
  | {
      outcome: "not_found";
      reason: "deployment_not_found";
    };

export interface ReleaseRepository {
  previewCreateRelease(
    input: PreviewCreateReleaseInput,
  ): Promise<PreviewCreateReleaseResult>;
  previewRollback(input: RollbackSelection, page?: { limit: number; offset: number }): Promise<RollbackPreview>;
  createRelease(input: CreateReleaseInput): Promise<CreateReleaseResult>;
  /** Lighter variant of getReleaseById — skips the release_job lookup. */
  findReleaseById(releaseId: ReleaseId): Promise<Release | null>;
  setRolloutPaused(id: ReleaseId, paused: boolean): Promise<GetReleaseResult>;
  getReleaseById(releaseId: ReleaseId): Promise<GetReleaseResult>;
  /**
   * Unpaginated identity rows (id / label / hash) for mapping metric hashes
   * back to releases — much lighter than listReleasesForDeployment.
   */
  listReleaseIdentitiesForDeployment(
    deploymentId: DeploymentId,
  ): Promise<ListReleaseIdentitiesResult>;
  listReleasesForDeployment(
    input: ListReleasesForDeploymentInput,
  ): Promise<ListReleasesForDeploymentResult>;
  patchRelease(input: PatchReleaseInput): Promise<PatchReleaseResult>;
  preflightCreateRelease(
    input: PreflightCreateReleaseInput,
  ): Promise<PreflightCreateReleaseResult>;
  promoteRelease(input: PromoteReleaseInput): Promise<ReleaseLifecycleCreateResult>;
  rollbackDeployment(
    input: RollbackDeploymentInput,
  ): Promise<ReleaseLifecycleCreateResult>;
  setReleaseTargetPackageHash(
    releaseId: ReleaseId,
    targetPackageHash: string,
  ): Promise<boolean>;
}

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

type ReleaseListRow = ReleaseRow & {
  latest_job_attempt_count: number | null;
  latest_job_claim_generation: number | null;
  latest_job_created_at: Date | null;
  latest_job_deployment_id: string | null;
  latest_job_failure_reason: string | null;
  latest_job_failure_stage: string | null;
  latest_job_id: string | null;
  latest_job_last_heartbeat_at: Date | null;
  latest_job_lease_expires_at: Date | null;
  latest_job_max_total_attempts: number | null;
  latest_job_release_id: string | null;
  latest_job_requested_by: string | null;
  latest_job_status: ReleaseJob["status"] | null;
  latest_job_trigger_type: ReleaseJob["triggerType"] | null;
  latest_job_updated_at: Date | null;
};

const DUPLICATE_RELEASE_DETAIL =
  "release content is identical to the latest published release";

type ReleaseCreatePreconditionResult =
  | {
      requiresCodeSigning: boolean;
      deploymentRow: DeploymentRow;
      outcome: "accepted";
    }
  | Extract<
      CreateReleaseResult,
      | { reason: "active_release_job_exists" }
      | { reason: "active_rollout_exists" }
      | { reason: "platform_mismatch" }
      | { reason: "signature_required" }
      | { reason: "deployment_not_found" }
    >;

type ReleaseLifecyclePreconditionResult =
  | {
      deploymentRow: DeploymentRow;
      outcome: "accepted";
    }
  | Extract<
      ReleaseLifecycleCreateResult,
      { outcome: "conflict" | "invalid" | "not_found" }
    >;

interface InsertSourcedReleaseInput {
  phasedPolicy: unknown;
  appId: string;
  createdAt: Date;
  createdBy: UserId | null;
  deploymentId: DeploymentId;
  fingerprint: string | null;
  fingerprintEngine: string | null;
  isMandatory: boolean;
  jobId: ReleaseJobId;
  releaseId: ReleaseId;
  releaseNotes: string | null;
  rollbackOf: ReleaseId | null;
  rolloutPercentage: number;
  signature: string | null;
  signatureHashAlgorithm: string | null;
  sourceBundleReleaseId: ReleaseId;
  status: "disabled" | "uploaded";
  targetBinaryVersion: string;
  targetPackageHash: string;
  teamId: string;
  triggerType: "release_promoted" | "release_rolled_back";
  warnings: ReleaseCreationWarning[];
}

function createdRelease(row: ReleaseRow, value: unknown) {
  const release = mapReleaseRow(row);
  const policy = parseStoredPhasedRollout(value);
  if (!policy.enabled) return { release };
  const phasedRollout = decidePhasedRollout(policy, {
    ...release,
    eligible: false,
    activeJob: true,
    advancing: false,
    lastJobFailed: false,
    autoDisableBlocked: false,
  }, null, release.createdAt);
  return { release, phasedRollout };
}

export function createPostgresReleaseRepository(
  pool: DatabasePool | Pool,
  metricPool: Queryable = pool,
): ReleaseRepository {
  return {
    async createRelease(input) {
      return withTransaction(pool, async (client) => {
        const preconditions = await checkReleaseCreatePreconditions(client, {
          deploymentId: input.deploymentId,
          platform: input.platform ?? null,
          signature: input.signature,
        });

        if (preconditions.outcome !== "accepted") {
          return preconditions;
        }

        const { deploymentRow } = preconditions;
        // Report a fingerprint conflict first when the same request also duplicates an
        // existing release.
        const fingerprintDisagreement = await findFingerprintDisagreement(
          client,
          input.deploymentId,
          input.targetBinaryVersion,
          input.fingerprint,
          input.fingerprintEngine ?? null,
        );
        if (
          fingerprintDisagreement &&
          input.safetyPolicy.fingerprintMismatch === "block"
        ) {
          return {
            ...fingerprintDisagreement,
            outcome: "conflict",
            reason: "fingerprint_disagreement",
          };
        }

        const duplicateRelease = input.targetPackageHash
          ? await findLatestPublishedReleaseWithPackageHash(
              client,
              input.deploymentId,
              input.targetPackageHash,
            )
          : null;

        if (duplicateRelease && !input.noDuplicateReleaseError) {
          return {
            latestRelease: duplicateRelease,
            outcome: "conflict",
            reason: "duplicate_release",
          };
        }

        const warnings: ReleaseCreationWarning[] = duplicateRelease
          ? [
              {
                code: "duplicate-release",
                detail: DUPLICATE_RELEASE_DETAIL,
              },
            ]
          : [];
        if (fingerprintDisagreement) {
          warnings.push(
            fingerprintWarningFromDisagreement(fingerprintDisagreement),
          );
        }

        const nextReleaseLabel = await computeNextReleaseLabel(client, input.deploymentId);

        await client.query(`SAVEPOINT ${RELEASE_INSERT_SAVEPOINT}`);

        try {
          const insertedRelease = await client.query<ReleaseRow>(
            `
              INSERT INTO release (
                id,
                team_id,
                app_id,
                deployment_id,
                release_label,
                target_binary_version,
                fingerprint,
                fingerprint_engine,
                target_package_hash,
                rollout_percentage,
                is_mandatory,
                release_notes,
                status,
                rollback_of,
                signature,
                signature_hash_algorithm,
                processing_started_at,
                processing_finished_at,
                processing_attempt_count,
                failure_stage,
                failure_reason,
                created_by,
                created_at,
                updated_at
              ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
                $12, $13, NULL, $14, $15, NULL, NULL, 0,
                NULL, NULL, $16, $17, $17
              )
              RETURNING *
            `,
            [
              input.releaseId,
              deploymentRow.team_id,
              deploymentRow.app_id,
              input.deploymentId,
              nextReleaseLabel,
              input.targetBinaryVersion,
              input.fingerprint,
              input.fingerprintEngine ?? null,
              input.targetPackageHash,
              input.rolloutPercentage ?? startingPercentage(deploymentRow.phased_rollout),
              input.isMandatory,
              input.releaseNotes,
              input.status,
              input.signature,
              input.signatureHashAlgorithm,
              input.createdBy,
              input.createdAt,
            ],
          );

          const insertedJob = await client.query<ReleaseJobRow>(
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
                created_at,
                updated_at
              ) VALUES (
                $1, $2, $3, 'release_created', 'queued', 0, 0, 15,
                NULL, NULL, NULL, NULL, $4, $5, $5
              )
              RETURNING *
            `,
            [
              input.jobId,
              input.releaseId,
              input.deploymentId,
              input.createdBy,
              input.createdAt,
            ],
          );

          return {
            job: mapReleaseJobRow(requireRow(insertedJob.rows[0], "release_job")),
            outcome: "created",
            ...createdRelease(requireRow(insertedRelease.rows[0], "release"), deploymentRow.phased_rollout),
            ...(warnings.length > 0 ? { warnings } : {}),
          };
        } catch (error) {
          if (isActiveReleaseJobConflict(error)) {
            await rollbackToReleaseInsertSavepoint(client);
            const conflictingActiveJob = await findActiveDeploymentJob(client, input.deploymentId);
            if (conflictingActiveJob) {
              return {
                activeJob: conflictingActiveJob,
                outcome: "conflict",
                reason: "active_release_job_exists",
              };
            }
          }

          throw error;
        }
      });
    },

    async preflightCreateRelease(input) {
      return withTransaction(pool, async (client) => {
        const preconditions = await checkReleaseCreatePreconditions(client, input);

        if (preconditions.outcome !== "accepted") {
          return preconditions;
        }

        if (input.safetyPolicy.fingerprintMismatch === "block") {
          const disagreement = await findFingerprintDisagreement(
            client,
            input.deploymentId,
            input.targetBinaryVersion,
            input.fingerprint,
            input.fingerprintEngine ?? null,
          );
          if (disagreement) {
            return {
              ...disagreement,
              outcome: "conflict",
              reason: "fingerprint_disagreement",
            };
          }
        }

        return {
          outcome: "accepted",
        };
      });
    },

    async findReleaseById(releaseId) {
      const releaseResult = await pool.query<ReleaseRow>(
        "SELECT * FROM release WHERE id = $1",
        [releaseId],
      );
      const releaseRow = releaseResult.rows[0];

      return releaseRow ? mapReleaseRow(releaseRow) : null;
    },

    async setRolloutPaused(id, paused) {
      const result = await pool.query(
        `UPDATE release SET phased_rollout = CASE WHEN $2
          THEN jsonb_build_object('paused_at', COALESCE(phased_rollout->>'paused_at', now()::text))
          ELSE '{}'::jsonb END, updated_at = now() WHERE id = $1 RETURNING id`,
        [id, paused],
      );
      if (!result.rows.length) return { outcome: "not_found", reason: "release_not_found" };
      return this.getReleaseById(id);
    },

    async getReleaseById(releaseId) {
      const releaseResult = await pool.query<ReleaseRow & { deployment_policy: unknown }>(
        `SELECT r.*, d.phased_rollout AS deployment_policy FROM release r
         JOIN deployment d ON d.id = r.deployment_id WHERE r.id = $1`,
        [releaseId],
      );
      const releaseRow = releaseResult.rows[0];

      if (!releaseRow) {
        return {
          outcome: "not_found",
          reason: "release_not_found",
        };
      }

      const jobResult = await pool.query<ReleaseJobRow>(
        `
          SELECT *
          FROM release_job
          WHERE release_id = $1
          ORDER BY created_at DESC, id DESC
          LIMIT 1
        `,
        [releaseId],
      );

      const release = mapReleaseRow(releaseRow);
      const latestTargets = await loadLatestActiveTargets(pool, releaseId);
      const registry = await loadBinaryVersionRegistry(pool, releaseRow.deployment_id);

      const targetsByVersion = new Map<string, ReleaseTargetView>();
      for (const target of latestTargets) {
        const entry = registry.get(target.binaryVersion);
        const storedFingerprint = entry?.fingerprint ?? null;
        const storedFingerprintMatches =
          storedFingerprint === null || release.fingerprint === null
            ? null
            : storedFingerprint === release.fingerprint;

        targetsByVersion.set(target.binaryVersion, {
          binaryVersion: target.binaryVersion,
          delivered:
            release.status === "published" &&
            targetCountsForVersion(target, release, registry),
          resolutionSource: target.resolutionSource,
          storedFingerprintMatches,
          storedSource: entry?.source ?? null,
        });
      }

      const targets = sortBinaryVersions(targetsByVersion.keys()).map(
        (version) => targetsByVersion.get(version)!,
      );

      const policy = parseStoredPhasedRollout(releaseRow.deployment_policy);
      let phasedRollout: PhasedRolloutDecision | null = null;
      if (policy.enabled) {
        const now = new Date();
        let eligible = release.status === "published" && !!release.targetPackageHash;
        if (eligible && release.rolloutPercentage < 100) {
          try {
            const [candidate] = await listAutoDisableCandidates(metricPool, release.deploymentId, release.id);
            eligible = candidate?.releaseId === release.id && candidate.newest;
            if (candidate && eligible) phasedRollout = phasedDecision(candidate, now);
          } catch {
            // A metrics timeout must not interrupt a release poll.
          }
        }
        const latest = jobResult.rows[0];
        const activeJob = latest?.status === "queued" || latest?.status === "running";
        phasedRollout ??= decidePhasedRollout(policy, {
          ...release, eligible, activeJob, advancing: activeJob && !!latest?.patch_changes?.rollout_percentage,
          lastJobFailed: latest?.status === "failed" || latest?.status === "dead_letter",
          autoDisableBlocked: false,
        }, null, now);
      }
      return {
        phasedRollout,
        job: jobResult.rows[0] ? mapReleaseJobRow(jobResult.rows[0]) : null,
        outcome: "found",
        release,
        targets,
      };
    },

    async listReleaseIdentitiesForDeployment(deploymentId) {
      const result = await pool.query<{
        created_at: Date | null;
        deployment_exists: boolean;
        id: string | null;
        release_label: string | null;
        target_package_hash: string | null;
      }>(
        `
          SELECT
            true AS deployment_exists,
            r.id,
            r.release_label,
            r.target_package_hash,
            r.created_at
          FROM deployment d
          LEFT JOIN release r ON r.deployment_id = d.id
          WHERE d.id = $1
          ORDER BY r.created_at DESC, r.id DESC
        `,
        [deploymentId],
      );

      if (result.rows.length === 0) {
        return {
          outcome: "not_found",
          reason: "deployment_not_found",
        };
      }

      return {
        outcome: "found",
        releases: result.rows
          .filter((row) => row.id !== null)
          .map((row) => ({
            createdAt: row.created_at!,
            id: row.id!,
            releaseLabel: row.release_label!,
            targetPackageHash: row.target_package_hash,
          })),
      };
    },

    async listReleasesForDeployment(input) {
      const [exactVersion, versionPrefix] = binaryVersionFilterValues(
        input.binaryVersion ?? null,
      );
      const countResult = await pool.query<{ total: number }>(
        `
          SELECT COUNT(r.id)::integer AS total
          FROM deployment d
          LEFT JOIN release r
            ON r.deployment_id = d.id
            AND ${releaseTargetsMatchSql("$2", "$3")}
          WHERE d.id = $1
          GROUP BY d.id
        `,
        [input.deploymentId, exactVersion, versionPrefix],
      );
      const countRow = countResult.rows[0];

      if (!countRow) {
        return {
          outcome: "not_found",
          reason: "deployment_not_found",
        };
      }

      const releaseResult = await pool.query<ReleaseListRow>(
        `
          SELECT
            r.*,
            latest_job.id AS latest_job_id,
            latest_job.release_id AS latest_job_release_id,
            latest_job.deployment_id AS latest_job_deployment_id,
            latest_job.trigger_type AS latest_job_trigger_type,
            latest_job.status AS latest_job_status,
            latest_job.attempt_count AS latest_job_attempt_count,
            latest_job.claim_generation AS latest_job_claim_generation,
            latest_job.max_total_attempts AS latest_job_max_total_attempts,
            latest_job.lease_expires_at AS latest_job_lease_expires_at,
            latest_job.last_heartbeat_at AS latest_job_last_heartbeat_at,
            latest_job.failure_stage AS latest_job_failure_stage,
            latest_job.failure_reason AS latest_job_failure_reason,
            latest_job.requested_by AS latest_job_requested_by,
            latest_job.created_at AS latest_job_created_at,
            latest_job.updated_at AS latest_job_updated_at
          FROM release r
          LEFT JOIN LATERAL (
            SELECT *
            FROM release_job rj
            WHERE rj.release_id = r.id
            ORDER BY rj.created_at DESC, rj.id DESC
            LIMIT 1
          ) latest_job ON true
          WHERE r.deployment_id = $1
            AND ${releaseTargetsMatchSql("$4", "$5")}
          ORDER BY r.created_at DESC, r.id DESC
          LIMIT $2 OFFSET $3
        `,
        [input.deploymentId, input.limit, input.offset, exactVersion, versionPrefix],
      );

      return {
        outcome: "found",
        pagination: {
          limit: input.limit,
          offset: input.offset,
          total: countRow.total,
        },
        releases: releaseResult.rows.map((row) => ({
          job: mapLatestReleaseJob(row),
          release: mapReleaseRow(row),
        })),
      };
    },

    async patchRelease(input) {
      return withTransaction(pool, async (client) => {
        const deploymentLookup = await client.query<{ deployment_id: string }>(
          "SELECT deployment_id FROM release WHERE id = $1",
          [input.releaseId],
        );
        const deploymentId = deploymentLookup.rows[0]?.deployment_id;
        if (!deploymentId) {
          return {
            outcome: "not_found",
            reason: "release_not_found",
          };
        }

        // Take the deployment lock before the release row so patchRelease
        // serializes against binary version registrations in the same lock
        // order as createRelease, promoteRelease, and rollbackDeployment.
        const deploymentLock = await client.query<{ id: string }>(
          "SELECT id FROM deployment WHERE id = $1 FOR UPDATE",
          [deploymentId],
        );
        if (!deploymentLock.rows[0]) {
          return {
            outcome: "not_found",
            reason: "release_not_found",
          };
        }

        const releaseResult = await client.query<ReleaseRow>(
          "SELECT * FROM release WHERE id = $1 FOR UPDATE",
          [input.releaseId],
        );
        const releaseRow = releaseResult.rows[0];

        if (!releaseRow) {
          return {
            outcome: "not_found",
            reason: "release_not_found",
          };
        }

        const currentRelease = mapReleaseRow(releaseRow);

        if (input.precondition) {
          // Before the judged-release read: under the deployment lock no job
          // can start, so a publish in flight either refuses the patch here or
          // has committed before that read sees it.
          const activeJob = await findActiveDeploymentJob(client, deploymentId as DeploymentId);
          if (activeJob) {
            return {
              activeJob,
              outcome: "conflict",
              reason: "active_release_job_exists",
            };
          }
        }

        const approval = input.precondition
          ? await input.precondition(client, currentRelease, input.createdAt)
          : true;
        if (!approval) {
          return { outcome: "invalid", reason: "automation_not_applicable" };
        }

        const triggerType = derivePatchTriggerType(currentRelease.status, input.status);

        if (triggerType === "invalid") {
          return {
            outcome: "invalid",
            reason: "status_transition_not_allowed",
          };
        }

        if (!isPatchableReleaseStatus(currentRelease.status)) {
          return {
            outcome: "invalid",
            reason: "release_not_patchable",
          };
        }

        if (
          input.rolloutPercentage !== undefined &&
          input.rolloutPercentage < currentRelease.rolloutPercentage
        ) {
          return {
            outcome: "invalid",
            reason: "rollout_percentage_decrease",
          };
        }

        const nextReleaseValues = {
          isMandatory:
            input.isMandatory === undefined
              ? currentRelease.isMandatory
              : input.isMandatory,
          releaseNotes:
            input.releaseNotes === undefined
              ? currentRelease.releaseNotes
              : input.releaseNotes,
          rolloutPercentage:
            input.rolloutPercentage === undefined
              ? currentRelease.rolloutPercentage
              : input.rolloutPercentage,
          status:
            triggerType === "release_enabled"
              ? currentRelease.status
              : input.status === undefined
                ? currentRelease.status
                : input.status,
          targetBinaryVersion:
            input.targetBinaryVersion === undefined
              ? currentRelease.targetBinaryVersion
              : input.targetBinaryVersion,
        } satisfies {
          isMandatory: boolean;
          releaseNotes: string | null;
          rolloutPercentage: number;
          status: ReleaseStatus;
          targetBinaryVersion: string;
        };

        const changed =
          triggerType === "release_enabled" ||
          nextReleaseValues.isMandatory !== currentRelease.isMandatory ||
          nextReleaseValues.releaseNotes !== currentRelease.releaseNotes ||
          nextReleaseValues.rolloutPercentage !== currentRelease.rolloutPercentage ||
          nextReleaseValues.status !== currentRelease.status ||
          nextReleaseValues.targetBinaryVersion !== currentRelease.targetBinaryVersion ||
          input.autoDisabled !== undefined;

        if (!changed) {
          return {
            outcome: "not_modified",
          };
        }

        const activeJob = await findActiveDeploymentJob(client, currentRelease.deploymentId);
        if (activeJob) {
          return {
            activeJob,
            outcome: "conflict",
            reason: "active_release_job_exists",
          };
        }

        if (
          triggerType === "release_enabled" &&
          !currentRelease.signature &&
          (await appRequiresCodeSigning(client, currentRelease.appId))
        ) {
          return {
            outcome: "invalid",
            reason: "signature_required",
          };
        }

        let jobResult;

        await client.query(`SAVEPOINT ${RELEASE_INSERT_SAVEPOINT}`);

        try {
          jobResult = await client.query<ReleaseJobRow>(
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
                patch_changes, automation,
                created_at,
                updated_at
              ) VALUES (
                $1, $2, $3, $4, 'queued', 0, 0, 15,
                NULL, NULL, NULL, NULL, $5, $7, $8, $6, $6
              )
              RETURNING *
            `,
            [
              input.jobId,
              input.releaseId,
              currentRelease.deploymentId,
              triggerType,
              input.createdBy,
              input.createdAt,
              // The release row is about to take the new values, so this is
              // the only place the old ones survive until the job settles.
              describePatchChanges(currentRelease, nextReleaseValues),
              approval === true ? null : approval,
            ],
          );
        } catch (error) {
          if (isActiveReleaseJobConflict(error)) {
            await rollbackToReleaseInsertSavepoint(client);
            const conflictingActiveJob = await findActiveDeploymentJob(
              client,
              currentRelease.deploymentId,
            );
            if (conflictingActiveJob) {
              return {
                activeJob: conflictingActiveJob,
                outcome: "conflict",
                reason: "active_release_job_exists",
              };
            }
          }

          throw error;
        }

        const updatedReleaseResult = await client.query<ReleaseRow>(
          `
            UPDATE release
            SET target_binary_version = $2,
                rollout_percentage = $3,
                is_mandatory = $4,
                release_notes = $5,
                status = $6,
                failure_stage = NULL,
                failure_reason = NULL,
                auto_disabled_at = COALESCE($8, auto_disabled_at),
                auto_disabled_rate = COALESCE($9, auto_disabled_rate),
                auto_disabled_reports = COALESCE($10, auto_disabled_reports),
                updated_at = $7
            WHERE id = $1
            RETURNING *
          `,
          [
            input.releaseId,
            nextReleaseValues.targetBinaryVersion,
            nextReleaseValues.rolloutPercentage,
            nextReleaseValues.isMandatory,
            nextReleaseValues.releaseNotes,
            nextReleaseValues.status,
            input.createdAt,
            input.autoDisabled?.at ?? null,
            input.autoDisabled?.rate ?? null,
            input.autoDisabled?.reports ?? null,
          ],
        );

        const updatedRelease = requireRow(updatedReleaseResult.rows[0], "release");

        // Only a retarget can introduce a new disagreement; the original
        // binary version was already checked when the release was created.
        const fingerprintWarning =
          nextReleaseValues.targetBinaryVersion !== currentRelease.targetBinaryVersion
            ? await findFingerprintDisagreement(
                client,
                currentRelease.deploymentId,
                nextReleaseValues.targetBinaryVersion,
                currentRelease.fingerprint,
                currentRelease.fingerprintEngine,
              ).then((disagreement) =>
                disagreement
                  ? fingerprintWarningFromDisagreement(disagreement)
                  : null,
              )
            : null;

        return {
          job: mapReleaseJobRow(requireRow(jobResult.rows[0], "release_job")),
          outcome: "updated",
          release: mapReleaseRow(updatedRelease),
          ...(fingerprintWarning ? { warnings: [fingerprintWarning] } : {}),
        };
      });
    },

    async promoteRelease(input) {
      return withTransaction(pool, async (client) => {
        const sourceResult = await client.query<ReleaseRow>(
          "SELECT * FROM release WHERE id = $1",
          [input.sourceReleaseId],
        );
        const source = sourceResult.rows[0];

        if (!source) {
          return {
            outcome: "not_found",
            reason: "release_not_found",
          };
        }

        if (!(await isReusableBundleSource(client, source))) {
          return {
            outcome: "invalid",
            reason: "release_not_promotable",
          };
        }

        const sourceApp = await client.query<{ platform: AppPlatform | null }>(
          "SELECT platform FROM app WHERE id = $1",
          [source.app_id],
        );
        const preconditions = await checkLifecycleCreatePreconditions(client, {
          deploymentId: input.destinationDeploymentId,
          platform: requireRow(sourceApp.rows[0], "app").platform,
          sourceAppId: source.app_id,
          signature: source.signature,
        });
        if (preconditions.outcome !== "accepted") {
          return preconditions;
        }

        const duplicateRelease = await findLatestPublishedReleaseWithPackageHash(
          client,
          input.destinationDeploymentId,
          source.target_package_hash!,
        );

        if (duplicateRelease && !input.noDuplicateReleaseError) {
          return {
            latestRelease: duplicateRelease,
            outcome: "conflict",
            reason: "duplicate_release",
          };
        }

        const warnings: ReleaseCreationWarning[] = duplicateRelease
          ? [
              {
                code: "duplicate-release",
                detail: DUPLICATE_RELEASE_DETAIL,
              },
            ]
          : [];

        const targetBinaryVersion =
          input.targetBinaryVersion ?? source.target_binary_version;
        const fingerprintDisagreement = await findFingerprintDisagreement(
          client,
          input.destinationDeploymentId,
          targetBinaryVersion,
          source.fingerprint,
          source.fingerprint_engine ?? null,
        );
        if (fingerprintDisagreement) {
          warnings.push(
            fingerprintWarningFromDisagreement(fingerprintDisagreement),
          );
        }

        return insertSourcedRelease(client, {
          phasedPolicy: preconditions.deploymentRow.phased_rollout,
          appId: preconditions.deploymentRow.app_id,
          createdAt: input.createdAt,
          createdBy: input.createdBy,
          deploymentId: input.destinationDeploymentId,
          fingerprint: source.fingerprint,
          fingerprintEngine: source.fingerprint_engine ?? null,
          isMandatory: input.isMandatory ?? source.is_mandatory,
          jobId: input.jobId,
          releaseId: input.releaseId,
          releaseNotes:
            input.releaseNotes === undefined
              ? source.release_notes
              : input.releaseNotes,
          rollbackOf: null,
          rolloutPercentage: input.rolloutPercentage ?? startingPercentage(preconditions.deploymentRow.phased_rollout),
          signature: source.signature,
          signatureHashAlgorithm: source.signature_hash_algorithm,
          sourceBundleReleaseId: input.sourceReleaseId,
          status: input.disabled ? "disabled" : "uploaded",
          targetBinaryVersion,
          targetPackageHash: source.target_package_hash!,
          teamId: preconditions.deploymentRow.team_id,
          triggerType: "release_promoted",
          warnings,
        });
      });
    },

    async previewCreateRelease(input) {
      return withTransaction(
        pool,
        async (client) => {
          const deploymentResult = await client.query<{
            app_id: string;
            app_name: string;
            app_platform: AppPlatform | null;
            phased_rollout: unknown;
            id: string;
            name: string;
            require_code_signing: boolean;
            require_promotion: boolean;
            require_service_account: boolean;
            team_id: string;
          }>(
            `
              SELECT
                d.id,
                d.name,
                d.team_id,
                d.app_id,
                d.phased_rollout,
                d.require_promotion,
                d.require_service_account,
                a.name AS app_name,
                a.platform AS app_platform,
                a.require_code_signing
              FROM deployment d
              JOIN app a ON a.id = d.app_id
              WHERE d.id = $1
            `,
            [input.deploymentId],
          );
          const deploymentRow = deploymentResult.rows[0];
          if (!deploymentRow) {
            return {
              outcome: "not_found",
              reason: "deployment_not_found",
            };
          }

          const binaryVersionsResult = await client.query<{
            binary_version: string;
            embedded_package_hash: string | null;
            engine: string | null;
            expansion_floor: Date | null;
            fingerprint: string | null;
            fingerprint_source: BinaryVersionRegistrationValueSource | null;
            source: BinaryVersionFingerprintSource;
            version_source: BinaryVersionRegistrationValueSource | null;
          }>(
            `
              SELECT
                binary_version,
                fingerprint,
                source,
                fingerprint_source,
                version_source,
                expansion_floor,
                engine,
                embedded_package_hash
              FROM binary_version_fingerprint
              WHERE deployment_id = $1
            `,
            [input.deploymentId],
          );

          const binaryVersionRows: ReleasePreviewBinaryVersionRow[] =
            binaryVersionsResult.rows.map((row) => ({
              binaryVersion: row.binary_version,
              embeddedPackageHash: row.embedded_package_hash,
              engine: row.engine,
              expansionFloor: row.expansion_floor,
              fingerprint: row.fingerprint,
              fingerprintSource: row.fingerprint_source,
              source: row.source,
              versionSource: row.version_source,
            }));

          const activeJob = await findActiveDeploymentJob(
            client,
            input.deploymentId,
          );

          const partialRolloutResult = await client.query<{
            id: string;
            release_label: string;
            rollout_percentage: number;
          }>(
            `
              SELECT id, release_label, rollout_percentage
              FROM release
              WHERE deployment_id = $1
                AND status = 'published'
                AND rollout_percentage < 100
              ORDER BY created_at DESC, id DESC
              LIMIT 1
            `,
            [input.deploymentId],
          );
          const partialRolloutRow = partialRolloutResult.rows[0];
          const activePartialRollout = partialRolloutRow
            ? {
                id: partialRolloutRow.id as ReleaseId,
                releaseLabel: partialRolloutRow.release_label,
                rolloutPercentage: partialRolloutRow.rollout_percentage,
              }
            : null;

          const duplicateRelease = input.packageHash
            ? await findLatestPublishedReleaseWithPackageHash(
                client,
                input.deploymentId,
                input.packageHash,
              )
            : null;

          let actorOwnerTeamId: string | null = null;
          if (deploymentRow.require_service_account && input.actorUserId) {
            const actorResult = await client.query<{
              owner_team_id: string | null;
            }>("SELECT owner_team_id FROM user_account WHERE id = $1", [
              input.actorUserId,
            ]);
            actorOwnerTeamId = actorResult.rows[0]?.owner_team_id ?? null;
          }

          const preview = evaluateReleasePreview({
            activeJob,
            activePartialRollout,
            actorOwnerTeamId,
            binaryVersionRows,
            blockOnFingerprintMismatch: input.blockOnFingerprintMismatch,
            deployment: {
              appId: deploymentRow.app_id,
              appName: deploymentRow.app_name,
              phasedRollout: parseStoredPhasedRollout(deploymentRow.phased_rollout),
              id: deploymentRow.id as DeploymentId,
              name: deploymentRow.name,
              platform: deploymentRow.app_platform,
              requireCodeSigning: deploymentRow.require_code_signing,
              requirePromotion: deploymentRow.require_promotion,
              requireServiceAccount: deploymentRow.require_service_account,
              teamId: deploymentRow.team_id,
            },
            duplicateRelease,
            fingerprint: input.fingerprint,
            fingerprintEngine: input.fingerprintEngine,
            noDuplicateReleaseError: input.noDuplicateReleaseError,
            packageHash: input.packageHash,
            platform: input.platform,
            signed: input.signed,
            targetBinaryVersion: input.targetBinaryVersion,
          });

          return {
            outcome: "found",
            preview,
          };
        },
        "read-only-snapshot",
      );
    },

    async previewRollback(input, page) {
      return withTransaction(pool, async (client) => {
        const check = await checkRollback(client, input, false);
        const result: RollbackPreview = {};
        if (check.outcome === "blocked") result.failure = check.failure;
        if (check.targetRelease) result.target = mapReleaseRow(check.targetRelease);
        if (page && result.failure?.reason !== "deployment_not_found") {
          // The first published, hash-bearing row is current. Explicit labels
          // may target any older binary version.
          const rows = await client.query<{ release_label: string }>(
            `SELECT release_label FROM release WHERE deployment_id = $1
               AND status = 'published' AND target_package_hash IS NOT NULL
             ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
            [input.deploymentId, page.limit + 1, page.offset + 1],
          );
          result.candidates = {
            labels: rows.rows.slice(0, page.limit).map((row) => row.release_label),
            offset: page.offset,
            has_more: rows.rows.length > page.limit,
          };
        }
        return result;
      }, "read-only-snapshot");
    },

    async rollbackDeployment(input) {
      return withTransaction(pool, async (client) => {
        const check = await checkRollback(client, input, true);
        if (check.outcome === "blocked") return check.failure;
        const { targetRelease, deploymentRow } = check;
        if (input.expectedTargetReleaseId !== undefined && input.expectedTargetReleaseId !== targetRelease.id) {
          return { outcome: "conflict", reason: "rollback_target_changed" };
        }

        return insertSourcedRelease(client, {
          phasedPolicy: deploymentRow.phased_rollout,
          appId: deploymentRow.app_id,
          createdAt: input.createdAt,
          createdBy: input.createdBy,
          deploymentId: input.deploymentId,
          fingerprint: targetRelease.fingerprint,
          fingerprintEngine: targetRelease.fingerprint_engine ?? null,
          isMandatory: targetRelease.is_mandatory,
          jobId: input.jobId,
          releaseId: input.releaseId,
          releaseNotes: targetRelease.release_notes,
          rollbackOf: targetRelease.id as ReleaseId,
          rolloutPercentage: 100,
          signature: targetRelease.signature,
          signatureHashAlgorithm: targetRelease.signature_hash_algorithm,
          sourceBundleReleaseId: targetRelease.id as ReleaseId,
          status: "uploaded",
          targetBinaryVersion: targetRelease.target_binary_version,
          targetPackageHash: targetRelease.target_package_hash!,
          teamId: deploymentRow.team_id,
          triggerType: "release_rolled_back",
          // No fingerprint-disagreement warning here: rollback re-publishes a
          // release that already shipped through this deployment, and the
          // emergency path should stay quiet.
          warnings: [],
        });
      });
    },

    async setReleaseTargetPackageHash(releaseId, targetPackageHash) {
      const result = await pool.query<{ id: string }>(
        `
          UPDATE release
          SET target_package_hash = $2,
              updated_at = NOW()
          WHERE id = $1
            AND (target_package_hash IS NULL OR target_package_hash = $2)
          RETURNING id
        `,
        [releaseId, targetPackageHash],
      );

      return result.rows[0] !== undefined;
    },
  };
}

/**
 * The fields a PATCH changes, as `{ field: { from, to } }` with wire names,
 * or null when it changes none of them (a status transition).
 */
function describePatchChanges(
  current: Release,
  next: {
    isMandatory: boolean;
    releaseNotes: string | null;
    rolloutPercentage: number;
    targetBinaryVersion: string;
  },
): Record<string, { from: unknown; to: unknown }> | null {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const pairs: Array<[string, unknown, unknown]> = [
    ["is_mandatory", current.isMandatory, next.isMandatory],
    ["release_notes", current.releaseNotes, next.releaseNotes],
    ["rollout_percentage", current.rolloutPercentage, next.rolloutPercentage],
    ["target_binary_version", current.targetBinaryVersion, next.targetBinaryVersion],
  ];
  for (const [field, from, to] of pairs) {
    if (from !== to) {
      changes[field] = { from, to };
    }
  }

  return Object.keys(changes).length > 0 ? changes : null;
}

function derivePatchTriggerType(
  currentStatus: ReleaseStatus,
  requestedStatus: PatchReleaseInput["status"],
): ReleaseJobTriggerType | "invalid" {
  if (requestedStatus === undefined) {
    return "release_patched";
  }

  if (requestedStatus === "disabled" && currentStatus === "published") {
    return "release_disabled";
  }

  if (requestedStatus === "published" && currentStatus === "disabled") {
    return "release_enabled";
  }

  if (requestedStatus === currentStatus) {
    return "release_patched";
  }

  return "invalid";
}

function isPatchableReleaseStatus(status: ReleaseStatus): boolean {
  return status === "published" || status === "disabled";
}

function mapLatestReleaseJob(row: ReleaseListRow): ReleaseJob | null {
  if (row.latest_job_id === null) {
    return null;
  }

  return mapReleaseJobRow({
    attempt_count: requireValue(
      row.latest_job_attempt_count,
      "latest_job.attempt_count",
    ),
    claim_generation: requireValue(
      row.latest_job_claim_generation,
      "latest_job.claim_generation",
    ),
    created_at: requireValue(row.latest_job_created_at, "latest_job.created_at"),
    deployment_id: requireValue(
      row.latest_job_deployment_id,
      "latest_job.deployment_id",
    ),
    failure_reason: row.latest_job_failure_reason,
    failure_stage: row.latest_job_failure_stage,
    id: row.latest_job_id,
    last_heartbeat_at: row.latest_job_last_heartbeat_at,
    lease_expires_at: row.latest_job_lease_expires_at,
    max_total_attempts: requireValue(
      row.latest_job_max_total_attempts,
      "latest_job.max_total_attempts",
    ),
    release_id: requireValue(
      row.latest_job_release_id,
      "latest_job.release_id",
    ),
    requested_by: row.latest_job_requested_by,
    status: requireValue(row.latest_job_status, "latest_job.status"),
    trigger_type: requireValue(
      row.latest_job_trigger_type,
      "latest_job.trigger_type",
    ),
    updated_at: requireValue(row.latest_job_updated_at, "latest_job.updated_at"),
  });
}

export async function findActiveDeploymentJob(
  client: Queryable,
  deploymentId: DeploymentId,
): Promise<{
  jobId: ReleaseJobId;
  releaseId: ReleaseId;
  status: "queued" | "running";
} | null> {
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

async function findLatestPublishedReleaseWithPackageHash(
  client: Queryable,
  deploymentId: DeploymentId,
  targetPackageHash: string,
): Promise<LatestReleasePackageHash | null> {
  const result = await client.query<{
    id: string;
    release_label: string;
    target_package_hash: string;
  }>(
    `
      SELECT id, release_label, target_package_hash
      FROM release
      WHERE deployment_id = $1
        AND status = 'published'
        AND target_package_hash IS NOT NULL
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `,
    [deploymentId],
  );

  const row = result.rows[0];
  if (!row || row.target_package_hash !== targetPackageHash) {
    return null;
  }

  return {
    releaseId: row.id as ReleaseId,
    releaseLabel: row.release_label,
    targetPackageHash: row.target_package_hash,
  };
}

/**
 * Look up the fingerprint the worker recorded for this binary version. Returns
 * null for the first release targeting a binary version (the worker has not
 * written the row yet at create time), so concurrent first releases with
 * different fingerprints both pass without a warning — the worker's
 * disagreement log still covers that race.
 */
async function findStoredBinaryVersionFingerprint(
  client: Queryable,
  deploymentId: DeploymentId,
  binaryVersion: string,
): Promise<{
  engine: string | null;
  fingerprint: string;
  source: BinaryVersionFingerprintSource;
} | null> {
  const result = await client.query<{
    engine: string | null;
    fingerprint: string | null;
    source: BinaryVersionFingerprintSource;
  }>(
    `
      SELECT fingerprint, source, engine
      FROM binary_version_fingerprint
      WHERE deployment_id = $1 AND binary_version = $2
    `,
    [deploymentId, binaryVersion],
  );

  const row = result.rows[0];
  if (!row || row.fingerprint === null) {
    return null;
  }

  return {
    engine: row.engine,
    fingerprint: row.fingerprint,
    source: row.source,
  };
}

function fingerprintWarningFromDisagreement(
  disagreement: FingerprintDisagreement,
): ReleaseCreationWarning {
  return {
    binaryVersion: disagreement.binaryVersion,
    code: "fingerprint-disagreement",
    detail: fingerprintDisagreementDetail(disagreement),
    releaseEngine: disagreement.releaseEngine,
    releaseFingerprint: disagreement.releaseFingerprint,
    storedEngine: disagreement.storedEngine,
    storedFingerprint: disagreement.storedFingerprint,
    storedSource: disagreement.storedSource,
  };
}

async function findFingerprintDisagreement(
  client: Queryable,
  deploymentId: DeploymentId,
  binaryVersion: string,
  releaseFingerprint: string | null,
  releaseEngine: string | null,
): Promise<FingerprintDisagreement | null> {
  if (releaseFingerprint === null) {
    return null;
  }

  const stored = await findStoredBinaryVersionFingerprint(
    client,
    deploymentId,
    binaryVersion,
  );
  if (stored === null || stored.fingerprint === releaseFingerprint) {
    return null;
  }

  return {
    binaryVersion,
    releaseEngine,
    releaseFingerprint,
    storedEngine: stored.engine,
    storedFingerprint: stored.fingerprint,
    storedSource: stored.source,
  };
}

async function checkReleaseCreatePreconditions(
  client: Queryable,
  input: Pick<
    PreflightCreateReleaseInput,
    "deploymentId" | "platform" | "signature"
  > & {
    /** A promote's source app: within one app there is nothing to compare. */
    sourceAppId?: string;
  },
): Promise<ReleaseCreatePreconditionResult> {
  const check = await checkDeploymentAvailable(client, input, true);
  if (check.outcome !== "accepted") return check;
  if (check.requiresCodeSigning && !input.signature) {
    return { outcome: "invalid", reason: "signature_required" };
  }
  return check;
}

async function checkDeploymentAvailable(
  client: Queryable,
  input: Pick<PreflightCreateReleaseInput, "deploymentId" | "platform"> & { sourceAppId?: string },
  lock: boolean,
): Promise<ReleaseCreatePreconditionResult> {
  const deploymentResult = await client.query<DeploymentRow>(
    `SELECT * FROM deployment WHERE id = $1 ${lock ? "FOR UPDATE" : ""}`,
    [input.deploymentId],
  );
  const deploymentRow = deploymentResult.rows[0];

  if (!deploymentRow) {
    return {
      outcome: "not_created",
      reason: "deployment_not_found",
    };
  }

  const appSettingsResult = await client.query<{
    platform: AppPlatform | null;
    require_code_signing: boolean;
  }>("SELECT platform, require_code_signing FROM app WHERE id = $1", [
    deploymentRow.app_id,
  ]);
  const appSettings = requireRow(appSettingsResult.rows[0], "app");

  // First: a request for the wrong app has no use for the other answers.
  const platformMismatch =
    input.sourceAppId === deploymentRow.app_id
      ? null
      : findPlatformMismatch(appSettings.platform, input.platform);
  if (platformMismatch) {
    return {
      ...platformMismatch,
      outcome: "conflict",
      reason: "platform_mismatch",
    };
  }

  const activeJob = await findActiveDeploymentJob(client, input.deploymentId);
  if (activeJob) {
    return {
      activeJob,
      outcome: "conflict",
      reason: "active_release_job_exists",
    };
  }

  const partialRolloutResult = await client.query<{ id: string }>(
    `
      SELECT id
      FROM release
      WHERE deployment_id = $1
        AND status = 'published'
        AND rollout_percentage < 100
      LIMIT 1
    `,
    [input.deploymentId],
  );

  if (partialRolloutResult.rows[0]) {
    return {
      outcome: "conflict",
      reason: "active_rollout_exists",
    };
  }

  return {
    deploymentRow,
    requiresCodeSigning: appSettings.require_code_signing,
    outcome: "accepted",
  };
}

async function checkLifecycleCreatePreconditions(
  client: Queryable,
  input: Pick<
    PreflightCreateReleaseInput,
    "deploymentId" | "platform" | "signature"
  > & { sourceAppId?: string },
): Promise<ReleaseLifecyclePreconditionResult> {
  const releasePreconditions = await checkReleaseCreatePreconditions(client, input);

  if (releasePreconditions.outcome === "accepted") {
    return releasePreconditions;
  }

  if (releasePreconditions.outcome === "not_created") {
    return {
      outcome: "not_found",
      reason: "deployment_not_found",
    };
  }

  return releasePreconditions;
}

async function isReusableBundleSource(
  client: Queryable,
  row: ReleaseRow,
): Promise<boolean> {
  if (
    row.target_package_hash === null ||
    (row.status !== "published" && row.status !== "disabled")
  ) {
    return false;
  }

  const artifactResult = await client.query<{ id: string }>(
    `
      SELECT id
      FROM release_artifact
      WHERE release_id = $1
        AND artifact_type = 'bundle'
      LIMIT 1
    `,
    [row.id],
  );

  return artifactResult.rows[0] !== undefined;
}

async function appRequiresCodeSigning(
  client: Queryable,
  appId: string,
): Promise<boolean> {
  const appSettingsResult = await client.query<{ require_code_signing: boolean }>(
    "SELECT require_code_signing FROM app WHERE id = $1",
    [appId],
  );
  const appSettings = requireRow(appSettingsResult.rows[0], "app");

  return appSettings.require_code_signing;
}

async function insertSourcedRelease(
  client: Queryable,
  input: InsertSourcedReleaseInput,
): Promise<ReleaseLifecycleCreateResult> {
  const nextReleaseLabel = await computeNextReleaseLabel(
    client,
    input.deploymentId,
  );

  await client.query(`SAVEPOINT ${RELEASE_INSERT_SAVEPOINT}`);

  try {
    const releaseResult = await client.query<ReleaseRow>(
      `
        INSERT INTO release (
          id,
          team_id,
          app_id,
          deployment_id,
          release_label,
          target_binary_version,
          fingerprint,
          fingerprint_engine,
          target_package_hash,
          rollout_percentage,
          is_mandatory,
          release_notes,
          status,
          rollback_of,
          source_bundle_release_id,
          signature,
          signature_hash_algorithm,
          processing_started_at,
          processing_finished_at,
          processing_attempt_count,
          failure_stage,
          failure_reason,
          created_by,
          created_at,
          updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
          $12, $13, $14, $15, $16, $17, NULL, NULL, 0,
          NULL, NULL, $18, $19, $19
        )
        RETURNING *
      `,
      [
        input.releaseId,
        input.teamId,
        input.appId,
        input.deploymentId,
        nextReleaseLabel,
        input.targetBinaryVersion,
        input.fingerprint,
        input.fingerprintEngine,
        input.targetPackageHash,
        input.rolloutPercentage,
        input.isMandatory,
        input.releaseNotes,
        input.status,
        input.rollbackOf,
        input.sourceBundleReleaseId,
        input.signature,
        input.signatureHashAlgorithm,
        input.createdBy,
        input.createdAt,
      ],
    );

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
          created_at,
          updated_at
        ) VALUES (
          $1, $2, $3, $4, 'queued', 0, 0, 15,
          NULL, NULL, NULL, NULL, $5, $6, $6
        )
        RETURNING *
      `,
      [
        input.jobId,
        input.releaseId,
        input.deploymentId,
        input.triggerType,
        input.createdBy,
        input.createdAt,
      ],
    );

    return {
      job: mapReleaseJobRow(requireRow(jobResult.rows[0], "release_job")),
      outcome: "created",
      ...createdRelease(requireRow(releaseResult.rows[0], "release"), input.phasedPolicy),
      ...(input.warnings.length > 0 ? { warnings: input.warnings } : {}),
    };
  } catch (error) {
    if (isActiveReleaseJobConflict(error)) {
      await rollbackToReleaseInsertSavepoint(client);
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

async function checkRollback(
  client: Queryable,
  input: RollbackSelection,
  lock: boolean,
): Promise<
  | { outcome: "ready"; deploymentRow: DeploymentRow; targetRelease: ReleaseRow }
  | { outcome: "blocked"; failure: LifecycleFailure; targetRelease?: ReleaseRow }
> {
  const deployment = await checkDeploymentAvailable(client, input, lock);
  if (deployment.outcome !== "accepted") {
    const failure =
      deployment.outcome === "not_created"
        ? ({ outcome: "not_found", reason: "deployment_not_found" } as const)
        : deployment;
    return { outcome: "blocked", failure };
  }
  const selection = await resolveRollbackTarget(client, input);
  if (selection.outcome !== "found") return { outcome: "blocked", failure: selection };
  const { currentRelease, targetRelease } = selection;
  let failure: LifecycleFailure | undefined;
  if (
    deployment.requiresCodeSigning &&
    !targetRelease.signature
  ) {
    failure = { outcome: "invalid", reason: "signature_required" };
  } else if (currentRelease.target_package_hash === targetRelease.target_package_hash) {
    failure = { outcome: "conflict", reason: "rollback_no_op" };
  } else if (!(await isReusableBundleSource(client, targetRelease))) {
    failure = { outcome: "invalid", reason: "release_not_promotable" };
  }
  return failure
    ? { outcome: "blocked", failure, targetRelease }
    : { outcome: "ready", deploymentRow: deployment.deploymentRow, targetRelease };
}

type RollbackTargetResult =
  | {
      currentRelease: ReleaseRow;
      outcome: "found";
      targetRelease: ReleaseRow;
    }
  | {
      outcome: "conflict";
      reason: "rollback_no_op";
      noPreviousTarget?: true;
    }
  | {
      outcome: "not_found";
      reason: "rollback_target_not_found";
    };

async function resolveRollbackTarget(
  client: Queryable,
  input: RollbackSelection,
): Promise<RollbackTargetResult> {
  const currentResult = await client.query<ReleaseRow>(
    `
      SELECT *
      FROM release
      WHERE deployment_id = $1
        AND status = 'published'
        AND target_package_hash IS NOT NULL
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `,
    [input.deploymentId],
  );
  const currentRelease = currentResult.rows[0];

  if (!currentRelease) {
    return {
      outcome: "conflict",
      reason: "rollback_no_op",
      noPreviousTarget: true,
    };
  }

  const targetResult =
    input.targetReleaseLabel === null
      ? await client.query<ReleaseRow>(
          `
            SELECT *
            FROM release
            WHERE deployment_id = $1
              AND status = 'published'
              AND target_package_hash IS NOT NULL
              AND id <> $2
              AND target_binary_version = $3
            ORDER BY created_at DESC, id DESC
            LIMIT 1
          `,
          [input.deploymentId, currentRelease.id, currentRelease.target_binary_version],
        )
      : await client.query<ReleaseRow>(
          `
            SELECT *
            FROM release
            WHERE deployment_id = $1
              AND release_label = $2
              AND status = 'published'
              AND target_package_hash IS NOT NULL
            LIMIT 1
          `,
          [input.deploymentId, input.targetReleaseLabel],
        );
  const targetRelease = targetResult.rows[0];

  if (!targetRelease) {
    return input.targetReleaseLabel === null
      ? {
          outcome: "conflict",
          reason: "rollback_no_op",
          noPreviousTarget: true,
        }
      : {
          outcome: "not_found",
          reason: "rollback_target_not_found",
        };
  }

  return {
    currentRelease,
    outcome: "found",
    targetRelease,
  };
}

async function computeNextReleaseLabel(
  client: Queryable,
  deploymentId: DeploymentId,
): Promise<string> {
  const result = await client.query<{ max_release_number: number | null }>(
    `
      SELECT MAX(
        CASE
          WHEN release_label ~ '^v[0-9]+$'
            THEN SUBSTRING(release_label FROM 2)::INTEGER
          ELSE NULL
        END
      ) AS max_release_number
      FROM release
      WHERE deployment_id = $1
    `,
    [deploymentId],
  );

  const maxReleaseNumber = result.rows[0]?.max_release_number ?? 0;
  return `v${maxReleaseNumber + 1}`;
}

const RELEASE_INSERT_SAVEPOINT = "release_insert";
const ACTIVE_RELEASE_JOB_CONSTRAINT = "idx_release_job_deployment_active";

// A failed INSERT leaves the surrounding transaction aborted, so the
// active-job recovery lookup must first roll back to the savepoint taken
// right before the insert.
async function rollbackToReleaseInsertSavepoint(client: Queryable): Promise<void> {
  await client.query(`ROLLBACK TO SAVEPOINT ${RELEASE_INSERT_SAVEPOINT}`);
}

function isActiveReleaseJobConflict(error: unknown): boolean {
  return uniqueConstraint(error) === ACTIVE_RELEASE_JOB_CONSTRAINT;
}

function uniqueConstraint(error: unknown): string | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    typeof error.constraint === "string"
  ) {
    return error.constraint;
  }

  return null;
}

function requireRow<T>(row: T | undefined, tableName: string): T {
  if (!row) {
    throw new Error(`Expected ${tableName} row to exist`);
  }

  return row;
}

function requireValue<T>(value: T | null, columnName: string): T {
  if (value === null) {
    throw new Error(`Expected ${columnName} to exist`);
  }

  return value;
}
