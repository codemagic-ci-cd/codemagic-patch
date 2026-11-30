import type { DatabasePool } from "../db";
import {
  refreshProvisionalMetricDays,
  type MetricProvisionalFailures,
} from "../repositories";
import type { RuntimeLogger } from "./logger";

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
  let timer: ReturnType<typeof setInterval> | undefined;
  let inflightRun: Promise<void> | null = null;
  let stopping = false;
  const failures: MetricProvisionalFailures = new Map();

  const runRefresh = (): void => {
    if (inflightRun || stopping) {
      return;
    }

    inflightRun = refreshProvisionalMetricDays(pool, {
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
      shouldStop: () => stopping,
    })
      .then(
        (result) => {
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
        (error: unknown) => {
          logger.error(
            { err: error, event: "metric_provisional.failed" },
            "provisional metric refresh failed; the next run retries",
          );
        },
      )
      .finally(() => {
        inflightRun = null;
      });
  };

  return {
    start() {
      if (intervalMs <= 0 || timer) {
        return;
      }

      runRefresh();
      timer = setInterval(runRefresh, intervalMs);
      timer.unref();
    },

    async stop() {
      stopping = true;
      clearInterval(timer);
      timer = undefined;
      await inflightRun;
    },
  };
}
