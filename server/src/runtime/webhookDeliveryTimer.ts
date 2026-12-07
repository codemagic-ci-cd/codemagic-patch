import { WEBHOOK_CLAIM_BATCH_SIZE, type WebhookDeliverer } from "../webhooks/deliver";
import type { RuntimeLogger } from "./logger";
import { createRecurringTask } from "./recurringTask";

export const WEBHOOK_DELIVERY_INTERVAL_MS = 5_000;
export const WEBHOOK_EVENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const RETENTION_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export interface WebhookDeliveryTimer {
  /** Runs the loop now rather than at the next tick. Safe to call at any time. */
  poke(): void;
  start(): void;
  /** Resolves once the requests in flight have settled. Terminal. */
  stop(): Promise<void>;
}

/**
 * Drives webhook delivery (`server/specs/webhooks-tech-spec.md`, Delivery →
 * The delivery loop): a run on start, one every `intervalMs`, and one on
 * `poke()`. A run drains the queue batch by batch. A tick that arrives while a
 * run is still going is dropped; a poke is not: the run goes round once more,
 * since the poke may announce a delivery it had already looked past. The
 * retention sweep rides on the same loop, at most once an hour.
 * `intervalMs <= 0` disables the timer.
 */
export function createWebhookDeliveryTimer(options: {
  deleteExpiredEvents(before: Date): Promise<number>;
  deliverer: WebhookDeliverer;
  intervalMs?: number;
  logger: RuntimeLogger;
  now?: () => Date;
}): WebhookDeliveryTimer {
  const { deliverer, logger } = options;
  const now = options.now ?? (() => new Date());
  let lastRetentionSweepAt = 0;

  return createRecurringTask({
    intervalMs: options.intervalMs ?? WEBHOOK_DELIVERY_INTERVAL_MS,
    logger,
    name: "webhook_delivery",
    onError(error) {
      logger.error(
        { err: error, event: "webhook.delivery_run_failed" },
        "webhook delivery run failed; the next run retries",
      );
    },
    async run(signal) {
      while (!signal.aborted && (await deliverer.runOnce()) >= WEBHOOK_CLAIM_BATCH_SIZE) {
        // A full batch means more may be due; go again without waiting.
      }

      const at = now().getTime();
      if (!signal.aborted && at - lastRetentionSweepAt >= RETENTION_SWEEP_INTERVAL_MS) {
        lastRetentionSweepAt = at;
        const deleted = await options.deleteExpiredEvents(new Date(at - WEBHOOK_EVENT_RETENTION_MS));
        if (deleted > 0) {
          logger.info(
            { deleted, event: "webhook.events_expired" },
            "deleted webhook events past retention",
          );
        }
      }
    },
    runOnStart: true,
  });
}
