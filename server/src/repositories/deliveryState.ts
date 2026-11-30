import type {
  BinaryVersionFingerprintSource,
  DeploymentId,
  ReleaseId,
  ReleaseTarget,
} from "../domain";
import type { BinaryVersionRegistryEntry } from "../worker/types";
import { mapReleaseTargetRow, type ReleaseTargetRow } from "./rowMappers";

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

/**
 * The reads that decide which release a binary version receives. The worker,
 * the binary-version routes and the release read all go through these, so
 * they cannot disagree about what "the latest active targets" are.
 */

/** Latest active generation of every published release's targets in a deployment. */
export async function loadActiveTargetsByBinaryVersion(
  client: Queryable,
  deploymentId: DeploymentId | string,
): Promise<Map<string, ReleaseTarget[]>> {
  const result = await client.query<ReleaseTargetRow>(
    `
      WITH latest_active_generation AS (
        SELECT release_id, MAX(reconcile_generation) AS reconcile_generation
        FROM release_target
        WHERE status = 'active'
        GROUP BY release_id
      )
      SELECT rt.*
      FROM release_target rt
      JOIN latest_active_generation lag
        ON lag.release_id = rt.release_id
       AND lag.reconcile_generation = rt.reconcile_generation
      JOIN release r
        ON r.id = rt.release_id
      WHERE rt.status = 'active'
        AND r.deployment_id = $1
        AND r.status = 'published'
      ORDER BY rt.binary_version ASC, r.created_at DESC, rt.id ASC
    `,
    [deploymentId],
  );

  return groupTargetsByBinaryVersion(result.rows.map(mapReleaseTargetRow));
}

/** One release's latest active generation of targets. */
export async function loadLatestActiveTargets(
  client: Queryable,
  releaseId: ReleaseId | string,
): Promise<ReleaseTarget[]> {
  const result = await client.query<ReleaseTargetRow>(
    `
      WITH latest_active_generation AS (
        SELECT MAX(reconcile_generation) AS reconcile_generation
        FROM release_target
        WHERE release_id = $1
          AND status = 'active'
      )
      SELECT rt.*
      FROM release_target rt
      CROSS JOIN latest_active_generation lag
      WHERE rt.release_id = $1
        AND rt.status = 'active'
        AND rt.reconcile_generation = lag.reconcile_generation
      ORDER BY rt.binary_version ASC, rt.id ASC
    `,
    [releaseId],
  );

  return result.rows.map(mapReleaseTargetRow);
}

export async function loadBinaryVersionRegistry(
  client: Queryable,
  deploymentId: DeploymentId | string,
): Promise<Map<string, BinaryVersionRegistryEntry>> {
  const result = await client.query<{
    binary_version: string;
    build_time: Date | null;
    embedded_bundle_id: string | null;
    embedded_package_hash: string | null;
    engine: string | null;
    expansion_floor: Date | null;
    fingerprint: string | null;
    source: BinaryVersionFingerprintSource;
  }>(
    `
      SELECT
        binary_version,
        fingerprint,
        source,
        expansion_floor,
        engine,
        build_time,
        embedded_package_hash,
        embedded_bundle_id
      FROM binary_version_fingerprint
      WHERE deployment_id = $1
      ORDER BY binary_version ASC
    `,
    [deploymentId],
  );

  return new Map(
    result.rows.map((row) => [
      row.binary_version,
      {
        binaryVersion: row.binary_version,
        buildTime: row.build_time,
        embeddedBundleId: row.embedded_bundle_id,
        embeddedPackageHash: row.embedded_package_hash,
        engine: row.engine,
        expansionFloor: row.expansion_floor,
        fingerprint: row.fingerprint,
        source: row.source,
      },
    ]),
  );
}

export function groupTargetsByBinaryVersion(
  targets: ReleaseTarget[],
): Map<string, ReleaseTarget[]> {
  const grouped = new Map<string, ReleaseTarget[]>();

  for (const target of targets) {
    const versionTargets = grouped.get(target.binaryVersion) ?? [];
    versionTargets.push(target);
    grouped.set(target.binaryVersion, versionTargets);
  }

  return grouped;
}
