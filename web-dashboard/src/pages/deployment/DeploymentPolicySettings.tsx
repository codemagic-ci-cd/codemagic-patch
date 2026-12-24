import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { HttpProblemError } from "../../api/problem";
import { useUpdateDeployment } from "../../api/hooks/deployments";
import { toAutoDisableWire } from "../../api/wire";
import { buttonVariants } from "../../components/ui/Button";
import {
  FIELD,
  FIELD_ERR,
  FIELD_HINT,
  FIELD_LABEL,
  INPUT,
  INPUT_STATE,
  TOGGLE,
  TOGGLE_INPUT,
  TOGGLE_TRACK,
} from "../../components/ui/form";
import {
  isAutoDisablePolicyEqual,
  parseAutoDisableDraft,
  toAutoDisableDraft,
  type AutoDisableDraft,
} from "../../model/autoDisable";
import {
  parsePhasedRolloutDraft,
  toPhasedRolloutDraft,
  type PhasedRolloutDraft,
} from "../../model/phasedRollout";
import type { Deployment } from "../../model/deployment";

const PANEL_GAP = 8;
const VIEWPORT_INSET = 8;

type Draft = AutoDisableDraft | PhasedRolloutDraft;

function parseDraft(draft: Draft, deployment: Deployment) {
  if ("steps" in draft) {
    if (!deployment.phasedRollout) return null;
    const parsed = parsePhasedRolloutDraft(draft, deployment.phasedRollout);
    if (!parsed.ok) return parsed;
    return { ok: true, dirty: parsed.dirty, body: { phased_rollout: parsed.value } } as const;
  }
  const parsed = parseAutoDisableDraft(draft, deployment.autoDisable);
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    dirty: !isAutoDisablePolicyEqual(parsed.value, deployment.autoDisable),
    body: { auto_disable: toAutoDisableWire(parsed.value) },
  } as const;
}

export function DeploymentPolicySettings({
  canManage,
  deployment,
  manageTip,
}: {
  canManage: boolean;
  deployment: Deployment;
  manageTip: string | undefined;
}) {
  const update = useUpdateDeployment();
  // The form while the panel is open; null when it is closed.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pos, setPos] = useState<{
    left: number;
    maxHeight: number;
    top: number;
  } | null>(null);
  const [invalid, setInvalid] = useState<{
    field: string;
    message: string;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const phasedButton = useRef<HTMLButtonElement>(null);
  const autoButton = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const open = draft !== null;
  const phased = draft !== null && "steps" in draft;
  const buttonRef = phased ? phasedButton : autoButton;
  const name = phased ? "Phased rollout" : "Auto-disable";
  const enableLabel = phased ? "Enable phased rollout" : "Enable auto-disable";
  const parsed = draft === null ? null : parseDraft(draft, deployment);
  const dirty = parsed !== null && (!parsed.ok || parsed.dirty);
  const disabled = !canManage || update.isPending;

  const closeAndReset = useCallback(() => {
    setInvalid(null);
    setSaveError(null);
    setDraft(null);
  }, []);

  const edit = (patch: Partial<Draft>) => {
    setInvalid(null);
    setDraft((current) => (current === null ? current : { ...current, ...patch }));
  };

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    const updatePosition = () => {
      const anchor = buttonRef.current;
      if (anchor === null) {
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const panelWidth = panelRef.current?.offsetWidth ?? 360;
      const panelHeight = panelRef.current?.offsetHeight ?? 0;
      let left = rect.left;
      left = Math.min(left, window.innerWidth - VIEWPORT_INSET - panelWidth);
      left = Math.max(VIEWPORT_INSET, left);
      const roomBelow = window.innerHeight - rect.bottom - PANEL_GAP - VIEWPORT_INSET;
      const roomAbove = rect.top - PANEL_GAP - VIEWPORT_INSET;
      const openBelow = !(panelHeight > roomBelow && roomAbove > roomBelow);
      const top = openBelow
        ? rect.bottom + PANEL_GAP
        : Math.max(VIEWPORT_INSET, rect.top - PANEL_GAP - panelHeight);
      const maxHeight = Math.max(160, openBelow ? roomBelow : roomAbove);
      setPos({ left, maxHeight, top });
    };
    updatePosition();
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [buttonRef, open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) {
        return;
      }
      if (
        buttonRef.current?.contains(event.target) === true ||
        panelRef.current?.contains(event.target) === true
      ) {
        return;
      }
      if (dirty) {
        return;
      }
      closeAndReset();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [buttonRef, closeAndReset, dirty, open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeAndReset();
        buttonRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [buttonRef, closeAndReset, open]);

  const onSave = () => {
    if (parsed === null) {
      return;
    }
    if (!parsed.ok) {
      setInvalid({ field: parsed.field, message: parsed.message });
      return;
    }
    setSaveError(null);
    update.mutate(
      {
        deploymentId: deployment.id,
        body: parsed.body,
      },
      {
        onSuccess: closeAndReset,
        onError: (err) => {
          setSaveError(
            err instanceof HttpProblemError
              ? (err.detail ?? err.message)
              : err instanceof Error
                ? err.message
                : "Could not save settings.",
          );
        },
      },
    );
  };

  const fieldInput = <T extends Draft>(
    values: T,
    field: Exclude<keyof T, "enabled"> & string,
    label: string,
    hint: string | null,
    props: {
      inputMode?: "decimal" | "numeric";
      max?: number;
      min?: number;
      placeholder?: string;
      step?: number | "any";
      type?: "number" | "text";
    },
  ) => (
    <label className={FIELD}>
      <span className={FIELD_LABEL}>{label}</span>
      <input
        className={`${INPUT} ${invalid?.field === field ? INPUT_STATE.invalid : INPUT_STATE.normal}`}
        type={props.type ?? "number"}
        inputMode={props.inputMode ?? (props.type === "text" ? undefined : "decimal")}
        max={props.max}
        min={props.min}
        placeholder={props.placeholder}
        step={props.step}
        value={String(values[field])}
        disabled={disabled}
        onChange={(event) => edit({ [field]: event.target.value })}
        aria-invalid={invalid?.field === field || undefined}
      />
      {invalid?.field === field ? (
        <span className={FIELD_ERR} role="alert">
          {invalid.message}
        </span>
      ) : hint !== null ? (
        <span className={`${FIELD_HINT} block`}>{hint}</span>
      ) : null}
    </label>
  );

  const panel =
    open &&
    createPortal(
      <div
        className="z-[80] flex w-[min(360px,calc(100vw-2rem))] flex-col overflow-hidden animate-pop rounded-[14px] border border-border bg-surface shadow-lg"
        id={panelId}
        role="dialog"
        aria-label={`${name} settings for ${deployment.name}`}
        ref={panelRef}
        style={{
          position: "fixed",
          top: pos?.top ?? 0,
          left: pos?.left ?? VIEWPORT_INSET,
          maxHeight: pos?.maxHeight,
          visibility: pos === null ? "hidden" : "visible",
        }}
      >
        <div className="overflow-y-auto p-3">
          <div className="mb-4 flex items-center justify-between gap-[14px]">
            <div>
              <div className="text-[13.5px] font-bold">{enableLabel}</div>
              <div className="text-[12.5px] text-fg-3">Applies only to this deployment.</div>
            </div>
            <span className="tip" data-tip={manageTip}>
              <label className={TOGGLE}>
                <input
                  type="checkbox"
                  className={TOGGLE_INPUT}
                  checked={draft.enabled}
                  disabled={disabled}
                  onChange={(event) => edit({ enabled: event.target.checked })}
                  aria-label={enableLabel}
                />
                <span className={TOGGLE_TRACK} />
              </label>
            </span>
          </div>
          {phased ? (
            <>
              {fieldInput(
                draft,
                "steps",
                "Rollout steps (%)",
                "Enter increasing percentages separated by commas. New releases default to the first step. End at 100 to reach all devices.",
                { type: "text" },
              )}
              {fieldInput(
                draft,
                "soakMinutes",
                "Minimum minutes per step",
                "The wait restarts after each increase, including manual changes.",
                { inputMode: "numeric", min: 0, max: 2147483647, step: 1 },
              )}
              {fieldInput(draft, "minReports", "Minimum reports since publish", null, {
                inputMode: "numeric",
                min: 1,
                step: 1,
              })}
              {fieldInput(
                draft,
                "ratePercent",
                "Maximum crash rollback rate (%)",
                "Rollout stops while the rate exceeds this limit.",
                { min: 0, max: 100, step: "any" },
              )}
            </>
          ) : (
            <>
              {fieldInput(
                draft,
                "warningThresholdPercent",
                "Warning threshold (%)",
                "Sends release.health_alert once per release (requires an active webhook subscribed to it). Leave blank to turn off.",
                { inputMode: "decimal", placeholder: "Off", type: "text" },
              )}
              {fieldInput(
                draft,
                "disableThresholdPercent",
                "Disable threshold (%)",
                "Disables the release automatically. Leave blank to turn off.",
                { inputMode: "decimal", placeholder: "Off", type: "text" },
              )}
              {fieldInput(draft, "minReports", "Minimum reports", null, {
                inputMode: "numeric",
                min: 1,
                step: 1,
              })}
              {fieldInput(
                draft,
                "minAgeMinutes",
                "Minimum age (minutes)",
                "Time since publish or re-enable.",
                { inputMode: "numeric", min: 0, step: 1 },
              )}
            </>
          )}
          {saveError ? (
            <span className={FIELD_ERR} role="alert">
              {saveError}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-border px-3 py-2.5">
          <button
            type="button"
            className={buttonVariants({ intent: "ghost", size: "sm" })}
            onClick={closeAndReset}
          >
            Cancel
          </button>
          <span className="tip" data-tip={manageTip}>
            <button
              type="button"
              className={buttonVariants({ intent: "primary", size: "sm" })}
              disabled={disabled || !dirty}
              onClick={onSave}
            >
              {update.isPending ? "Saving…" : "Save"}
            </button>
          </span>
        </div>
      </div>,
      document.body,
    );

  function trigger(kind: "phased_rollout" | "auto_disable") {
    const isPhased = kind === "phased_rollout";
    const policy = isPhased ? deployment.phasedRollout : deployment.autoDisable;
    if (!policy) return null;
    const expanded = open && phased === isPhased;
    return (
      <button
        type="button"
        className={buttonVariants({ intent: "ghost", size: "sm" })}
        ref={isPhased ? phasedButton : autoButton}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        aria-haspopup="dialog"
        disabled={!expanded && (dirty || update.isPending)}
        onClick={() => {
          if (expanded) {
            if (!dirty) closeAndReset();
            return;
          }
          setDraft("steps" in policy ? toPhasedRolloutDraft(policy) : toAutoDisableDraft(policy));
        }}
      >
        {isPhased ? "Phased rollout" : "Auto-disable"}
        <span className={policy.enabled ? "text-tone-success" : "text-fg-3"}>
          {policy.enabled ? "On" : "Off"}
        </span>
        <Chevron open={expanded} />
      </button>
    );
  }

  return (
    <>
      {trigger("phased_rollout")}
      {trigger("auto_disable")}
      {panel}
    </>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}
