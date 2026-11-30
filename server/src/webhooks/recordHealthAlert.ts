import type {
  TeamId,
  WebhookDeliveryId,
  WebhookEventId,
} from "../domain";
import {
  parseStoredAutoDisablePolicy,
  recheckAutoDisableDecision,
  type StoredAutoDisablePolicy,
} from "../app/autoDisablePolicy";
import { withTransaction, type DatabasePool } from "../db";
import {
  insertWebhookEvent,
  selectWebhookEndpointIdsForEvent,
} from "../repositories";
import {
  autoDisableJudgment,
  isNewestPublishedRelease,
  type AutoDisableEvaluation,
} from "../repositories/autoDisable";
import { findActiveDeploymentJob } from "../repositories/releaseRepository";
import { mapReleaseRow, type ReleaseRow } from "../repositories/rowMappers";
import { buildHealthAlertPayload } from "./payload";

export interface HealthAlertResult {
  /** The release got its once-only mark in this call. */
  marked: boolean;
  /** A `webhook_event` was inserted (some endpoint takes the type). */
  inserted: boolean;
}

const NOTHING: HealthAlertResult = { inserted: false, marked: false };

/**
 * Records `release.health_alert` once per release. Takes the deployment lock,
 * then the release row lock (the order `patchRelease` uses), and goes on only
 * while `recheckAutoDisableDecision` still says `alert`. The conditional mark
 * and the event insert share the transaction, so two API instances cannot
 * both send it.
 */
export async function recordAutoDisableHealthAlert(input: {
  createDeliveryId: () => string;
  createEventId: () => string;
  evaluation: AutoDisableEvaluation;
  pool: DatabasePool;
}): Promise<HealthAlertResult> {
  const { candidate } = input.evaluation;
  if (!input.evaluation.decision.alert) {
    return NOTHING;
  }

  return withTransaction(input.pool, async (client) => {
    // Owner and names are read under the lock: an app transfer since the
    // judgment moves the deployment to another team.
    const deployment = await client.query<{
      app_id: string;
      app_name: string;
      auto_disable: StoredAutoDisablePolicy;
      deployment_name: string;
      team_id: string;
      team_name: string;
    }>(
      `
        SELECT d.auto_disable, d.name AS deployment_name, d.team_id,
               a.id AS app_id, a.name AS app_name, t.name AS team_name
        FROM deployment d
        JOIN app a ON a.id = d.app_id
        JOIN team t ON t.id = d.team_id
        WHERE d.id = $1
        FOR UPDATE OF d
      `,
      [candidate.deploymentId],
    );
    const release = await client.query<ReleaseRow>(
      "SELECT * FROM release WHERE id = $1 FOR UPDATE",
      [candidate.releaseId],
    );
    const deploymentRow = deployment.rows[0];
    const releaseRow = release.rows[0];
    // A publish in flight may be about to supersede the release; checked
    // before the newest-release read, as in `patchRelease`.
    if (
      !deploymentRow ||
      !releaseRow ||
      (await findActiveDeploymentJob(client, candidate.deploymentId)) !== null
    ) {
      return NOTHING;
    }
    const decision = recheckAutoDisableDecision({
      isNewestPublished: await isNewestPublishedRelease(
        client,
        candidate.deploymentId,
        candidate.releaseId,
      ),
      judged: autoDisableJudgment(candidate),
      now: new Date(),
      policy: parseStoredAutoDisablePolicy(deploymentRow.auto_disable),
      release: mapReleaseRow(releaseRow),
    });
    if (!decision.alert) {
      return NOTHING;
    }

    const marked = await client.query<{ id: string }>(
      `
        UPDATE release
        SET auto_disable_alerted_at = now()
        WHERE id = $1 AND auto_disable_alerted_at IS NULL
        RETURNING id
      `,
      [candidate.releaseId],
    );
    if (marked.rows.length === 0) {
      return NOTHING;
    }

    const teamId = deploymentRow.team_id as TeamId;
    const endpointIds = await selectWebhookEndpointIdsForEvent(
      client,
      teamId,
      "release.health_alert",
    );
    if (endpointIds.length === 0) {
      return { inserted: false, marked: true };
    }

    const now = new Date();
    await insertWebhookEvent(client, {
      createDeliveryId: () => input.createDeliveryId() as WebhookDeliveryId,
      endpointIds,
      eventId: input.createEventId() as WebhookEventId,
      now,
      payload: buildHealthAlertPayload({
        app: { id: deploymentRow.app_id, name: deploymentRow.app_name },
        applied: decision.applied,
        deployment: {
          id: candidate.deploymentId,
          name: deploymentRow.deployment_name,
        },
        reports: decision.reports,
        failed: decision.failed,
        rate: decision.rate,
        release: {
          id: candidate.releaseId,
          releaseLabel: releaseRow.release_label,
        },
        team: { id: teamId, name: deploymentRow.team_name },
        timestamp: now,
      }),
      teamId,
      type: "release.health_alert",
    });
    return { inserted: true, marked: true };
  });
}
