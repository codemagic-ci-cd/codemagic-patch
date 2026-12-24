// The accent strip uses a pseudo-element styled in app.css.
export const STAT =
  "stat-strip relative overflow-hidden rounded-lg border border-border bg-surface px-5 py-[18px] shadow-sm";

export const STAT_TOP =
  "flex items-center gap-[9px] text-[14px] font-semibold text-fg-2";

export const STAT_ICO_BASE =
  "grid size-[30px] place-items-center rounded-sm [&_svg]:size-[17px]";

/** Default accent skin; the caller injects `--accent…` inline (blue fallback). */
export const STAT_ICO_ACCENT =
  "bg-[var(--accent-tint,var(--color-blue-tint))] text-[var(--accent,var(--color-blue))]";

// The trailing unit (legacy `.stat__val small`, e.g. the success-rate "%") is a
// nested <small>: a descendant rule, not a co-applied class, so it never
// collides with the value's own size/weight (no-merge contract).
export const STAT_VAL =
  "mt-3 text-[32px] font-bold leading-none tracking-[-.03em] tabular-nums [&_small]:text-[16px] [&_small]:font-semibold [&_small]:text-fg-3";

export const STAT_META =
  "mt-[9px] flex items-center gap-1.5 text-[13px] text-fg-3";
