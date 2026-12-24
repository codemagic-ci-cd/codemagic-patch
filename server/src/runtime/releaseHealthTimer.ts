import {
  phasedDecision,
  evaluateAutoDisableDeployments,
  type AutoDisableEvaluation,
} from "../repositories/autoDisable";
import type { RuntimeLogger } from "./logger";
import { createRecurringTask } from "./recurringTask";

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

/** Default interval of the release health check in `MODE=all` / `MODE=api`. */
export const RELEASE_HEALTH_INTERVAL_MS = 5 * 60_000;

export interface ReleaseHealthTimer {
  start(): void;
  /**
   * Resolves once the run in progress, if any, has finished; it stops between
   * candidates. Terminal, like the other metric timers.
   */
  stop(): Promise<void>;
}

export interface ReleaseHealthTimerActions {
  advanceRelease?(
    evaluation: AutoDisableEvaluation,
    percentage: number,
  ): Promise<boolean>;
  /**
   * Disable a release that tripped. The patch re-checks the decision under the
   * deployment and release locks; returns whether it was disabled.
   */
  disableRelease(evaluation: AutoDisableEvaluation): Promise<boolean>;
  /** Record `release.health_alert`; returns whether an event was inserted. */
  emitHealthAlert(evaluation: AutoDisableEvaluation): Promise<boolean>;
}

/**
 * Judges the releases each binary version receives, in every deployment with
 * either policy on, once on start and then every `intervalMs`. A run still going when the
 * next tick fires is left alone. `intervalMs <= 0` turns the timer off.
 * `readPool` serves the aggregate read.
 */
export function createReleaseHealthTimer(options: {
  actions: ReleaseHealthTimerActions;
  intervalMs?: number;
  logger: RuntimeLogger;
  readPool: Queryable;
}): ReleaseHealthTimer {
  const intervalMs = options.intervalMs ?? RELEASE_HEALTH_INTERVAL_MS;
  const { actions, logger, readPool } = options;

  const runCheck = async (signal: AbortSignal): Promise<void> => {
    const startedAt = Date.now();
    const evaluations = await evaluateAutoDisableDeployments(readPool);

    let advances = 0;
    let disables = 0;
    let alerts = 0;
    let failures = 0;
    let uncovered = 0;

    const judged: AutoDisableEvaluation[] = [];
    for (const evaluation of evaluations) {
      const { candidate } = evaluation;
      if (candidate.firstUncoveredDay === null) {
        judged.push(evaluation);
        continue;
      }
      uncovered += 1;
      logger.warn(
        {
          deploymentId: candidate.deploymentId,
          event: "auto_disable.window_uncovered",
          firstUncoveredDay: candidate.firstUncoveredDay
            .toISOString()
            .slice(0, 10),
          releaseId: candidate.releaseId,
        },
        "auto-disable skipped a release: a day it counts has no usable provisional metrics yet",
      );
    }

    const attempt = async (
      { candidate }: AutoDisableEvaluation,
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
          "release health evaluator could not act on a release; the next run retries",
        );
      }
    };

    // A deployment runs one release job at a time, and an alert is not
    // recorded while one is active. So every alert goes first, then the
    // disables, and a rollout step last, where it cannot take the job slot of
    // a disable. The rest is judged at the next run.
    for (const evaluation of judged) {
      if (signal.aborted) {
        break;
      }
      const { candidate, decision } = evaluation;
      if (decision.alert) {
        await attempt(
          evaluation,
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
    }

    for (const evaluation of judged) {
      if (signal.aborted) {
        break;
      }
      const { candidate, decision } = evaluation;
      if (decision.disable) {
        await attempt(
          evaluation,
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

    const advance = actions.advanceRelease;
    for (const evaluation of advance ? judged : []) {
      if (signal.aborted) {
        break;
      }
      const { candidate, decision } = evaluation;
      if (decision.alert || decision.disable || !candidate.phasedPolicy.enabled) {
        continue;
      }
      const step = phasedDecision(candidate, new Date());
      const next = step.next_percentage;
      if (step.state === "waiting" && !step.blockers.length && next !== null) {
        await attempt(
          evaluation,
          () => advance!(evaluation, next),
          () => {
            advances += 1;
          },
        );
      }
    }

    logger.info(
      {
        advances,
        alerts,
        disables,
        durationMs: Date.now() - startedAt,
        evaluated: evaluations.length,
        event: "release_health.run",
        failures,
        uncovered,
      },
      "release health check finished",
    );
  };

  return createRecurringTask({
    intervalMs,
    logger,
    name: "release_health",
    run: runCheck,
    runOnStart: true,
  });
}
