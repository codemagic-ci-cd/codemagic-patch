import type { ReleaseShowCommand } from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord } from "../output";
import { readPath, type ObjectField } from "../resultView";
import { resolveReleaseId } from "./resolveNames";
import { buildApiUrl, type CommandDeps } from "./shared";

export async function executeReleaseShow(
  command: ReleaseShowCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const releaseId = await resolveReleaseId(
    command.release,
    command.serverUrl,
    command.token,
    deps,
  );

  return authenticatedRequest(deps, {
    init: {
      method: "GET",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/releases/${encodeURIComponent(releaseId)}`,
    ),
  });
}

/**
 * The rows the dashboard's release page shows, under its names. Paths are the
 * server wire format (toReleaseWire, toReleaseJobWire), snake_case throughout.
 * Whatever is not named here still prints, under its raw path.
 */
export const RELEASE_SHOW_FIELDS: readonly ObjectField[] = [
  ["Label", "release.release_label"],
  ["Status", "release.status"],
  ["Target version", "release.target_binary_version"],
  ["Rollout", "release.rollout_percentage"],
  ["Phased rollout", "release.phased_rollout.state"],
  ["Blockers", "release.phased_rollout.blockers"],
  ["Next percentage", "release.phased_rollout.next_percentage"],
  ["Earliest step", "release.phased_rollout.next_step_earliest_at"],
  ["Mandatory", "release.is_mandatory"],
  ["Release ID", "release.id"],
  ["Notes", "release.release_notes"],
  ["Package hash", "release.target_package_hash"],
  ["Fingerprint", "release.fingerprint"],
  ["Fingerprint engine", "release.fingerprint_engine"],
  {
    cell: (record) => {
      const targets = record.targets;
      if (!Array.isArray(targets)) {
        return undefined;
      }
      if (targets.length === 0) {
        return "none";
      }
      return targets
        .filter((entry): entry is Record<string, unknown> => isRecord(entry))
        .map((target) => {
          const version =
            typeof target.binary_version === "string"
              ? target.binary_version
              : "-";
          const source =
            typeof target.resolution_source === "string"
              ? target.resolution_source
              : null;
          const delivered =
            target.delivered === true
              ? "delivered"
              : target.delivered === false
                ? "not delivered"
                : null;
          const storedSource =
            typeof target.stored_source === "string"
              ? target.stored_source
              : null;
          const matchLabel =
            target.stored_fingerprint_matches === true
              ? storedSource !== null
                ? `fingerprint matches ${storedSource}`
                : "fingerprint matches"
              : target.stored_fingerprint_matches === false
                ? storedSource !== null
                  ? `fingerprint differs from ${storedSource}`
                  : "fingerprint differs"
                : "no stored fingerprint";
          const details = [source, delivered, matchLabel].filter(
            (part): part is string => part !== null,
          );
          return `${version} (${details.join(", ")})`;
        })
        .join("; ");
    },
    label: "Targets",
    reads: ["targets"],
  },
  {
    cell: (record) => {
      const signature = readPath(record, "release.signature");

      if (signature === undefined) {
        return undefined;
      }

      if (typeof signature !== "string" || signature.length === 0) {
        return "no";
      }

      const algorithm = readPath(record, "release.signature_hash_algorithm");
      return typeof algorithm === "string" ? `yes (${algorithm})` : "yes";
    },
    label: "Signed",
    reads: ["release.signature", "release.signature_hash_algorithm"],
  },
  ["Rollback of", "release.rollback_of"],
  {
    cell: (record) => {
      const at = readPath(record, "release.auto_disabled_at");
      const rate = readPath(record, "release.auto_disabled_rate");
      const reports = readPath(record, "release.auto_disabled_reports");

      if (typeof at !== "string") {
        return undefined;
      }

      return typeof rate === "number" && typeof reports === "number"
        ? `${at}, ${Math.round(rate * 1000) / 10}% crash-rollback rate over ${reports} reports`
        : at;
    },
    label: "Auto-disabled",
    reads: [
      "release.auto_disabled_at",
      "release.auto_disabled_rate",
      "release.auto_disabled_reports",
    ],
  },
  failureField("Failure", "release"),
  {
    cell: (record) => {
      const createdAt = readPath(record, "release.created_at");
      const createdBy = readPath(record, "release.created_by");

      if (typeof createdAt !== "string") {
        return undefined;
      }

      return typeof createdBy === "string"
        ? `${createdAt} by ${createdBy}`
        : createdAt;
    },
    label: "Created",
    reads: ["release.created_at", "release.created_by"],
  },
  ["Updated", "release.updated_at"],
  {
    cell: (record) => {
      const job = readPath(record, "job");

      if (!isRecord(job) || typeof job.status !== "string") {
        return undefined;
      }

      return [
        job.status,
        `attempt ${String(job.attempt_count ?? "-")}/${String(job.max_total_attempts ?? "-")}`,
        ...(typeof job.trigger_type === "string" ? [job.trigger_type] : []),
      ].join(" · ");
    },
    label: "Job",
    reads: [
      "job.status",
      "job.attempt_count",
      "job.max_total_attempts",
      "job.trigger_type",
    ],
  },
  failureField("Job failure", "job"),
  ["Job queued", "job.created_at"],
  ["Job updated", "job.updated_at"],
];

/**
 * Nulls that mean "nothing happened", not "not recorded": a release that is no
 * rollback, was not disabled automatically, did not fail, or has no job. `job` is listed itself because a null
 * job flattens to the path `job`, not to its fields.
 */
export const RELEASE_SHOW_OMIT_NULL_PATHS: readonly string[] = [
  "release.fingerprint_engine",
  "release.rollback_of",
  "release.auto_disabled_at",
  "release.auto_disabled_rate",
  "release.auto_disabled_reports",
  "release.failure_stage",
  "release.failure_reason",
  "job",
  "job.failure_stage",
  "job.failure_reason",
];

/** `<stage>: <reason>`, or whichever of the two the server recorded. */
function failureField(label: string, owner: "job" | "release"): ObjectField {
  const reads = [`${owner}.failure_stage`, `${owner}.failure_reason`];

  return {
    cell: (record) => {
      const parts = reads
        .map((path) => readPath(record, path))
        .filter((part): part is string => typeof part === "string" && part.length > 0);

      return parts.length === 0 ? undefined : parts.join(": ");
    },
    label,
    reads,
  };
}
