// Team connectors screen: chat bots (CLI setup) and HTTP webhooks
// (server/specs/webhooks-tech-spec.md). Nav needs `webhook.manage` or
// `slack.manage`. Chat bots are always shown; the Slack connection is read only
// with `slack.manage`, and the webhooks section stays permissioned, so a
// deep-linked non-admin sees the Slack CLI tip without a request. A failed
// access read shows the error with a retry in the webhooks section.
// Create and rotate-secret end in the show-once secret dialog. Disable and
// enable are tier-1 confirms (reversible); delete and rotate-secret are tier-2
// type-to-confirm (the history, or the old secret, is gone for good).

import { useState } from "react";
import type { ReactNode } from "react";
import { useParams } from "react-router";

import { useSlackConnection } from "../api/hooks/slack";
import {
  useCreateWebhook,
  useDeleteWebhook,
  useRotateWebhookSecret,
  useTestWebhook,
  useUpdateWebhook,
  useWebhooks,
  type WebhookWithSecret,
} from "../api/hooks/webhooks";
import { ConfirmDialog } from "../components/overlay/ConfirmDialog";
import { SecretRevealModal } from "../components/overlay/SecretRevealModal";
import { useToast } from "../components/overlay/ToastProvider";
import { buttonVariants } from "../components/ui/Button";
import { CALLOUT, CALLOUT_TONE } from "../components/ui/callout";
import { CARD, CARD_HEAD, CARD_HEAD_RIGHT, CARD_PAD } from "../components/ui/card";
import { CHIP, CHIP_TONE } from "../components/ui/chip";
import { Copyable } from "../components/ui/Copyable";
import { DL, DL_DD, DL_DT } from "../components/ui/dl";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState } from "../components/ui/ErrorState";
import { PageHeader } from "../components/ui/PageHeader";
import { Skeleton } from "../components/ui/Skeleton";
import { TBL, TBL_TD, TBL_TH, TBL_TR, TBL_WRAP } from "../components/ui/table";
import { formatDateTime, formatRelativeTime } from "../model/format";
import {
  changedWebhookFields,
  describeDeliveryResult,
  describeWebhookEvents,
  summarizeOverdueWebhooks,
  type Webhook,
} from "../model/webhook";
import { useTeamRole } from "../rbac/useTeamRole";
import {
  DeliveryStatusChip,
  problemMessage,
  StatusDotLabel,
  WebhookStatusChip,
} from "./webhooks/shared";
import { WebhookDeliveriesModal } from "./webhooks/WebhookDeliveriesModal";
import { WebhookFormModal } from "./webhooks/WebhookFormModal";
import { WebhookRowMenu } from "./webhooks/WebhookRowMenu";

const PANEL = `${CARD} overflow-hidden`;
const SLACK_CARD = `${CARD} ${CARD_PAD}`;
/** Same content width as Profile. */
const PAGE = "mx-auto w-full max-w-[920px]";
const SECTION = "mb-8";
const SLACK_CONNECT_COMMAND = "cmpatch slack connect";
const ROTATE_CONFIRMATION = "rotate";
const TEST_RESULT_REFETCH_MS = 2500;

export function ConnectorsPage() {
  const { teamId } = useParams();
  const { isLoading, error, retry, can } = useTeamRole(teamId ?? "");

  if (teamId === undefined) {
    return null;
  }

  return (
    <div className={PAGE}>
      <PageHeader title="Connectors" />
      <section className={SECTION} aria-labelledby="connectors-chat-bots">
        <ChatBotsCard teamId={teamId} canReadSlack={!isLoading && can("slack.manage")} />
      </section>
      <section className={SECTION} aria-labelledby="connectors-webhooks">
        {isLoading ? (
          <div className={PANEL} role="status" aria-label="Loading webhooks">
            <div className={CARD_HEAD}>
              <h3 id="connectors-webhooks">Webhooks</h3>
            </div>
            <div className={CARD_PAD}>
              <Skeleton variant="line" />
              <Skeleton variant="line" />
            </div>
          </div>
        ) : error !== null ? (
          <div className={PANEL}>
            <div className={CARD_HEAD}>
              <h3 id="connectors-webhooks">Webhooks</h3>
            </div>
            <div className={CARD_PAD}>
              <ErrorState error={error} onRetry={retry} />
            </div>
          </div>
        ) : can("webhook.manage") ? (
          <WebhooksManager teamId={teamId} />
        ) : (
          <div className={PANEL}>
            <div className={CARD_HEAD}>
              <h3 id="connectors-webhooks">Webhooks</h3>
            </div>
            <div className={CARD_PAD}>
              <EmptyState
                icon={<WebhookIcon />}
                title="Webhooks are managed by team admins"
                description="Ask an admin or owner of this team to add or change a webhook."
              />
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function ChatBotsCard({ teamId, canReadSlack }: { teamId: string; canReadSlack: boolean }) {
  const slack = useSlackConnection(teamId, { enabled: canReadSlack });

  return (
    <div className={SLACK_CARD}>
      <div className="mb-5">
        <h2
          id="connectors-chat-bots"
          className="text-[18px] font-semibold tracking-[-.02em] text-fg"
        >
          Chat bots
        </h2>
      </div>
      <dl className={DL}>
        <dt className={`${DL_DT} flex items-center`}>Slack</dt>
        <dd className={DL_DD}>
          <Copyable value={SLACK_CONNECT_COMMAND} ariaLabel="Copy Slack connect command" />
          {canReadSlack ? <SlackConnectionStatus slack={slack} /> : null}
        </dd>
        <dt className={`${DL_DT} flex items-center`}>Discord</dt>
        <dd className={DL_DD}>
          <span className="text-[13px] text-fg-3">Coming soon</span>
        </dd>
      </dl>
    </div>
  );
}

/** An error outranks cached data: a failed refresh must not keep saying "Connected". */
function SlackConnectionStatus({ slack }: { slack: ReturnType<typeof useSlackConnection> }) {
  if (slack.isError) {
    return (
      <span className="ml-2 inline-flex items-center gap-2 text-[13px] text-fg-3" role="alert">
        Couldn&apos;t read the Slack connection.
        <button
          type="button"
          className={buttonVariants({ intent: "ghost", size: "sm" })}
          onClick={() => void slack.refetch()}
        >
          Retry
        </button>
      </span>
    );
  }
  if (slack.data === undefined) {
    return null;
  }
  return slack.data === null ? (
    <span className="ml-2 text-[13px] text-fg-3">Not connected</span>
  ) : (
    <span className="ml-2 inline-flex items-center gap-2">
      <StatusDotLabel label="Connected" tone="green" />
      <span className="font-mono text-[12px] text-fg-3">{slack.data.slackAppId}</span>
    </span>
  );
}

function WebhooksManager({ teamId }: { teamId: string }) {
  const toast = useToast();
  const webhooks = useWebhooks(teamId);
  const create = useCreateWebhook(teamId);
  const update = useUpdateWebhook(teamId);
  const remove = useDeleteWebhook(teamId);
  const rotate = useRotateWebhookSecret();
  const test = useTestWebhook(teamId);

  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<Webhook | null>(null);
  const [deliveriesOf, setDeliveriesOf] = useState<Webhook | null>(null);
  const [togglingStatus, setTogglingStatus] = useState<Webhook | null>(null);
  const [rotating, setRotating] = useState<Webhook | null>(null);
  const [deleting, setDeleting] = useState<Webhook | null>(null);
  /** Set right after create or rotate; owns the show-once dialog. */
  const [revealed, setRevealed] = useState<(WebhookWithSecret & { rotated: boolean }) | null>(
    null,
  );

  const handleTest = (webhook: Webhook) => {
    test.mutate(webhook.id, {
      onError: (error) => toast.error(problemMessage(error)),
      onSuccess: () => {
        toast.success("Test event queued", {
          description: "A ping is on its way. Open Deliveries to see the result.",
        });
        // The attempt usually settles within a second or two; read the list
        // once more so the row's latest delivery shows how it went.
        window.setTimeout(() => {
          void webhooks.refetch();
        }, TEST_RESULT_REFETCH_MS);
      },
    });
  };

  const addButton = (className: string) => (
    <button type="button" className={className} onClick={() => setCreateOpen(true)}>
      <PlusIcon /> Add webhook
    </button>
  );

  let body: ReactNode;
  if (webhooks.isPending) {
    body = (
      <div className={CARD_PAD} role="status" aria-label="Loading webhooks">
        <Skeleton variant="line" />
        <Skeleton variant="line" />
        <Skeleton variant="line" />
      </div>
    );
  } else if (webhooks.isError) {
    body = (
      <div className={CARD_PAD}>
        <ErrorState
          error={webhooks.error}
          onRetry={() => {
            void webhooks.refetch();
          }}
        />
      </div>
    );
  } else if (webhooks.data.length === 0) {
    body = (
      <div className={CARD_PAD}>
        <EmptyState
          icon={<WebhookIcon />}
          title="No webhooks yet"
          description="Add a URL for release events."
          action={addButton(buttonVariants({ intent: "primary" }))}
        />
      </div>
    );
  } else {
    body = (
      <div className={TBL_WRAP}>
        <table className={TBL}>
          <thead>
            <tr>
              <th className={TBL_TH}>URL</th>
              <th className={TBL_TH}>Events</th>
              <th className={TBL_TH}>Status</th>
              <th className={TBL_TH}>Last delivery</th>
              <th className={TBL_TH}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {webhooks.data.map((webhook) => (
              <tr key={webhook.id} className={TBL_TR}>
                <td className={`${TBL_TD} min-w-[200px]`}>
                  <span className="break-all font-mono text-[12.5px] font-semibold">
                    {webhook.url}
                  </span>
                  {webhook.description !== null ? (
                    <span className="block text-[13px] text-fg-3">{webhook.description}</span>
                  ) : null}
                </td>
                <td className={TBL_TD}>
                  <span className="text-[13px]">
                    {describeWebhookEvents(webhook.eventTypes)}
                  </span>
                </td>
                <td className={TBL_TD}>
                  <WebhookStatusChip status={webhook.status} />
                </td>
                <td className={TBL_TD}>
                  <LastDelivery webhook={webhook} />
                </td>
                <td className={`${TBL_TD} whitespace-nowrap text-right`}>
                  <RowButton
                    onClick={() => handleTest(webhook)}
                    disabled={test.isPending || webhook.status !== "active"}
                  >
                    Send test
                  </RowButton>
                  <RowButton onClick={() => setDeliveriesOf(webhook)}>Deliveries</RowButton>
                  <WebhookRowMenu
                    webhook={webhook}
                    onEdit={() => setEditing(webhook)}
                    onToggleStatus={() => setTogglingStatus(webhook)}
                    onRotateSecret={() => setRotating(webhook)}
                    onDelete={() => setDeleting(webhook)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <>
      {webhooks.isSuccess ? <OverdueBanner webhooks={webhooks.data} /> : null}
      <div className={PANEL}>
        <div className={CARD_HEAD}>
          <h3 id="connectors-webhooks">Webhooks</h3>
          {webhooks.isSuccess ? (
            <span className={`${CHIP} ${CHIP_TONE.neutral} ml-1`}>{webhooks.data.length}</span>
          ) : null}
          <div className={CARD_HEAD_RIGHT}>
            {addButton(buttonVariants({ intent: "ghost", size: "sm" }))}
          </div>
        </div>
        {body}
      </div>

      {/* Conditional mounts reset each dialog's own state on every open. */}
      {createOpen ? (
        <WebhookFormModal
          error={create.error}
          pending={create.isPending}
          onClose={() => {
            setCreateOpen(false);
            create.reset();
          }}
          onSubmit={(values) =>
            create.mutate(values, {
              onSuccess: (created) => {
                setCreateOpen(false);
                setRevealed({ ...created, rotated: false });
              },
            })
          }
        />
      ) : null}

      {editing !== null ? (
        <WebhookFormModal
          initial={editing}
          error={update.error}
          pending={update.isPending}
          onClose={() => {
            setEditing(null);
            update.reset();
          }}
          onSubmit={(values) => {
            const changes = changedWebhookFields(editing, values);
            if (Object.keys(changes).length === 0) {
              setEditing(null);
              return;
            }
            update.mutate(
              { ...changes, webhookId: editing.id },
              {
                onSuccess: () => {
                  setEditing(null);
                  toast.success("Webhook updated");
                },
              },
            );
          }}
        />
      ) : null}

      {deliveriesOf !== null ? (
        <WebhookDeliveriesModal
          teamId={teamId}
          webhook={deliveriesOf}
          onClose={() => setDeliveriesOf(null)}
        />
      ) : null}

      {revealed !== null ? (
        <SecretRevealModal
          title={revealed.rotated ? "Copy the new signing secret" : "Copy the signing secret"}
          description="This is the only time the secret is shown."
          secretName="signing secret"
          value={revealed.secret}
          warning={
            <>
              <b>Store this secret now.</b> Your receiver uses it to verify the{" "}
              <code>webhook-signature</code> header. Once you close this dialog it cannot be
              shown again; you would have to rotate it.
            </>
          }
          acknowledgement="I've saved it. This secret won't be shown again."
          doneLabel="I've copied it. Done."
          onDone={() => {
            setRevealed(null);
            // The mutation result still holds the secret while this page
            // observes it; drop it with the dialog.
            create.reset();
            rotate.reset();
          }}
        />
      ) : null}

      <ConfirmDialog
        open={togglingStatus !== null}
        variant="summary"
        title={togglingStatus?.status === "active" ? "Disable webhook" : "Enable webhook"}
        description={
          togglingStatus?.status === "active"
            ? "No events are sent while it is disabled. Deliveries that are still waiting to retry are marked failed."
            : "Events recorded from now on are sent again. Events from while it was disabled are not."
        }
        confirmLabel={togglingStatus?.status === "active" ? "Disable" : "Enable"}
        summary={[
          { label: "URL", value: togglingStatus?.url ?? "" },
          {
            label: "Status",
            value: togglingStatus?.status === "active" ? "Active → Disabled" : "Disabled → Active",
          },
        ]}
        busy={update.isPending}
        error={update.isError ? problemMessage(update.error) : undefined}
        onCancel={() => {
          setTogglingStatus(null);
          update.reset();
        }}
        onConfirm={() => {
          if (togglingStatus === null) {
            return;
          }
          update.mutate(
            {
              status: togglingStatus.status === "active" ? "disabled" : "active",
              webhookId: togglingStatus.id,
            },
            {
              onSuccess: (updated) => {
                setTogglingStatus(null);
                toast.success(
                  updated.status === "active" ? "Webhook enabled" : "Webhook disabled",
                );
              },
            },
          );
        }}
      />

      <ConfirmDialog
        open={rotating !== null}
        variant="typeToConfirm"
        confirmationText={ROTATE_CONFIRMATION}
        title="Rotate signing secret"
        description={rotating?.url}
        confirmLabel="Rotate secret"
        busy={rotate.isPending}
        error={rotate.isError ? problemMessage(rotate.error) : undefined}
        onCancel={() => {
          setRotating(null);
          rotate.reset();
        }}
        onConfirm={() => {
          if (rotating === null) {
            return;
          }
          rotate.mutate(rotating.id, {
            onSuccess: (rotated) => {
              setRotating(null);
              setRevealed({ ...rotated, rotated: true });
            },
          });
        }}
      >
        <div className={`${CALLOUT} ${CALLOUT_TONE.danger} mb-3.5`}>
          <div>
            The current secret <b>stops verifying at once</b>, for retries of earlier events
            too. Update your receiver with the new secret right after this.
          </div>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={deleting !== null}
        variant="typeToConfirm"
        confirmationText="delete"
        title="Delete webhook"
        description={deleting?.url}
        confirmLabel="Delete webhook"
        busy={remove.isPending}
        error={remove.isError ? problemMessage(remove.error) : undefined}
        onCancel={() => {
          setDeleting(null);
          remove.reset();
        }}
        onConfirm={() => {
          if (deleting === null) {
            return;
          }
          remove.mutate(deleting.id, {
            onSuccess: () => {
              setDeleting(null);
              toast.success("Webhook deleted");
            },
          });
        }}
      >
        <div className={`${CALLOUT} ${CALLOUT_TONE.danger} mb-3.5`}>
          <div>
            Events stop going to this URL and its <b>delivery history is deleted</b>. To pause
            it and keep the history, disable it instead.
          </div>
        </div>
      </ConfirmDialog>
    </>
  );
}

function OverdueBanner({ webhooks }: { webhooks: readonly Webhook[] }) {
  const summary = summarizeOverdueWebhooks(webhooks);
  if (summary.totalCount === 0) {
    return null;
  }

  const deliveries = summary.totalCount === 1 ? "1 delivery" : `${summary.totalCount} deliveries`;
  const endpoints = summary.endpointCount === 1 ? "1 webhook" : `${summary.endpointCount} webhooks`;
  return (
    <div className={`${CALLOUT} ${CALLOUT_TONE.warn} mb-3.5`} role="alert">
      <div>
        <b>
          {deliveries} across {endpoints} waiting past due with 0 attempts
        </b>
        {summary.oldestDueAt !== null ? (
          <>
            {" "}
            (oldest due{" "}
            <span title={formatDateTime(summary.oldestDueAt)}>
              {formatRelativeTime(summary.oldestDueAt)}
            </span>
            )
          </>
        ) : null}
        . Open Deliveries to inspect pending events; on a self-hosted server, check that a worker is
        running and review the server logs if deliveries are not moving.
      </div>
    </div>
  );
}

function LastDelivery({ webhook }: { webhook: Webhook }) {
  const last = webhook.lastDelivery;
  const overdue = webhook.overdueDeliveries;
  if (last === null && overdue.count === 0) {
    return <span className="text-[13px] text-fg-3">Nothing sent yet</span>;
  }

  if (overdue.count > 0 && (last === null || (last.status === "pending" && last.attemptCount === 0))) {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <DeliveryStatusChip overdue status="pending" />
        <span
          className="text-[13px] text-fg-3"
          title={overdue.oldestDueAt !== null ? `Oldest due ${formatDateTime(overdue.oldestDueAt)}` : undefined}
        >
          {overdue.count === 1 ? "1 waiting · 0 attempts" : `${overdue.count} waiting · 0 attempts`}
          {overdue.oldestDueAt !== null ? ` · since ${formatRelativeTime(overdue.oldestDueAt)}` : ""}
        </span>
      </span>
    );
  }

  const result = last !== null ? describeDeliveryResult(last) : null;
  return (
    <span className="flex flex-wrap items-center gap-2">
      {last !== null ? (
        <>
          <DeliveryStatusChip status={last.status} />
          <span className="text-[13px] text-fg-3">
            {[result, last.lastAttemptAt === null ? null : formatRelativeTime(last.lastAttemptAt)]
              .filter((part) => part !== null)
              .join(" · ")}
          </span>
        </>
      ) : null}
      {overdue.count > 0 ? (
        <span
          className={`${CHIP} ${CHIP_TONE.red}`}
          title={overdue.oldestDueAt !== null ? `Oldest due ${formatDateTime(overdue.oldestDueAt)}` : undefined}
        >
          {overdue.count} overdue (0 attempts)
        </span>
      ) : null}
    </span>
  );
}

function RowButton({
  children,
  disabled,
  onClick,
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <>
      <button
        type="button"
        className={buttonVariants({ intent: "subtle", size: "sm" })}
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </button>{" "}
    </>
  );
}

function PlusIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function WebhookIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" />
      <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" />
      <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" />
    </svg>
  );
}
