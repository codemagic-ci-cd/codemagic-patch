import type { WriteBatcherStats } from "../repositories/writeBatcher";
import type { RuntimeLogger } from "./logger";

export interface MetricIngestStatsTimer {
  start(): void;
  /** Logs what is left of the current interval and stops. */
  stop(): void;
}

/**
 * Logs `metric_ingest.summary` every `intervalMs` in which ingest wrote or
 * refused something: how the shared writes were sized, how long they took,
 * how far the queue grew and what failed. An idle interval logs nothing.
 * `intervalMs <= 0` disables the log.
 */
export function createMetricIngestStatsTimer(options: {
  intervalMs: number;
  logger: RuntimeLogger;
  takeStats(): WriteBatcherStats;
}): MetricIngestStatsTimer {
  const { intervalMs, logger, takeStats } = options;
  let timer: ReturnType<typeof setInterval> | undefined;

  const logSummary = (): void => {
    const stats = takeStats();
    if (stats.writes === 0 && stats.refusedSubmissions === 0) {
      return;
    }

    logger.info(
      {
        ...stats,
        event: "metric_ingest.summary",
        maxWriteMs: Math.round(stats.maxWriteMs),
        writeMs: Math.round(stats.writeMs),
      },
      "metric ingest writes since the previous summary",
    );
  };

  return {
    start() {
      if (intervalMs <= 0 || timer) {
        return;
      }

      timer = setInterval(logSummary, intervalMs);
      timer.unref();
    },

    stop() {
      if (!timer) {
        return;
      }

      clearInterval(timer);
      timer = undefined;
      logSummary();
    },
  };
}
