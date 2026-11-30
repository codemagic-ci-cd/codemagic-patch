import type { Pool, PoolClient } from "pg";

import { withTransaction } from "../db";
import type { ReleaseId, ReleaseJobId } from "../domain";
import type { DatabasePool } from "../db";
import { makeBundleInternalKey } from "../worker/artifactKeys";
import type { BundleSource, ReconcileContext } from "../worker/types";
import {
  groupTargetsByBinaryVersion,
  loadActiveTargetsByBinaryVersion,
  loadBinaryVersionRegistry,
  loadLatestActiveTargets,
} from "./deliveryState";
import {
  mapDeploymentRow,
  mapReleaseJobRow,
  mapReleaseRow,
  mapReleaseTargetRow,
  type DeploymentRow,
  type ReleaseJobRow,
  type ReleaseRow,
  type ReleaseTargetRow,
} from "./rowMappers";

type ReconcileReleaseRow = ReleaseRow & {
  source_bundle_release_id: string | null;
};

export interface ReconcileContextRepository {
  loadReconcileContext(jobId: ReleaseJobId): Promise<ReconcileContext | null>;
}

export function createPostgresReconcileContextRepository(
  pool: DatabasePool | Pool,
  patchWindow: number | null = null,
): ReconcileContextRepository {
  return {
    async loadReconcileContext(jobId) {
      return withTransaction(pool, async (client) => {
        const jobResult = await client.query<ReleaseJobRow>(
          "SELECT * FROM release_job WHERE id = $1",
          [jobId],
        );
        const jobRow = jobResult.rows[0];
        if (!jobRow) {
          return null;
        }

        const releaseResult = await client.query<ReconcileReleaseRow>(
          "SELECT * FROM release WHERE id = $1",
          [jobRow.release_id],
        );
        const releaseRow = requireRow(releaseResult.rows[0], "release");

        const deploymentResult = await client.query<DeploymentRow>(
          "SELECT * FROM deployment WHERE id = $1",
          [jobRow.deployment_id],
        );
        const deploymentRow = requireRow(deploymentResult.rows[0], "deployment");

        const appSettingsResult = await client.query<{ require_code_signing: boolean }>(
          "SELECT require_code_signing FROM app WHERE id = $1",
          [releaseRow.app_id],
        );
        const appSettingsRow = requireRow(appSettingsResult.rows[0], "app");

        const publishedReleaseRows = await client.query<ReleaseRow>(
          `
            SELECT *
            FROM release
            WHERE deployment_id = $1
              AND status IN ('published', 'disabled')
            ORDER BY created_at DESC, id DESC
          `,
          [deploymentRow.id],
        );

        const activeTargetsByBinaryVersion = await loadActiveTargetsByBinaryVersion(
          client,
          deploymentRow.id,
        );

        const historicalTargetRows = await client.query<ReleaseTargetRow>(
          `
            WITH historical_targets AS (
              SELECT DISTINCT ON (rt.release_id, rt.binary_version)
                rt.*,
                r.created_at AS release_created_at
              FROM release_target rt
              JOIN release r
                ON r.id = rt.release_id
              WHERE rt.status = 'active'
                AND r.deployment_id = $1
                AND r.status IN ('published', 'disabled')
              ORDER BY rt.release_id, rt.binary_version, rt.reconcile_generation DESC, rt.id DESC
            )
            SELECT
              id,
              release_id,
              binary_version,
              resolution_source,
              fingerprint,
              reconcile_generation,
              status,
              job_id,
              created_at
            FROM historical_targets
            ORDER BY binary_version ASC, release_created_at DESC, id ASC
          `,
          [deploymentRow.id],
        );

        const previousActiveTargets = await loadLatestActiveTargets(client, releaseRow.id);
        const binaryVersionRegistry = await loadBinaryVersionRegistry(client, deploymentRow.id);
        const recordedEmbeddedHashesByBinaryVersion = await loadRecordedEmbeddedHashes(
          client,
          deploymentRow.id,
        );

        return {
          activeTargetsByBinaryVersion,
          appSettings: {
            requireCodeSigning: appSettingsRow.require_code_signing,
          },
          binaryVersionRegistry,
          bundleSource: deriveBundleSource(
            mapReleaseRow(releaseRow),
            releaseRow.source_bundle_release_id,
          ),
          deployment: mapDeploymentRow(deploymentRow),
          embeddedBundlesPresent: new Set<string>(),
          historicalTargetsByBinaryVersion: groupTargetsByBinaryVersion(
            historicalTargetRows.rows.map(mapReleaseTargetRow),
          ),
          job: mapReleaseJobRow(jobRow),
          patchWindow,
          previousActiveTargets,
          publishedReleases: publishedReleaseRows.rows.map(mapReleaseRow),
          recordedEmbeddedHashesByBinaryVersion,
          release: mapReleaseRow(releaseRow),
        };
      });
    },
  };
}

async function loadRecordedEmbeddedHashes(
  client: PoolClient,
  deploymentId: string,
): Promise<Map<string, string[]>> {
  const result = await client.query<{ binary_version: string; package_hash: string }>(
    `
      SELECT binary_version, package_hash
      FROM binary_version_embedded_hash
      WHERE deployment_id = $1
      ORDER BY binary_version ASC, package_hash ASC
    `,
    [deploymentId],
  );

  const hashesByVersion = new Map<string, string[]>();
  for (const row of result.rows) {
    const hashes = hashesByVersion.get(row.binary_version) ?? [];
    hashes.push(row.package_hash);
    hashesByVersion.set(row.binary_version, hashes);
  }

  return hashesByVersion;
}

function deriveBundleSource(
  release: ReconcileContext["release"],
  sourceBundleReleaseId: string | null,
): BundleSource | null {
  if (release.status === "failed") {
    return null;
  }

  if (release.status === "published") {
    return {
      kind: "existing",
      sourceReleaseId: release.id,
      internalKey: makeBundleInternalKey(release.id),
    };
  }

  if (release.status === "disabled" && release.processingFinishedAt !== null) {
    return {
      kind: "existing",
      sourceReleaseId: release.id,
      internalKey: makeBundleInternalKey(release.id),
    };
  }

  if (sourceBundleReleaseId !== null) {
    const sourceReleaseId = sourceBundleReleaseId as ReleaseId;

    return {
      kind: "existing",
      sourceReleaseId,
      internalKey: makeBundleInternalKey(sourceReleaseId),
    };
  }

  return {
    kind: "staged",
    uploadKey: `_internal/uploads/releases/${release.id}/bundle.zip`,
  };
}

function requireRow<T>(row: T | undefined, tableName: string): T {
  if (!row) {
    throw new Error(`Expected ${tableName} row to exist`);
  }

  return row;
}
