// deployment monthly-active-devices — cli/src/commands/deploymentMonthlyActiveDevices.ts:
// the estimated active devices per UTC month behind the dashboard's Monthly active
// devices card, with the same endpoint, rows and coverage notes. Managed hosting only:
// the public server answers 501, and a server older than the route answers the
// framework's 404; both get one sentence. See cli-capacitor-tech-spec › Provenance.

import { monthlyActiveDevicesRows } from "@codemagic/patch-shared";

import { withRequiredServerRoute, withUnavailableFeatureMessage } from "../api";
import { authenticatedRequest } from "../authenticatedRequest";
import {
  CONNECTION_FLAGS,
  DEPLOYMENT_SELECTOR_FLAGS,
  DEPLOYMENT_USAGE,
  FORMAT_FLAG,
  readApiTarget,
  readDeploymentSelector,
  readValidatedInputs,
  type CommandDefinition,
} from "../command";
import { isRecord } from "../output";
import { resolveDeploymentId } from "../resolveNames";

const MONTHLY_ACTIVE_DEVICES_UNAVAILABLE =
  "This server does not publish monthly active devices (managed hosting only, or server too old).";

export const deploymentMonthlyActiveDevices: CommandDefinition = {
  flags: [...DEPLOYMENT_SELECTOR_FLAGS, ...CONNECTION_FLAGS, FORMAT_FLAG],
  notes: [
    "The dashboard's Monthly active devices card: the current UTC month and the eleven",
    "before it. A device counts while it runs an OTA package; devices on the embedded",
    "bundle are not counted, so this is not the licence's MAU. The server counts whole",
    "UTC days once a day; COVERAGE says when a month's count starts late or stops at",
    "data_through. A month with no entry after the oldest listed had no active devices",
    "and shows 0; --format json is the server's response as sent. Managed hosting only.",
  ],
  path: ["deployment", "monthly-active-devices"],
  run: async (values, deps) => {
    const { selector, target } = readValidatedInputs({
      selector: () => readDeploymentSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const deploymentId = await resolveDeploymentId(deps, target, selector);
    // The route's own deployment-not-found is a problem record and passes through.
    const result = await withRequiredServerRoute(
      withUnavailableFeatureMessage(
        authenticatedRequest(
          deps,
          target,
          `/v1/metrics/deployments/${encodeURIComponent(deploymentId)}/monthly-active-devices`,
          { method: "GET" },
        ),
        MONTHLY_ACTIVE_DEVICES_UNAVAILABLE,
      ),
      target.serverUrl,
      MONTHLY_ACTIVE_DEVICES_UNAVAILABLE,
      true,
    );
    const dataThrough = isRecord(result) && typeof result.data_through === "string" ? result.data_through : null;

    return {
      columns: [
        { header: "MONTH", path: "month" },
        { header: "ACTIVE DEVICES", path: "active_devices" },
        { header: "COVERAGE", path: "coverage" },
      ],
      empty:
        dataThrough === null
          ? "No monthly count yet: the server counts once a day, and has not counted yet."
          : "No active devices in the last 12 months.",
      ...(dataThrough === null
        ? {}
        : {
            footer: `Counted through ${dataThrough} (UTC). Estimates; devices on the embedded bundle are not counted.`,
          }),
      json: result,
      kind: "list",
      rows: monthlyActiveDevicesRows(result).map((row) => ({
        active_devices: row.activeDevices,
        coverage: row.coverage,
        month: row.month,
      })),
    };
  },
  summary: "Show a deployment's estimated active devices per UTC month (managed hosting)",
  usage: `${DEPLOYMENT_USAGE} [flags]`,
};
