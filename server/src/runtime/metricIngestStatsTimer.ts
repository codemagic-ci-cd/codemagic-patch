import type { WriteBatcherStats } from "../repositories/writeBatcher";
import type { RuntimeLogger } from "./logger";
import { createRecurringTask } from "./recurringTask";

export interface MetricIngestStatsTimer {
  start(): void;
  /**
   * Logs what is left of the current interval and stops. Terminal: a stopped
   * timer logs no more summaries, even after another `start()`.
   */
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

  const task = createRecurringTask({
    intervalMs,
    logger,
    name: "metric_ingest_stats",
    run: logSummary,
  });
  // The task does not log on stop; this wrapper does, for a timer that ran.
  let state: "new" | "started" | "stopped" = "new";

  return {
    start() {
      if (intervalMs <= 0 || state !== "new") {
        return;
      }

      state = "started";
      task.start();
    },

    stop() {
      const wasStarted = state === "started";
      state = "stopped";
      // A run is synchronous, so none is in flight to wait for.
      void task.stop();
      if (wasStarted) {
        logSummary();
      }
    },
  };
}
