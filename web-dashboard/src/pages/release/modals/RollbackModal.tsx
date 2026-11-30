import { useId, useState } from "react";
import type { FormEvent, ReactNode } from "react";

import {
  RELEASE_LIST_PAGE_SIZE,
  useRollbackPreview,
  useRollbackDeployment,
} from "../../../api/hooks/releases";
import { HttpProblemError } from "../../../api/problem";
import { Modal } from "../../../components/overlay/Modal";
import { useToast } from "../../../components/overlay/ToastProvider";
import { Skeleton } from "../../../components/ui/Skeleton";
import { buttonVariants } from "../../../components/ui/Button";
import { CALLOUT, CALLOUT_TONE } from "../../../components/ui/callout";
import {
  INPUT,
  INPUT_STATE,
  RADIO_CARD,
  RADIO_CARD_STATE,
  RC_DESC,
  RC_TITLE,
  SELECT_EXTRA,
} from "../../../components/ui/form";
import { SUMMARY, SUMMARY_KEY, SUMMARY_ROW, SUMMARY_VALUE } from "../../../components/ui/summary";

export interface RollbackModalProps {
  open: boolean;
  /** Deployment whose history is rolled back. */
  deploymentId: string;
  /** Display name for the title/toast (falls back to "deployment"). */
  deploymentName?: string;
  onClose: () => void;
}

export function RollbackModal({ open, deploymentId, deploymentName, onClose }: RollbackModalProps) {
  if (!open) {
    return null;
  }
  return (
    <RollbackModalContent
      deploymentId={deploymentId}
      deploymentName={deploymentName}
      onClose={onClose}
    />
  );
}

function RollbackModalContent({
  deploymentId,
  deploymentName,
  onClose,
}: {
  deploymentId: string;
  deploymentName?: string;
  onClose: () => void;
}) {
  const rollbackMutation = useRollbackDeployment();
  const toast = useToast();
  const radioName = useId();

  const [mode, setMode] = useState<"previous" | "label">("previous");
  const [chosenLabel, setChosenLabel] = useState("");

  const [offset, setOffset] = useState(0);
  const defaultQuery = useRollbackPreview(deploymentId, null, offset);
  const page = defaultQuery.data?.candidates;
  const options = page?.labels ?? [];
  const effectiveLabel = options.includes(chosenLabel) ? chosenLabel : "";
  if (page && chosenLabel && !effectiveLabel) setChosenLabel("");

  const labelQuery = useRollbackPreview(
    deploymentId,
    effectiveLabel,
    undefined,
    mode === "label" && effectiveLabel !== "",
  );
  const previewQuery = mode === "previous" ? defaultQuery : labelQuery;
  const preview = previewQuery.data;
  const target = preview?.target;
  const busy = rollbackMutation.isPending;
  const valid =
    !rollbackMutation.isError &&
    (mode === "previous" || effectiveLabel !== "") &&
    preview?.eligible &&
    target &&
    previewQuery.isSuccess &&
    previewQuery.fetchStatus === "idle" &&
    defaultQuery.isSuccess &&
    defaultQuery.fetchStatus === "idle";

  const changePage = (nextOffset: number) => {
    rollbackMutation.reset();
    setChosenLabel("");
    setOffset(nextOffset);
  };

  const submit = () => {
    if (busy || !valid) {
      return;
    }
    rollbackMutation.mutate(
      {
        deploymentId,
        expectedTargetReleaseId: target.id,
        ...(mode === "label" ? { targetReleaseLabel: effectiveLabel } : {}),
      },
      {
        onSuccess: (data) => {
          toast.success(`Rollback queued for ${deploymentName ?? "deployment"}`, {
            description: `${data.release.releaseLabel} created at 100% rollout — history refreshes as the job runs.`,
          });
          onClose();
        },
      },
    );
  };

  const requestClose = () => {
    if (!busy) {
      onClose();
    }
  };

  const refreshPreview = () => {
    void defaultQuery.refetch();
    if (mode === "label" && effectiveLabel) void labelQuery.refetch();
    rollbackMutation.reset();
  };

  let errorMessage: ReactNode = previewQuery.isError
    ? describeProblem(previewQuery.error)
    : (preview?.problem?.detail ?? preview?.problem?.title ?? null);
  if (rollbackMutation.isError) {
    errorMessage = describeProblem(rollbackMutation.error);
  }

  return (
    <Modal
      open
      onClose={requestClose}
      title={`Rollback ${deploymentName ?? "deployment"}`}
      description="Creates a new release at 100% from a prior label."
      footer={
        <>
          <button
            type="button"
            className={buttonVariants({ intent: "subtle" })}
            onClick={requestClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className={buttonVariants({ intent: "primary" })}
            onClick={submit}
            disabled={busy || !valid}
            aria-busy={busy || undefined}
          >
            {busy ? <span className="spinner sm" aria-hidden="true" /> : null}
            Roll back
          </button>
        </>
      }
    >
      <form
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          submit();
        }}
      >
        {defaultQuery.isPending ? (
          <div role="status" aria-label="Loading rollback preview">
            <Skeleton variant="line" />
            <Skeleton variant="line" />
          </div>
        ) : defaultQuery.isError ? (
          <div className={`${CALLOUT} ${CALLOUT_TONE.warn}`} role="alert">
            <AlertIcon />
            <div>
              Couldn't load the rollback preview.{" "}
              <button
                type="button"
                className={buttonVariants({ intent: "ghost", size: "sm" })}
                onClick={() => {
                  void defaultQuery.refetch();
                }}
              >
                Retry
              </button>
            </div>
          </div>
        ) : null}
        <label
          className={`${RADIO_CARD} ${mode === "previous" ? RADIO_CARD_STATE.sel : RADIO_CARD_STATE.idle}`}
        >
          <input
            type="radio"
            name={radioName}
            checked={mode === "previous"}
            disabled={busy}
            onChange={() => {
              rollbackMutation.reset();
              void defaultQuery.refetch();
              setMode("previous");
            }}
          />
          <div>
            <div className={RC_TITLE}>Previous release (default)</div>
            <div className={RC_DESC}>
              {defaultQuery.data?.target
                ? `${defaultQuery.data.target.release_label} — previous release for the same explicit binary version.`
                : "Previous release for the same explicit binary version."}
            </div>
          </div>
        </label>
        <label
          className={`${RADIO_CARD} ${mode === "label" ? RADIO_CARD_STATE.sel : RADIO_CARD_STATE.idle} mt-2.5`}
        >
          <input
            type="radio"
            name={radioName}
            checked={mode === "label"}
            disabled={busy || options.length === 0 || defaultQuery.isError}
            onChange={() => {
              rollbackMutation.reset();
              setMode("label");
            }}
          />
          <div className="flex-1">
            <div className={RC_TITLE}>Choose a label</div>
            <div className={RC_DESC}>
              {options.length === 0 ? (
                "No candidate labels on this page."
              ) : (
                <select
                  className={`${INPUT} ${INPUT_STATE.normal} ${SELECT_EXTRA} select mt-2.5 max-w-[220px]`}
                  value={effectiveLabel}
                  disabled={busy || mode !== "label"}
                  aria-label="Rollback target release"
                  onChange={(event) => {
                    rollbackMutation.reset();
                    setChosenLabel(event.currentTarget.value);
                  }}
                >
                  <option value="" disabled>
                    Choose a release
                  </option>
                  {options.map((candidate) => (
                    <option key={candidate} value={candidate}>
                      {candidate}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        </label>
        {(offset > 0 || page?.has_more) && (
          <div className="flex gap-3">
            <button
              type="button"
              disabled={busy || offset === 0}
              onClick={() => changePage(Math.max(0, offset - RELEASE_LIST_PAGE_SIZE))}
            >
              Previous labels
            </button>
            <button
              type="button"
              disabled={busy || !page?.has_more}
              onClick={() => changePage(offset + RELEASE_LIST_PAGE_SIZE)}
            >
              Next labels
            </button>
          </div>
        )}
        {previewQuery.isFetching && <p role="status">Checking rollback eligibility…</p>}
        {/* Read-only preview of the inherited fields — rollout is
                always forced to 100 regardless of the target's value. */}
        <div className={SUMMARY}>
          <div className={SUMMARY_ROW}>
            <span className={SUMMARY_KEY}>Target</span>
            <span className={SUMMARY_VALUE}>{target?.release_label ?? "—"}</span>
          </div>
          <div className={SUMMARY_ROW}>
            <span className={SUMMARY_KEY}>Rollout</span>
            <span className={SUMMARY_VALUE}>{target ? `${target.rollout_percentage}%` : "—"}</span>
          </div>
          <div className={SUMMARY_ROW}>
            <span className={SUMMARY_KEY}>Target binary</span>
            <span className={SUMMARY_VALUE}>
              {target !== undefined ? (
                <code className="mono">{target.target_binary_version}</code>
              ) : (
                "—"
              )}
            </span>
          </div>
          {target?.fingerprint && (
            <div className={SUMMARY_ROW}>
              <span className={SUMMARY_KEY}>Fingerprint</span>
              <code className={SUMMARY_VALUE}>{target.fingerprint}</code>
            </div>
          )}
          <div className={SUMMARY_ROW}>
            <span className={SUMMARY_KEY}>Mandatory</span>
            <span className={SUMMARY_VALUE}>
              {target !== undefined ? (target.is_mandatory ? "Yes" : "No") : "—"}
            </span>
          </div>
          <div className={SUMMARY_ROW}>
            <span className={SUMMARY_KEY}>Notes</span>
            <span className={SUMMARY_VALUE}>
              {target !== undefined
                ? target.release_notes === null
                  ? "None"
                  : truncate(target.release_notes, 60)
                : "—"}
            </span>
          </div>
        </div>
        {errorMessage !== null && !defaultQuery.isError ? (
          <div className={`${CALLOUT} ${CALLOUT_TONE.danger} mt-[18px]`} role="alert">
            <AlertIcon />
            <div>
              {errorMessage}
              <button
                type="button"
                disabled={busy || defaultQuery.isFetching || previewQuery.isFetching}
                className={buttonVariants({ intent: "ghost", size: "sm" })}
                onClick={refreshPreview}
              >
                Refresh preview
              </button>
            </div>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// --- Problem presentation helpers (file-local per house convention) ---------

function describeProblem(error: unknown): string {
  if (error instanceof HttpProblemError) {
    return error.detail ?? error.title ?? "The request couldn't be completed.";
  }
  return "The request couldn't be completed. Check your connection and try again.";
}

function IconSvg({ children }: { children: ReactNode }) {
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
      {children}
    </svg>
  );
}

function AlertIcon() {
  return (
    <IconSvg>
      <path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12" y2="17" />
    </IconSvg>
  );
}
