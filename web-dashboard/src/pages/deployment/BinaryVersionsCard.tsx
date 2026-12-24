import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router";

import {
  binaryVersionKeys,
  previewBinaryVersionRemoval,
  useBinaryVersions,
  useRemoveBinaryVersion,
} from "../../api/hooks/binaryVersions";
import { classifyProblem, HttpProblemError } from "../../api/problem";
import type { BinaryVersionRemoveResponse } from "../../api/types";
import { buildBinaryRegisterCommand } from "../../cli/buildBinaryRegisterCommand";
import { ConfirmDialog } from "../../components/overlay/ConfirmDialog";
import { useToast } from "../../components/overlay/ToastProvider";
import { buttonVariants } from "../../components/ui/Button";
import { CALLOUT, CALLOUT_TONE } from "../../components/ui/callout";
import { CARD, CARD_HEAD } from "../../components/ui/card";
import { CELL_MAIN, CELL_SUB } from "../../components/ui/cell";
import { CHIP, CHIP_TONE } from "../../components/ui/chip";
import {
  CODEBLOCK,
  CODEBLOCK_COPY_BTN,
  CODEBLOCK_COPY_BTN_COPIED,
  CODEBLOCK_COPY_BTN_IDLE,
} from "../../components/ui/codeblock";
import {
  CheckIcon,
  Copyable,
  CopyIcon,
  useCopyState,
} from "../../components/ui/Copyable";
import { ErrorState } from "../../components/ui/ErrorState";
import { INPUT, INPUT_STATE } from "../../components/ui/form";
import { Skeleton } from "../../components/ui/Skeleton";
import {
  TBL,
  TBL_NARROW_HIDE,
  TBL_RIGHT,
  TBL_TD,
  TBL_TH,
  TBL_TR,
  TBL_WRAP,
} from "../../components/ui/table";
import {
  BINARY_VERSION_PLATFORM_LABEL,
  binaryVersionListSummary,
  binaryVersionSourceLabel,
  describeBinaryVersionRemoval,
  formatPreviewLines,
  type BinaryVersionListEntry,
} from "../../model/binaryVersion";
import {
  formatBytes,
  formatDate,
  formatDateTime,
  formatRelativeTime,
} from "../../model/format";
import {
  binaryVersionGuideUrl,
  type KnownFramework,
} from "../../model/framework";

const CARD_HEAD_CLOSED =
  "flex items-center gap-3 px-[22px] py-[18px] [&_h3]:text-[15px] [&_h3]:font-semibold [&_h3]:text-fg";

export interface BinaryVersionsCardProps {
  canDeploy: boolean;
  deploymentId: string;
  deployTip?: string;
  framework: KnownFramework;
  releasePath: (releaseId: string) => string;
  resolveUser: (userId: string) => string | null;
  serverUrl: string;
}

export function BinaryVersionsCard({
  canDeploy,
  deploymentId,
  deployTip,
  framework,
  releasePath,
  resolveUser,
  serverUrl,
}: BinaryVersionsCardProps) {
  const binaryVersionsQuery = useBinaryVersions(deploymentId);
  const removeMutation = useRemoveBinaryVersion();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [removeTarget, setRemoveTarget] =
    useState<BinaryVersionListEntry | null>(null);
  // null until the user opens or closes the card. The list starts collapsed.
  // An error starts open so the retry is visible.
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const headingId = useId();
  const panelId = useId();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; preview: BinaryVersionRemoveResponse }
    | { kind: "error"; error: unknown }
  >({ kind: "idle" });

  useEffect(() => {
    if (removeTarget === null) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    previewBinaryVersionRemoval(
      deploymentId,
      removeTarget.binaryVersion,
      controller.signal,
    ).then(
      (preview) => {
        if (!cancelled) {
          setPreviewState({ kind: "ready", preview });
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setPreviewState({ kind: "error", error });
        }
      },
    );
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [deploymentId, removeTarget, previewAttempt]);

  const openRemove = (entry: BinaryVersionListEntry) => {
    removeMutation.reset();
    setStaleNotice(null);
    setPreviewAttempt(0);
    setPreviewState({ kind: "loading" });
    setRemoveTarget(entry);
  };

  const closeRemove = () => {
    setRemoveTarget(null);
    setStaleNotice(null);
    setPreviewState({ kind: "idle" });
  };

  const retryPreview = () => {
    setPreviewState({ kind: "loading" });
    setPreviewAttempt((attempt) => attempt + 1);
  };

  const confirmRemove = () => {
    if (removeTarget === null || previewState.kind !== "ready") {
      return;
    }
    setStaleNotice(null);
    removeMutation.mutate(
      {
        binaryVersion: removeTarget.binaryVersion,
        deploymentId,
        previewToken: previewState.preview.previewToken,
      },
      {
        onError: (error) => {
          if (
            error instanceof HttpProblemError &&
            error.typeSuffix === "binary-version-conflict" &&
            error.extensions.reason === "preview_changed"
          ) {
            setStaleNotice(
              "Delivery for this binary version changed while the dialog was open. Review the refreshed delivery impact before confirming again.",
            );
            removeMutation.reset();
            setPreviewState({ kind: "loading" });
            setPreviewAttempt((attempt) => attempt + 1);
            void queryClient.invalidateQueries({
              queryKey: binaryVersionKeys.list(deploymentId),
            });
          } else if (
            error instanceof HttpProblemError &&
            error.typeSuffix === "not-found"
          ) {
            void queryClient.invalidateQueries({
              queryKey: binaryVersionKeys.list(deploymentId),
            });
          }
        },
        onSuccess: () => {
          toast.success(
            `Removed binary version ${removeTarget.binaryVersion}`,
          );
          closeRemove();
        },
      },
    );
  };

  const removeBehavior =
    removeMutation.error instanceof HttpProblemError
      ? classifyProblem(removeMutation.error)
      : null;

  const entries = binaryVersionsQuery.data ?? [];
  const summaryRow =
    previewState.kind === "ready" ? previewState.preview.previous : removeTarget;
  const removal =
    summaryRow === null
      ? null
      : describeBinaryVersionRemoval(summaryRow, framework);
  const showsFingerprint = framework !== "capacitor";
  // Next to a fingerprint the bundle is the secondary column on a narrow screen.
  const bundleCell = (base: string) =>
    showsFingerprint ? `${base} ${TBL_NARROW_HIDE}` : base;
  const expanded = userExpanded ?? binaryVersionsQuery.isError;

  return (
    <section
      className={`${CARD} mb-[18px]`}
      aria-labelledby={headingId}
      aria-busy={binaryVersionsQuery.isPending || undefined}
    >
      <div className={expanded ? CARD_HEAD : CARD_HEAD_CLOSED}>
        <h3 id={headingId} className="m-0 min-w-0 flex-1">
          <button
            type="button"
            className="flex w-full appearance-none items-center gap-3 border-0 bg-transparent p-0 text-left"
            aria-expanded={expanded}
            aria-controls={expanded ? panelId : undefined}
            onClick={() => setUserExpanded(!expanded)}
          >
            <span className="inline-flex items-center gap-1.5">
              <span className="text-[15px] font-semibold text-fg">
                Binary versions
              </span>
              <DisclosureChevron open={expanded} />
            </span>
            {binaryVersionsQuery.isPending ? (
              <Skeleton className="ml-auto" width={120} variant="text" />
            ) : entries.length > 0 ? (
              <span className="ml-auto truncate text-[12.5px] font-normal text-fg-3">
                {binaryVersionListSummary(entries)}
              </span>
            ) : null}
          </button>
        </h3>
      </div>

      {expanded ? (
        <div id={panelId}>
          {binaryVersionsQuery.isSuccess ? (
            <p className="mb-0 px-[22px] pt-4 text-[12.5px] leading-snug text-fg-3">
              Registering a store build lets devices on that build get their
              first update as a patch.{" "}
              <a
                className="font-semibold text-blue hover:underline"
                href={binaryVersionGuideUrl(framework)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Learn more
              </a>
            </p>
          ) : null}
          {binaryVersionsQuery.isPending ? (
            <div className="p-5">
              <Skeleton className="h-24 w-full" />
            </div>
          ) : binaryVersionsQuery.isError ? (
            <ErrorState
              error={binaryVersionsQuery.error}
              onRetry={() => {
                void binaryVersionsQuery.refetch();
              }}
            />
          ) : entries.length === 0 ? (
            <div className="px-[22px] py-5 text-[13.5px] text-fg-2">
              No binary versions recorded yet. Register each store build with
              the CLI below.
            </div>
          ) : (
        <div className={TBL_WRAP}>
          <table className={TBL}>
            <thead>
              <tr>
                <th className={TBL_TH}>Version</th>
                {showsFingerprint ? (
                  <th className={TBL_TH}>Fingerprint</th>
                ) : null}
                <th className={bundleCell(TBL_TH)}>Embedded bundle</th>
                <th className={TBL_TH}>Source</th>
                <th className={`${TBL_TH} ${TBL_NARROW_HIDE}`}>Build</th>
                <th className={`${TBL_TH} ${TBL_NARROW_HIDE}`}>Registered</th>
                <th className={TBL_TH}>Current release</th>
                <th className={`${TBL_TH} ${TBL_RIGHT}`}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const who =
                  entry.registeredByEmail ??
                  (entry.registeredBy === null
                    ? null
                    : (resolveUser(entry.registeredBy) ?? entry.registeredBy));
                return (
                  <tr key={entry.id} className={TBL_TR}>
                    <td className={TBL_TD}>
                      <code className="mono font-semibold">
                        {entry.binaryVersion}
                      </code>
                      {entry.platform === null ? null : (
                        <div className={CELL_SUB}>
                          {BINARY_VERSION_PLATFORM_LABEL[entry.platform]}
                        </div>
                      )}
                    </td>
                    {showsFingerprint ? (
                      <td className={TBL_TD}>
                        {entry.fingerprint === null ? (
                          <span className="text-fg-3">—</span>
                        ) : (
                          <Copyable
                            value={entry.fingerprint}
                            display="masked"
                            maskHead={7}
                            maskTail={4}
                            ariaLabel={`Copy fingerprint for ${entry.binaryVersion}`}
                          />
                        )}
                        {/* `anywhere` keeps a long engine token from widening
                            the column, so the table fits its card. */}
                        {entry.engine === null ? null : (
                          <div
                            className={`${CELL_SUB} [overflow-wrap:anywhere] ${TBL_NARROW_HIDE}`}
                          >
                            {entry.engine}
                          </div>
                        )}
                      </td>
                    ) : null}
                    <td className={bundleCell(TBL_TD)}>
                      {entry.embeddedPackageHash === null ? (
                        <span className="text-fg-3">—</span>
                      ) : (
                        <>
                          <Copyable
                            value={entry.embeddedPackageHash}
                            display="masked"
                            maskHead={7}
                            maskTail={4}
                            ariaLabel={`Copy embedded bundle hash for ${entry.binaryVersion}`}
                          />
                          {entry.embeddedBundleSize !== null ? (
                            <div className={CELL_SUB}>
                              {formatBytes(entry.embeddedBundleSize)}
                            </div>
                          ) : null}
                        </>
                      )}
                    </td>
                    <td className={TBL_TD}>
                      <span
                        className={`${CHIP} ${
                          entry.source === "registered"
                            ? CHIP_TONE.green
                            : CHIP_TONE.neutral
                        }`}
                      >
                        {binaryVersionSourceLabel(entry.source, framework)}
                      </span>
                    </td>
                    <td className={`${TBL_TD} ${TBL_NARROW_HIDE}`}>
                      {entry.buildNumber === null ? (
                        <span className="text-fg-3">—</span>
                      ) : (
                        <span className="mono text-[12.5px]">
                          {entry.buildNumber}
                        </span>
                      )}
                      {entry.buildTime === null ? null : (
                        <div
                          className={CELL_SUB}
                          title={formatDateTime(entry.buildTime)}
                        >
                          {formatRelativeTime(entry.buildTime)}
                        </div>
                      )}
                    </td>
                    <td className={`${TBL_TD} ${TBL_NARROW_HIDE}`}>
                      <div className={CELL_MAIN}>
                        {who ?? <span className="text-fg-3">—</span>}
                      </div>
                      <div
                        className={CELL_SUB}
                        title={formatDate(entry.updatedAt)}
                      >
                        {formatRelativeTime(entry.updatedAt)}
                      </div>
                    </td>
                    <td className={TBL_TD}>
                      {entry.currentRelease === null ? (
                        <span className="text-fg-3">—</span>
                      ) : (
                        <Link
                          to={releasePath(entry.currentRelease.id)}
                          className="font-semibold text-blue"
                        >
                          {entry.currentRelease.releaseLabel}
                        </Link>
                      )}
                    </td>
                    <td className={`${TBL_TD} ${TBL_RIGHT}`}>
                      <span className="tip" data-tip={deployTip}>
                        <button
                          type="button"
                          className={buttonVariants({
                            intent: "ghost",
                            size: "sm",
                          })}
                          disabled={!canDeploy}
                          onClick={() => openRemove(entry)}
                        >
                          Remove
                        </button>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

          <div className="border-t border-border px-[22px] py-4">
            <RegisterBinaryCommandBuilder
              deploymentId={deploymentId}
              framework={framework}
              serverUrl={serverUrl}
            />
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={removeTarget !== null}
        variant="summary"
        destructive
        summary={
          removeTarget === null || summaryRow === null
            ? []
            : [
                { label: "Binary version", value: removeTarget.binaryVersion },
                {
                  label: "Source",
                  value: binaryVersionSourceLabel(summaryRow.source, framework),
                },
                ...(summaryRow.buildNumber !== null
                  ? [{ label: "Build number", value: summaryRow.buildNumber }]
                  : []),
              ]
        }
        onCancel={closeRemove}
        onConfirm={confirmRemove}
        title={
          removeTarget === null
            ? "Remove binary version"
            : `Remove binary version ${removeTarget.binaryVersion}`
        }
        description={removal?.description}
        confirmLabel={
          removeBehavior === "blocking-job" ? "Retry" : "Remove binary version"
        }
        busy={removeMutation.isPending}
        confirmDisabled={previewState.kind !== "ready"}
        error={
          removeMutation.isError ? (
            removeBehavior === "blocking-job" ? (
              <>
                <b>Another release job is in progress.</b> Wait for the active
                job to finish, then press Retry.
              </>
            ) : (
              describeError(removeMutation.error)
            )
          ) : undefined
        }
      >
        {staleNotice !== null ? (
          <div className={`${CALLOUT} ${CALLOUT_TONE.warn} mb-3`} role="status">
            <div className="text-[13px]">{staleNotice}</div>
          </div>
        ) : null}
        <div className={`${CALLOUT} ${CALLOUT_TONE.warn} mb-3`}>
          <div className="text-[13px]">
            {previewState.kind === "loading" ? (
              <span>Checking delivery impact…</span>
            ) : previewState.kind === "error" ? (
              <div className="flex flex-col gap-2">
                <span>
                  Could not preview delivery changes:{" "}
                  {describeError(previewState.error)}
                </span>
                <div>
                  <button
                    type="button"
                    className={buttonVariants({ intent: "ghost", size: "sm" })}
                    onClick={retryPreview}
                  >
                    Retry preview
                  </button>
                </div>
              </div>
            ) : previewState.kind === "ready" ? (
              <ul className="m-0 list-disc pl-4">
                {formatPreviewLines(previewState.preview, {
                  hasEmbeddedBundle: removal?.hasEmbeddedBundle,
                }).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
            {removeTarget !== null &&
            removal?.nextReleaseEffect === "record-fingerprint" ? (
              <p className="mt-2 mb-0">
                The next release for{" "}
                <code className="mono">{removeTarget.binaryVersion}</code> will
                record a fingerprint from that release.
              </p>
            ) : removeTarget !== null &&
              removal?.nextReleaseEffect === "show-not-registered" ? (
              <p className="mt-2 mb-0">
                The next release for{" "}
                <code className="mono">{removeTarget.binaryVersion}</code> will
                show it again as not registered.
              </p>
            ) : null}
          </div>
        </div>
      </ConfirmDialog>
    </section>
  );
}

function RegisterBinaryCommandBuilder({
  deploymentId,
  framework,
  serverUrl,
}: {
  deploymentId: string;
  framework: KnownFramework;
  serverUrl: string;
}) {
  const [artifactPath, setArtifactPath] = useState("");
  const [force, setForce] = useState(false);
  const [dryRun, setDryRun] = useState(false);
  const { state: copyState, copy } = useCopyState();
  const copied = copyState === "copied";

  const command = useMemo(
    () =>
      buildBinaryRegisterCommand({
        artifactPath,
        deploymentId,
        dryRun,
        force,
        framework,
        serverUrl,
      }),
    [artifactPath, deploymentId, dryRun, force, framework, serverUrl],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="text-[13px] font-semibold text-fg">
        Register a store build via CLI
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="text"
          aria-label="Store artifact path"
          className={`${INPUT.replace("w-full ", "")} ${INPUT_STATE.normal} min-w-[240px] flex-1`}
          placeholder="build/App.ipa, app-release.aab, or App.xcarchive"
          value={artifactPath}
          onChange={(event) => setArtifactPath(event.target.value)}
        />
        <label className="inline-flex items-center gap-1.5 text-[12.5px] text-fg-2">
          <input
            type="checkbox"
            checked={force}
            onChange={(event) => setForce(event.target.checked)}
          />
          <code>--force</code>
        </label>
        <label className="inline-flex items-center gap-1.5 text-[12.5px] text-fg-2">
          <input
            type="checkbox"
            checked={dryRun}
            onChange={(event) => setDryRun(event.target.checked)}
          />
          <code>--dry-run</code>
        </label>
      </div>
      <div className={CODEBLOCK}>
        <code className="block pr-16 whitespace-pre-wrap break-all">
          {command}
        </code>
        <button
          type="button"
          className={`${CODEBLOCK_COPY_BTN} ${
            copied ? CODEBLOCK_COPY_BTN_COPIED : CODEBLOCK_COPY_BTN_IDLE
          }`}
          onClick={() => {
            void copy(command);
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}{" "}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function DisclosureChevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`size-4 shrink-0 text-fg-3 transition-transform ${open ? "rotate-180" : ""}`}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function describeError(error: unknown): string {
  if (error instanceof HttpProblemError) {
    return error.detail ?? error.title ?? "The request couldn't be completed.";
  }
  return "The request couldn't be completed. Check your connection and try again.";
}
