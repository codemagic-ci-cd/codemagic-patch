import type { DatabasePool } from "../db";
import {
  refreshProvisionalMetricDays,
  type MetricProvisionalFailures,
} from "../repositories";
import type { RuntimeLogger } from "./logger";
import { createRecurringTask } from "./recurringTask";

export interface MetricProvisionalTimer {
  start(): void;
  /**
   * Resolves once the unit in progress, if any, has committed; no further
   * unit starts. Terminal, like the fold timer's.
   */
  stop(): Promise<void>;
}

const SLOW_UNIT_MS = 1_000;

/**
 * Runs `refreshProvisionalMetricDays` once on start and then every
 * `intervalMs`. A run still going when the next tick fires is left alone. A
 * failed run is logged and the next tick retries; a failed unit backs off,
 * remembered in this process only. `intervalMs <= 0` disables refreshing.
 */
export function createMetricProvisionalTimer(options: {
  intervalMs: number;
  logger: RuntimeLogger;
  pool: DatabasePool;
}): MetricProvisionalTimer {
  const { intervalMs, logger, pool } = options;
  const failures: MetricProvisionalFailures = new Map();

  return createRecurringTask({
    intervalMs,
    logger,
    name: "metric_provisional",
    async run(signal) {
      const result = await refreshProvisionalMetricDays(pool, {
        failures,
        now: new Date(),
        onUnitFailed({ day, deploymentId, error, retryAt }) {
          logger.error(
            { day, deploymentId, err: error, event: "metric_provisional.unit_failed", retryAt },
            "provisional metric refresh of a deployment's day failed; not retried before retryAt",
          );
        },
        onUnitRefreshed(unit) {
          if (unit.durationMs > SLOW_UNIT_MS) {
            logger.info(
              { ...unit, event: "metric_provisional.unit_refreshed" },
              "refreshed a deployment's provisional daily metrics",
            );
          }
        },
        shouldStop: () => signal.aborted,
      });

      if (result.outcome === "watermark_behind") {
        logger.warn(
          {
            event: "metric_provisional.watermark_behind",
            foldedBefore: result.foldedBefore,
          },
          "metric fold watermark is unset or behind; provisional metrics are not refreshed",
        );
        return;
      }
      logger.info(
        {
          durationMs: result.durationMs,
          event: "metric_provisional.run",
          unitsBackingOff: result.unitsBackingOff,
          unitsFailed: result.unitsFailed,
          unitsLocked: result.unitsLocked,
          unitsRun: result.unitsRun,
        },
        "provisional metric refresh run finished",
      );
    },
    runOnStart: true,
  });
}
