import {
  evaluateAutoDisableDeployments,
  type AutoDisableEvaluation,
} from "../repositories/autoDisable";
import type { RuntimeLogger } from "./logger";

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

/** Default interval of the auto-disable check in `MODE=all` / `MODE=api`. */
export const AUTO_DISABLE_INTERVAL_MS = 5 * 60_000;

export interface AutoDisableTimer {
  start(): void;
  /**
   * Resolves once the run in progress, if any, has finished; it stops between
   * candidates. Terminal, like the other metric timers.
   */
  stop(): Promise<void>;
}

export interface AutoDisableTimerActions {
  /**
   * Disable a release that tripped. The patch re-checks the decision under the
   * deployment and release locks; returns whether it was disabled.
   */
  disableRelease(evaluation: AutoDisableEvaluation): Promise<boolean>;
  /** Record `release.health_alert`; returns whether an event was inserted. */
  emitHealthAlert(evaluation: AutoDisableEvaluation): Promise<boolean>;
}

/**
 * Judges the newest published release of every deployment with auto-disable
 * on, once on start and then every `intervalMs`. A run still going when the
 * next tick fires is left alone. `intervalMs <= 0` turns the timer off.
 * `readPool` serves the aggregate read.
 */
export function createAutoDisableTimer(options: {
  actions: AutoDisableTimerActions;
  intervalMs?: number;
  logger: RuntimeLogger;
  readPool: Queryable;
}): AutoDisableTimer {
  const intervalMs = options.intervalMs ?? AUTO_DISABLE_INTERVAL_MS;
  const { actions, logger, readPool } = options;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inflightRun: Promise<void> | null = null;
  let stopping = false;

  const runCheck = async (): Promise<void> => {
    const startedAt = Date.now();
    const evaluations = await evaluateAutoDisableDeployments(readPool);

    let disables = 0;
    let alerts = 0;
    let failures = 0;
    let uncovered = 0;

    for (const evaluation of evaluations) {
      // The rest is judged at the next run.
      if (stopping) {
        break;
      }
      const { candidate, decision } = evaluation;
      if (candidate.firstUncoveredDay !== null) {
        uncovered += 1;
        logger.warn(
          {
            deploymentId: candidate.deploymentId,
            event: "auto_disable.window_uncovered",
            firstUncoveredDay: candidate.firstUncoveredDay.toISOString().slice(0, 10),
            releaseId: candidate.releaseId,
          },
          "auto-disable skipped a release: a day it counts has no provisional metrics yet",
        );
        continue;
      }
      if (!decision.alert && !decision.disable) {
        continue;
      }

      const attempt = async (
        run: () => Promise<boolean>,
        onDone: () => void,
      ): Promise<void> => {
        try {
          if (await run()) {
            onDone();
          }
        } catch (error: unknown) {
          failures += 1;
          logger.error(
            {
              deploymentId: candidate.deploymentId,
              err: error,
              event: "auto_disable.candidate_failed",
              releaseId: candidate.releaseId,
            },
            "auto-disable could not act on a release; the next run retries",
          );
        }
      };

      // Emit the warning alert before disabling so an active disable job does
      // not suppress it when a release crosses both thresholds at once.
      if (decision.alert) {
        await attempt(
          () => actions.emitHealthAlert(evaluation),
          () => {
            alerts += 1;
            logger.info(
              {
                deploymentId: candidate.deploymentId,
                event: "auto_disable.health_alert",
                rate: decision.rate,
                releaseId: candidate.releaseId,
                reports: decision.reports,
              },
              "auto-disable recorded a health alert",
            );
          },
        );
      }

      if (decision.disable) {
        await attempt(
          () => actions.disableRelease(evaluation),
          () => {
            disables += 1;
            logger.info(
              {
                deploymentId: candidate.deploymentId,
                event: "auto_disable.disabled",
                rate: decision.rate,
                releaseId: candidate.releaseId,
                reports: decision.reports,
              },
              "auto-disable disabled a published release",
            );
          },
        );
      }
    }

    logger.info(
      {
        alerts,
        disables,
        durationMs: Date.now() - startedAt,
        evaluated: evaluations.length,
        event: "auto_disable.run",
        failures,
        uncovered,
      },
      "auto-disable check finished",
    );
  };

  const tick = (): void => {
    if (inflightRun || stopping) {
      return;
    }
    inflightRun = runCheck()
      .catch((error: unknown) => {
        logger.error(
          { err: error, event: "auto_disable.failed" },
          "auto-disable check failed; the next run retries",
        );
      })
      .finally(() => {
        inflightRun = null;
      });
  };

  return {
    start() {
      if (intervalMs <= 0 || timer || stopping) {
        return;
      }
      tick();
      timer = setInterval(tick, intervalMs);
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
