import type { Release, ReleaseMetrics } from "../domain/types";
import type {
  AppDeploymentsListRouteHandler,
  ReleaseListRouteHandler,
  TeamAppsListRouteHandler,
} from "../app/types";
import { successRate } from "../app/releaseMetricsSummary";

/** How far back a latest release still belongs in the digest. */
export const RELEASE_WINDOW_MS = 48 * 60 * 60 * 1000;

export interface DeploymentSnapshot {
  appName: string;
  deploymentName: string;
  release: {
    applied: number;
    createdAt: string;
    failed: number;
    label: string;
    rolloutPercentage: number;
    status: string;
    successRate: number | null;
  } | null;
}

export interface SlackDigestHandlers {
  appDeploymentsListHandler: AppDeploymentsListRouteHandler;
  releaseListHandler: ReleaseListRouteHandler;
  teamAppsListHandler: TeamAppsListRouteHandler;
}

export function snapshotFromLatestRelease(
  appName: string,
  deploymentName: string,
  release: Release | undefined,
  metrics: ReleaseMetrics | undefined,
): DeploymentSnapshot {
  if (release === undefined) {
    return { appName, deploymentName, release: null };
  }
  const applied = metrics?.success ?? 0;
  const failed = metrics?.failed ?? 0;
  return {
    appName,
    deploymentName,
    release: {
      applied,
      createdAt: release.createdAt.toISOString(),
      failed,
      label: release.releaseLabel,
      rolloutPercentage: release.rolloutPercentage,
      status: release.status,
      successRate: successRate({ failed, success: applied }),
    },
  };
}

export async function digestFromHandlers(
  handlers: SlackDigestHandlers,
  teamId: string,
  now: Date,
): Promise<string> {
  const appsResult = await handlers.teamAppsListHandler(teamId);
  if (appsResult.outcome !== "found") {
    return formatDigest([], now);
  }
  const perApp = await Promise.all(
    appsResult.apps.map(async (app) => {
      const deploymentsResult = await handlers.appDeploymentsListHandler(app.id);
      if (deploymentsResult.outcome !== "found") {
        return [] as DeploymentSnapshot[];
      }
      return Promise.all(
        deploymentsResult.deployments.map(async (deployment) => {
          const list = await handlers.releaseListHandler({
            binaryVersion: null,
            deploymentId: deployment.id,
            includeMetrics: true,
            limit: 1,
            offset: 0,
          });
          if (list.outcome !== "found") {
            return snapshotFromLatestRelease(app.name, deployment.name, undefined, undefined);
          }
          const row = list.releases[0];
          return snapshotFromLatestRelease(
            app.name,
            deployment.name,
            row?.release,
            row?.metrics,
          );
        }),
      );
    }),
  );
  return formatDigest(perApp.flat(), now);
}

export function formatDigest(
  deployments: readonly DeploymentSnapshot[],
  now: Date,
): string {
  const cutoff = now.getTime() - RELEASE_WINDOW_MS;
  const recent = deployments.filter((deployment) => {
    const createdAt = deployment.release?.createdAt;
    if (createdAt === undefined) {
      return false;
    }
    const created = Date.parse(createdAt);
    return Number.isFinite(created) && created >= cutoff;
  });
  const quiet = deployments.length - recent.length;
  if (recent.length === 0) {
    return "No releases in the last 48 hours.";
  }
  const lines = [...recent]
    .sort((left, right) => {
      const rank = rankOf(left) - rankOf(right);
      if (rank !== 0) {
        return rank;
      }
      return (
        Date.parse(right.release!.createdAt) - Date.parse(left.release!.createdAt)
      );
    })
    .map(formatLine);
  const footer =
    quiet === 0
      ? ""
      : `\n${quiet} ${quiet === 1 ? "deployment had" : "deployments had"} no release in this window.`;
  return `*Latest release in the last 48 hours*\n${lines.join("\n")}${footer}`;
}

function rankOf(deployment: DeploymentSnapshot): number {
  const release = deployment.release;
  if (release === null) {
    return 2;
  }
  if (release.rolloutPercentage < 100) {
    return 0;
  }
  if (release.failed > 0) {
    return 1;
  }
  return 2;
}

function formatLine(deployment: DeploymentSnapshot): string {
  const release = deployment.release!;
  const rollout =
    release.rolloutPercentage < 100
      ? `*${release.rolloutPercentage}%*`
      : `${release.rolloutPercentage}%`;
  const failed =
    release.failed > 0
      ? `*${formatCount(release.failed)}*`
      : formatCount(release.failed);
  const status =
    release.status === "published" ? "" : ` · ${escapeSlack(release.status)}`;
  // Slack mrkdwn collapses ordinary leading spaces; use en spaces before the
  // nested hollow bullet so it reads as an indented second row.
  const indent = "\u2002\u2002";
  return [
    `• *${escapeSlack(deployment.appName)}* / ${escapeSlack(deployment.deploymentName)} · ${escapeSlack(release.label)}${status}`,
    `${indent}\u25e6 rollout ${rollout} · applied ${formatCount(release.applied)} · failed ${failed}`,
  ].join("\n");
}

function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function escapeSlack(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
