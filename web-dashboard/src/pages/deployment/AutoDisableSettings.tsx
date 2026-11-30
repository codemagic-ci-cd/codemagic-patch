import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { HttpProblemError } from "../../api/problem";
import { useUpdateDeployment } from "../../api/hooks/deployments";
import { toAutoDisableWire } from "../../api/wire";
import { PATCH_DOCS_SITE_URL } from "../../branding";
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
  type AutoDisableDraftField,
} from "../../model/autoDisable";
import type { Deployment } from "../../model/deployment";

const PANEL_GAP = 8;
const VIEWPORT_INSET = 8;
const DOCS_URL = `${PATCH_DOCS_SITE_URL}/using-patch/production-control#auto-disable-a-bad-release`;

export function AutoDisableSettings({
  canManage,
  deployment,
  manageTip,
}: {
  canManage: boolean;
  deployment: Deployment;
  manageTip: string | undefined;
  /** The releases the page already loaded, newest first, with their metrics. */
}) {
  const update = useUpdateDeployment();
  // The form while the panel is open; null when it is closed.
  const [draft, setDraft] = useState<AutoDisableDraft | null>(null);
  const [pos, setPos] = useState<{
    left: number;
    maxHeight: number;
    top: number;
  } | null>(null);
  const [invalid, setInvalid] = useState<{
    field: AutoDisableDraftField;
    message: string;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const open = draft !== null;
  const parsed = draft === null ? null : parseAutoDisableDraft(draft, deployment.autoDisable);
  const dirty =
    parsed !== null &&
    (!parsed.ok || !isAutoDisablePolicyEqual(parsed.value, deployment.autoDisable));
  const disabled = !canManage || update.isPending;

  const closeAndReset = useCallback(() => {
    setInvalid(null);
    setSaveError(null);
    setDraft(null);
  }, []);

  const edit = (patch: Partial<AutoDisableDraft>) => {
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
      left = Math.min(
        left,
        window.innerWidth - VIEWPORT_INSET - panelWidth,
      );
      left = Math.max(VIEWPORT_INSET, left);
      const roomBelow = window.innerHeight - rect.bottom - PANEL_GAP - VIEWPORT_INSET;
      const roomAbove = rect.top - PANEL_GAP - VIEWPORT_INSET;
      const openBelow = !(panelHeight > roomBelow && roomAbove > roomBelow);
      const top = openBelow
        ? rect.bottom + PANEL_GAP
        : Math.max(VIEWPORT_INSET, rect.top - PANEL_GAP - panelHeight);
      const maxHeight = Math.max(
        160,
        openBelow ? roomBelow : roomAbove,
      );
      setPos({ left, maxHeight, top });
    };
    updatePosition();
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [open]);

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
  }, [closeAndReset, dirty, open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeAndReset();
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeAndReset, open]);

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
        body: { auto_disable: toAutoDisableWire(parsed.value) },
      },
      {
        onSuccess: closeAndReset,
        onError: (err) => {
          setSaveError(
            err instanceof HttpProblemError
              ? (err.detail ?? err.message)
              : err instanceof Error
                ? err.message
                : "Could not save auto-disable settings.",
          );
        },
      },
    );
  };

  const numberField = (
    field: AutoDisableDraftField,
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
  ) =>
    draft === null ? null : (
      <label className={FIELD}>
        <span className={FIELD_LABEL}>{label}</span>
        <input
          className={`${INPUT} ${invalid?.field === field ? INPUT_STATE.invalid : INPUT_STATE.normal}`}
          type={props.type ?? "number"}
          inputMode={props.inputMode ?? "decimal"}
          max={props.max}
          min={props.min}
          placeholder={props.placeholder}
          step={props.step}
          value={draft[field]}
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
        aria-label={`Auto-disable settings for ${deployment.name}`}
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
          <p className="mb-3 text-[12.5px] leading-snug text-fg-3">
            Checks the newest published release about every five minutes. Only
            crash rollbacks count; other failures such as network errors are
            excluded.{" "}
            <a href={DOCS_URL} target="_blank" rel="noreferrer" className="underline">
              Learn more
            </a>
          </p>
          <div className="mb-4 flex items-center justify-between gap-[14px]">
            <div>
              <div className="text-[13.5px] font-bold">Enable auto-disable</div>
              <div className="text-[12.5px] text-fg-3">
                Applies only to this deployment.
              </div>
            </div>
            <span className="tip" data-tip={manageTip}>
              <label className={TOGGLE}>
                <input
                  type="checkbox"
                  className={TOGGLE_INPUT}
                  checked={draft?.enabled ?? false}
                  disabled={disabled}
                  onChange={(event) => edit({ enabled: event.target.checked })}
                  aria-label="Enable auto-disable"
                />
                <span className={TOGGLE_TRACK} />
              </label>
            </span>
          </div>
          {numberField(
            "warningThresholdPercent",
            "Warning threshold (%)",
            "Sends release.health_alert once per release (requires an active webhook subscribed to it). Leave blank to turn off.",
            { inputMode: "decimal", placeholder: "Off", type: "text" },
          )}
          {numberField(
            "disableThresholdPercent",
            "Disable threshold (%)",
            "Disables the release automatically. Leave blank to turn off.",
            { inputMode: "decimal", placeholder: "Off", type: "text" },
          )}
          {numberField(
            "minReports",
            "Minimum reports",
            null,
            { inputMode: "numeric", min: 1, step: 1 },
          )}
          {numberField(
            "minAgeMinutes",
            "Minimum age (minutes)",
            "Time since publish or re-enable.",
            { inputMode: "numeric", min: 0, step: 1 },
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

  return (
    <>
      <button
        type="button"
        className={buttonVariants({ intent: "ghost", size: "sm" })}
        ref={buttonRef}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        onClick={() => {
          if (open) {
            if (!dirty) {
              closeAndReset();
            }
            return;
          }
          setDraft(toAutoDisableDraft(deployment.autoDisable));
        }}
      >
        Auto-disable
        <span
          className={
            deployment.autoDisable.enabled ? "text-tone-success" : "text-fg-3"
          }
        >
          {deployment.autoDisable.enabled ? "On" : "Off"}
        </span>
        <Chevron open={open} />
      </button>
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
