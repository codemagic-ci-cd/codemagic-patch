// Small pieces the webhook screens share.

import { clsx } from "clsx";

import { HttpProblemError } from "../../api/problem";
import { CHIP, CHIP_TONE } from "../../components/ui/chip";
import {
  STATUS_DOT_TONE,
  STATUS_LABEL,
  STATUS_LED,
  type StatusTone,
} from "../../components/ui/statusPill";
import type { WebhookDeliveryStatus, WebhookStatus } from "../../model/webhook";

/** The most specific text a failed request carries, for an inline error slot. */
export function problemMessage(error: unknown): string {
  if (error instanceof HttpProblemError) {
    return error.detail ?? error.title ?? "The request was rejected.";
  }
  return "The request failed. Check your connection and try again.";
}

/** Led + grey label, same visual contract as release StatusChip. */
export function StatusDotLabel({
  label,
  tone,
}: {
  label: string;
  tone: StatusTone;
}) {
  return (
    <span className={STATUS_LABEL}>
      <span className={clsx(STATUS_LED, STATUS_DOT_TONE[tone])} aria-hidden="true" />
      {label}
    </span>
  );
}

const DELIVERY_STATUS: Record<
  WebhookDeliveryStatus,
  { label: string; tone: StatusTone }
> = {
  failed: { label: "Failed", tone: "red" },
  pending: { label: "Pending", tone: "amber" },
  succeeded: { label: "Delivered", tone: "green" },
};

export function DeliveryStatusChip({
  overdue = false,
  status,
}: {
  overdue?: boolean;
  status: WebhookDeliveryStatus;
}) {
  if (overdue && status === "pending") {
    return <span className={`${CHIP} ${CHIP_TONE.red}`}>Overdue</span>;
  }
  const { label, tone } = DELIVERY_STATUS[status];
  return <StatusDotLabel label={label} tone={tone} />;
}

const WEBHOOK_STATUS: Record<WebhookStatus, { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "green" },
  disabled: { label: "Disabled", tone: "muted" },
};

export function WebhookStatusChip({ status }: { status: WebhookStatus }) {
  const { label, tone } = WEBHOOK_STATUS[status];
  return <StatusDotLabel label={label} tone={tone} />;
}
