// Upload-a-release form body + submission hook, rendered by the upload step of
// NewReleaseModal: file parsing, policy editing, and POST behavior in one place.

import { useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useNavigate } from "react-router";

import type { Artifact } from "@codemagic/patch-shared";

import { useCreateReleaseFromArtifact } from "../../../api/hooks/releases";
import { HttpProblemError } from "../../../api/problem";
import { PATCH_DOCS_SITE_URL } from "../../../branding";
import { useToast } from "../../../components/overlay/ToastProvider";
import { toastReleaseWarnings } from "./releaseWarnings";
import { buttonVariants } from "../../../components/ui/Button";
import {
  CALLOUT,
  CALLOUT_TONE,
} from "../../../components/ui/callout";
import {
  FIELD,
  FIELD_ERR,
  FIELD_HINT,
  FIELD_LABEL,
  INPUT,
  INPUT_STATE,
  SLIDER,
  TEXTAREA_EXTRA,
  TOGGLE,
  TOGGLE_INPUT,
  TOGGLE_TRACK,
} from "../../../components/ui/form";
import {
  SUMMARY,
  SUMMARY_KEY,
  SUMMARY_ROW,
  SUMMARY_VALUE,
} from "../../../components/ui/summary";
import {
  formatBytes,
  parseRolloutPercent,
  policyFromForm,
  readArtifactFile,
  seedPolicyForm,
  type PolicyForm,
} from "../../../model/artifactUpload";
import {
  platformMismatchMessage,
  platformMismatchProblemMessage,
  releasePlatformMismatch,
  type AppPlatform,
} from "../../../model/platform";
import {
  createReleasePublicationFlowState,
  publicationConflictFromError,
  safetyPolicyForPublicationFlow,
  transitionReleasePublicationFlow,
  type ReleasePublicationConflict,
  type ReleasePublicationFlowState,
} from "../../../model/releasePublicationFlow";

// A .cmpatch artifact comes from `cmpatch bundle`, so open the guide on its
// React Native tab.
const CODE_SIGNING_DOCS_URL = `${PATCH_DOCS_SITE_URL}/using-patch/security?sdk=react-native#code-signing-update-integrity`;

export interface UseUploadArtifactFormOptions {
  phasedStart?: number;
  deploymentId: string;
  deploymentName: string;
  /** The app's platform; an artifact for the other one is not submitted. */
  appPlatform: AppPlatform | null;
  onComplete: () => void;
}

export function useUploadArtifactForm({
  phasedStart,
  deploymentId,
  deploymentName,
  appPlatform,
  onComplete,
}: UseUploadArtifactFormOptions) {
  const createMutation = useCreateReleaseFromArtifact();
  const toast = useToast();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const rolloutHintId = useId();

  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [form, setForm] = useState<PolicyForm | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [publicationFlow, setPublicationFlow] =
    useState<ReleasePublicationFlowState>(createReleasePublicationFlowState);

  const busy = createMutation.isPending;

  const handleFile = async (file: File) => {
    setParseError(null);
    try {
      const parsed = await readArtifactFile(file);
      setArtifact(parsed);
      setFileName(file.name);
      setForm(seedPolicyForm(parsed.descriptor.defaults, phasedStart));
      setPublicationFlow((previous) =>
        transitionReleasePublicationFlow(previous, { type: "artifactChanged" }),
      );
    } catch (error) {
      setArtifact(null);
      setFileName(null);
      setForm(null);
      setPublicationFlow((previous) =>
        transitionReleasePublicationFlow(previous, { type: "artifactChanged" }),
      );
      setParseError(
        error instanceof Error
          ? error.message
          : "That file is not a valid .cmpatch artifact.",
      );
    }
  };

  const onPick = (file: File | undefined) => {
    if (file !== undefined) {
      void handleFile(file);
    }
  };

  const reset = () => {
    setArtifact(null);
    setFileName(null);
    setParseError(null);
    setForm(null);
    setPublicationFlow((previous) =>
      transitionReleasePublicationFlow(previous, { type: "reset" }),
    );
    createMutation.reset();
    if (inputRef.current) {
      inputRef.current.value = "";
    }
  };

  const rolloutValue =
    form === null ? null : parseRolloutPercent(form.rolloutText);
  const policy = form === null ? null : policyFromForm(form);
  const platformMismatch =
    artifact === null
      ? null
      : releasePlatformMismatch(appPlatform, artifact.descriptor.platform);
  const canSubmit =
    artifact !== null && policy !== null && platformMismatch === null && !busy;

  const submit = (flowState = publicationFlow) => {
    if (artifact === null || policy === null || platformMismatch !== null || busy) {
      return;
    }
    const attemptState = transitionReleasePublicationFlow(flowState, {
      type: "uploadStarted",
    });
    setPublicationFlow(attemptState);
    createMutation.mutate(
      {
        deploymentId,
        artifact,
        policy,
        safetyPolicy: safetyPolicyForPublicationFlow(policy, attemptState),
      },
      {
        onSuccess: (data) => {
          setPublicationFlow((previous) =>
            transitionReleasePublicationFlow(previous, {
              type: "uploadSucceeded",
            }),
          );
          const created = data.release;
          toast.success(
            `Uploaded ${created.releaseLabel} to ${deploymentName}`,
            {
              description:
                "Opening the new release — its worker job is queued.",
            },
          );
          toastReleaseWarnings(toast, data.warnings, attemptState.approvals);
          onComplete();
          navigate(
            `/teams/${created.teamId}/apps/${created.appId}/deployments/${created.deploymentId}/releases/${created.id}`,
          );
        },
        onError: (error) => {
          const conflict = publicationConflictFromError(error);
          const action =
            conflict === null
              ? { type: "uploadFailed" as const }
              : {
                  type: "publicationConflictReceived" as const,
                  conflict,
                };
          setPublicationFlow((previous) =>
            transitionReleasePublicationFlow(previous, action),
          );
        },
      },
    );
  };

  const approveCurrentConflict = () => {
    const approved = transitionReleasePublicationFlow(publicationFlow, {
      type: "publicationConflictApproved",
    });
    setPublicationFlow(approved);
    submit(approved);
  };

  const requestClose = () => {
    if (!busy) {
      onComplete();
    }
  };

  const notice = createMutation.isError ? (
    <ErrorSlot
      conflict={publicationFlow.conflict}
      error={createMutation.error}
      busy={busy}
      onUploadAnyway={approveCurrentConflict}
    />
  ) : undefined;

  const updateForm = (patch: Partial<PolicyForm>) => {
    setForm((previous) =>
      previous === null ? previous : { ...previous, ...patch },
    );
  };

  const content = (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".cmpatch"
        className="sr-only"
        onChange={(event) => {
          const input = event.currentTarget;
          onPick(input.files?.[0]);
          input.value = "";
        }}
      />

      {artifact === null ? (
        <>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              onPick(event.dataTransfer.files?.[0]);
            }}
            className={`flex w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-6 py-10 text-center [transition:.15s] ${
              dragOver
                ? "border-blue bg-blue-tint"
                : "border-border-strong hover:border-blue"
            }`}
          >
            <span className="size-7 text-fg-3" aria-hidden="true">
              <UploadIcon />
            </span>
            <span className="text-[14px] font-semibold text-fg">
              Drop a .cmpatch file here, or click to choose
            </span>
            <span className="text-[12.5px] text-fg-3">
              Build one with{" "}
              <code className="rounded bg-surface-3 px-1 py-0.5">
                cmpatch bundle
              </code>
            </span>
          </button>
          {parseError !== null ? (
            <div
              className={`${CALLOUT} ${CALLOUT_TONE.danger} mt-[18px]`}
              role="alert"
            >
              <AlertIcon />
              <div>
                <b>Couldn't read that file.</b> {parseError}
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <DescriptorSummary artifact={artifact} fileName={fileName} />
          {platformMismatch !== null ? (
            <div
              className={`${CALLOUT} ${CALLOUT_TONE.danger} mt-2.5`}
              role="alert"
            >
              <AlertIcon />
              <div>
                <b>
                  {platformMismatchMessage(
                    platformMismatch.appPlatform,
                    platformMismatch.releasePlatform,
                  )}
                </b>{" "}
                Choose a bundle built for this app&apos;s platform.
              </div>
            </div>
          ) : null}
          <div className="mb-[18px] mt-2.5 flex justify-end">
            <button
              type="button"
              className={buttonVariants({ intent: "ghost", size: "sm" })}
              onClick={reset}
              disabled={busy}
            >
              Choose a different file
            </button>
          </div>

          {form !== null ? (
            <form
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                submit();
              }}
            >
              <div className={FIELD}>
                <span className={FIELD_LABEL}>Rollout</span>
                <div className="flex items-center gap-3.5">
                  <input
                    type="range"
                    className={SLIDER}
                    min={1}
                    max={100}
                    step={1}
                    value={rolloutValue ?? 1}
                    disabled={busy}
                    aria-label="Rollout percentage slider"
                    onChange={(event) =>
                      updateForm({ rolloutText: event.currentTarget.value })
                    }
                  />
                  <span className="flex flex-none items-center gap-[7px]">
                    <input
                      className={`${INPUT} ${
                        rolloutValue === null
                          ? INPUT_STATE.invalid
                          : INPUT_STATE.normal
                      } text-right tabular-nums`}
                      style={{ width: 86 }}
                      inputMode="numeric"
                      value={form.rolloutText}
                      disabled={busy}
                      aria-label="Rollout percentage"
                      aria-invalid={rolloutValue === null || undefined}
                      aria-describedby={rolloutHintId}
                      onChange={(event) =>
                        updateForm({ rolloutText: event.currentTarget.value })
                      }
                    />
                    <b className="text-[16px]">%</b>
                  </span>
                </div>
                {rolloutValue === null ? (
                  <span id={rolloutHintId} className={FIELD_ERR}>
                    Enter a whole number between 1 and 100.
                  </span>
                ) : (
                  <span id={rolloutHintId} className={FIELD_HINT}>
                    {phasedStart && rolloutValue < 100 ? "Phased rollout increases this percentage automatically while healthy." : "Share of devices that receive this release."}
                  </span>
                )}
              </div>

              <div className={FIELD}>
                <span className={FIELD_LABEL}>Release notes</span>
                <textarea
                  className={`${INPUT} ${INPUT_STATE.normal} ${TEXTAREA_EXTRA}`}
                  value={form.releaseNotes}
                  disabled={busy}
                  placeholder="What changed in this release? (optional)"
                  onChange={(event) =>
                    updateForm({ releaseNotes: event.currentTarget.value })
                  }
                />
              </div>

              <div className="flex flex-col gap-3">
                <PolicyToggle
                  label="Mandatory update"
                  checked={form.isMandatory}
                  disabled={busy}
                  onChange={(isMandatory) => updateForm({ isMandatory })}
                />
                <PolicyToggle
                  label="Create disabled (publish later)"
                  checked={form.disabled}
                  disabled={busy}
                  onChange={(disabled) => updateForm({ disabled })}
                />
                <PolicyToggle
                  label="Ignore duplicate-release error"
                  checked={form.noDuplicateReleaseError}
                  disabled={busy}
                  onChange={(noDuplicateReleaseError) =>
                    updateForm({ noDuplicateReleaseError })
                  }
                />
              </div>
            </form>
          ) : null}
        </>
      )}
    </>
  );

  const footer = (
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
        onClick={() => submit()}
        disabled={!canSubmit}
        aria-busy={busy || undefined}
      >
        {busy ? <span className="spinner sm" aria-hidden="true" /> : null}
        Upload release
      </button>
    </>
  );

  return { content, footer, notice, busy, requestClose, reset };
}

function DescriptorSummary({
  artifact,
  fileName,
}: {
  artifact: Artifact;
  fileName: string | null;
}) {
  const { descriptor } = artifact;
  return (
    <div className={SUMMARY}>
      {fileName !== null ? (
        <div className={SUMMARY_ROW}>
          <span className={SUMMARY_KEY}>File</span>
          <span className={SUMMARY_VALUE}>{fileName}</span>
        </div>
      ) : null}
      <div className={SUMMARY_ROW}>
        <span className={SUMMARY_KEY}>Platform</span>
        <span className={SUMMARY_VALUE}>{descriptor.platform}</span>
      </div>
      <div className={SUMMARY_ROW}>
        <span className={SUMMARY_KEY}>Target version</span>
        <span className={SUMMARY_VALUE}>{descriptor.targetBinaryVersion}</span>
      </div>
      <div className={SUMMARY_ROW}>
        <span className={SUMMARY_KEY}>Fingerprint</span>
        <span className={`${SUMMARY_VALUE} font-mono`}>
          {descriptor.fingerprint.slice(0, 16)}
          {descriptor.fingerprint.length > 16 ? "…" : ""}
        </span>
      </div>
      <div className={SUMMARY_ROW}>
        <span className={SUMMARY_KEY}>Code signing</span>
        <span className={SUMMARY_VALUE}>
          {descriptor.signature !== undefined ? "Signed" : "Not signed"}
        </span>
      </div>
      <div className={SUMMARY_ROW}>
        <span className={SUMMARY_KEY}>Bundle size</span>
        <span className={SUMMARY_VALUE}>
          {formatBytes(descriptor.bundleSize)}
        </span>
      </div>
      <div className={SUMMARY_ROW}>
        <span className={SUMMARY_KEY}>Built with</span>
        <span className={SUMMARY_VALUE}>
          {descriptor.provenance.bundler}
          {descriptor.provenance.hermes ? " · Hermes" : ""}
        </span>
      </div>
    </div>
  );
}

function PolicyToggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={TOGGLE}>
      <input
        type="checkbox"
        className={TOGGLE_INPUT}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span className={TOGGLE_TRACK} aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}

function ErrorSlot({
  conflict,
  error,
  busy,
  onUploadAnyway,
}: {
  conflict: ReleasePublicationConflict | null;
  error: unknown;
  busy: boolean;
  onUploadAnyway: () => void;
}) {
  if (isSignatureRequiredProblem(error)) {
    return (
      <div
        className={`${CALLOUT} ${CALLOUT_TONE.danger}`}
        role="alert"
      >
        <AlertIcon />
        <div>
          <b>This app requires signed releases.</b> Rebuild this .cmpatch
          artifact with{" "}
          <code className="rounded bg-red-tint px-1 py-0.5">
            cmpatch bundle --private-key-path &lt;pem&gt;
          </code>
          , then upload the signed artifact. Start with the{" "}
          <a
            className="font-bold underline underline-offset-2"
            href={CODE_SIGNING_DOCS_URL}
            target="_blank"
            rel="noreferrer"
          >
            code signing guide
          </a>
          .
        </div>
      </div>
    );
  }
  const platformMismatchText = platformMismatchProblemMessage(error);
  if (platformMismatchText !== null) {
    return (
      <div
        className={`${CALLOUT} ${CALLOUT_TONE.danger}`}
        role="alert"
      >
        <AlertIcon />
        <div>
          <b>{platformMismatchText}</b> Choose a bundle built for this
          app&apos;s platform.
        </div>
      </div>
    );
  }
  if (conflict?.kind === "duplicate-release") {
    return (
      <div
        className={`${CALLOUT} ${CALLOUT_TONE.warn}`}
        role="alert"
      >
        <AlertIcon />
        <div>
          <b>This deployment already has this content.</b> Uploading again
          records a duplicate release entry.
          <div className="mt-2.5">
            <button
              type="button"
              className={buttonVariants({ intent: "primary", size: "sm" })}
              disabled={busy}
              onClick={onUploadAnyway}
            >
              Upload anyway
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (conflict?.kind === "fingerprint-disagreement") {
    const installedMeta = [conflict.storedSource, conflict.storedEngine]
      .filter((part): part is string => part !== null)
      .join(", ");
    const enginesDiffer =
      conflict.storedEngine !== null &&
      conflict.releaseEngine !== null &&
      conflict.storedEngine !== conflict.releaseEngine;
    return (
      <div
        className={`${CALLOUT} ${CALLOUT_TONE.warn}`}
        role="alert"
      >
        <AlertIcon />
        <div className="min-w-0">
          <b>The release fingerprint does not match the installed app.</b>
          <div className="mt-2 grid gap-1 text-[12.5px]">
            <FingerprintEvidence label="Binary version" value={conflict.binaryVersion} />
            <FingerprintEvidence
              label="Installed"
              value={
                installedMeta.length > 0
                  ? `${conflict.storedFingerprint} (${installedMeta})`
                  : conflict.storedFingerprint
              }
            />
            <FingerprintEvidence
              label="Release"
              value={
                conflict.releaseEngine !== null
                  ? `${conflict.releaseFingerprint} (${conflict.releaseEngine})`
                  : conflict.releaseFingerprint
              }
            />
          </div>
          {enginesDiffer ? (
            <p className="mt-2">
              These fingerprints were computed by different engines, so the
              native code may be unchanged.
            </p>
          ) : null}
          <p className="mt-2">
            If the stored value is wrong, register the store build with{" "}
            <code className="mono">cmpatch binary register</code>. Otherwise
            verify that this bundle was built for the intended native binary
            before continuing.
          </p>
          <div className="mt-2.5">
            <button
              type="button"
              className={buttonVariants({ intent: "primary", size: "sm" })}
              disabled={busy}
              onClick={onUploadAnyway}
            >
              Upload anyway
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div
      className={`${CALLOUT} ${CALLOUT_TONE.danger}`}
      role="alert"
    >
      <AlertIcon />
      <div>{describeProblem(error)}</div>
    </div>
  );
}

function FingerprintEvidence({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-2">
      <span className="font-semibold">{label}</span>
      <code className="break-all">{value}</code>
    </div>
  );
}

function describeProblem(error: unknown): string {
  if (error instanceof HttpProblemError) {
    return error.detail ?? error.title ?? "The upload couldn't be completed.";
  }
  return "The upload couldn't be completed. Check your connection and try again.";
}

function isSignatureRequiredProblem(error: unknown): boolean {
  if (!(error instanceof HttpProblemError)) {
    return false;
  }
  if (error.typeSuffix !== "validation-error") {
    return false;
  }
  if (error.extensions.reason === "signature_required") {
    return true;
  }
  // Servers that predate the top-level reason say the same thing through the
  // field error alone.
  return (
    error.errors?.some(
      (fieldError) =>
        fieldError.reason === "required" &&
        (fieldError.field === "metadata.signature" ||
          fieldError.field === "signature"),
    ) ?? false
  );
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

export function UploadIcon() {
  return (
    <IconSvg>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </IconSvg>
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
