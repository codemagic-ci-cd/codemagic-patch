// `cmpatch deployment monthly-active-devices`: the estimated active devices per
// UTC month behind the dashboard's Monthly active devices card, from
// `GET /v1/metrics/deployments/:deploymentId/monthly-active-devices`.

import { monthlyActiveDevicesRows } from "@codemagic/patch-shared";
import type { DeploymentMonthlyActiveDevicesCommand } from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord, renderTable, type Palette } from "../output";
import { resolveDeploymentId } from "./resolveNames";
import {
  buildApiUrl,
  withRequiredServerRoute,
  withUnavailableFeatureMessage,
  type CommandDeps,
} from "./shared";

export const MONTHLY_ACTIVE_DEVICES_UNAVAILABLE_MESSAGE =
  "This server does not publish monthly active devices (managed hosting only, or server too old).";

export async function executeDeploymentMonthlyActiveDevices(
  command: DeploymentMonthlyActiveDevicesCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const deploymentId = await resolveDeploymentId(
    command.deployment,
    command.serverUrl,
    command.token,
    deps,
  );

  // The public server answers 501; a server older than the route answers the
  // framework's own 404. The route's deployment-not-found is a problem record
  // and passes through.
  return withRequiredServerRoute(
    withUnavailableFeatureMessage(
      authenticatedRequest(deps, {
        init: { method: "GET" },
        serverUrl: command.serverUrl,
        token: command.token,
        url: buildApiUrl(
          command.serverUrl,
          `/v1/metrics/deployments/${encodeURIComponent(deploymentId)}/monthly-active-devices`,
        ),
      }),
      MONTHLY_ACTIVE_DEVICES_UNAVAILABLE_MESSAGE,
    ),
    MONTHLY_ACTIVE_DEVICES_UNAVAILABLE_MESSAGE,
    command.serverUrl,
    true,
  );
}

export function renderDeploymentMonthlyActiveDevicesTable(
  result: unknown,
  palette: Palette,
): string {
  const dataThrough =
    isRecord(result) && typeof result.data_through === "string"
      ? result.data_through
      : null;
  if (dataThrough === null) {
    return "No monthly count yet: the server counts once a day, and has not counted yet.\n";
  }

  const rows = monthlyActiveDevicesRows(result);
  const table =
    rows.length === 0
      ? "No active devices in the last 12 months.\n"
      : renderTable(
          ["MONTH", "ACTIVE_DEVICES", "COVERAGE"],
          rows.map((row) => [row.month, String(row.activeDevices), row.coverage ?? ""]),
        );
  return `${table}\n${palette.dim(`Counted through ${dataThrough} (UTC). Estimates; devices on the embedded bundle are not counted.`)}\n`;
}
