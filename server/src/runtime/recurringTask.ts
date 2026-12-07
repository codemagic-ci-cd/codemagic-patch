import type { RuntimeLogger } from "./logger";

export interface RecurringTask {
  start(): void;
  /**
   * Aborts the run's signal, drops a queued rerun, and resolves once the run
   * in flight, if any, has settled. Never rejects. Terminal: a stopped task
   * does not run again, even after another `start()`. Safe to call before
   * `start()` and more than once.
   */
  stop(): Promise<void>;
  /**
   * Runs now rather than at the next tick; during a run, queues one more run
   * after it. Does nothing before `start()`, after `stop()`, or when the task
   * is disabled.
   */
  poke(): void;
}

export interface RecurringTaskOptions {
  /** Names the default failure event, `<name>.failed`. */
  name: string;
  /** `<= 0` disables the task: `start()` and `poke()` do nothing. */
  intervalMs: number;
  /** Read only when a run fails and no `onError` is given. */
  logger: RuntimeLogger;
  /** First run inside `start()`, before it returns. */
  runOnStart?: boolean;
  /** Delays the first run only; the interval still counts from `start()`. */
  initialDelayMs?: number;
  /** Replaces the default error log for a run that throws or rejects. */
  onError?(error: unknown): void;
  /** One run. The signal aborts on `stop()`; a long run checks it to stop early. */
  run(signal: AbortSignal): void | Promise<void>;
}

/**
 * Runs `run` every `intervalMs`, one run at a time, on `unref()`ed timers: a
 * recurring task never holds the process open.
 *
 * A tick that lands during a run is dropped, so a run slower than its interval
 * is not followed at once by another. A poke that lands during a run queues one
 * more, because it announces work the run may already have looked past. A
 * failed run goes to `onError` and the next tick retries.
 *
 * Locking across server instances is not handled here; each task keeps its own.
 */
export function createRecurringTask(options: RecurringTaskOptions): RecurringTask {
  const { initialDelayMs, intervalMs, name } = options;
  const onError =
    options.onError ??
    ((error: unknown) => {
      options.logger.error(
        { err: error, event: `${name}.failed` },
        `${name} failed; the next run retries`,
      );
    });
  const controller = new AbortController();
  let started = false;
  let initialTimer: ReturnType<typeof setTimeout> | undefined;
  let intervalTimer: ReturnType<typeof setInterval> | undefined;
  let inflightRun: Promise<void> | null = null;
  let runAgain = false;

  const settle = (): void => {
    inflightRun = null;
    if (runAgain) {
      runAgain = false;
      runNow();
    }
  };

  const runNow = (): void => {
    if (controller.signal.aborted) {
      return;
    }

    let result: void | Promise<void>;
    try {
      result = options.run(controller.signal);
    } catch (error: unknown) {
      onError(error);
      return;
    }
    // Settling and the queued rerun happen in a single step after the run.
    inflightRun = Promise.resolve(result).then(settle, (error: unknown) => {
      onError(error);
      settle();
    });
  };

  const tick = (): void => {
    if (!inflightRun) {
      runNow();
    }
  };

  return {
    start() {
      if (intervalMs <= 0 || started || controller.signal.aborted) {
        return;
      }

      started = true;
      if (options.runOnStart) {
        runNow();
      }
      if (initialDelayMs !== undefined) {
        initialTimer = setTimeout(tick, initialDelayMs);
        initialTimer.unref();
      }
      intervalTimer = setInterval(tick, intervalMs);
      intervalTimer.unref();
    },

    async stop() {
      controller.abort();
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
      await inflightRun;
    },

    poke() {
      if (!started || controller.signal.aborted) {
        return;
      }
      if (inflightRun) {
        runAgain = true;
        return;
      }

      runNow();
    },
  };
}
