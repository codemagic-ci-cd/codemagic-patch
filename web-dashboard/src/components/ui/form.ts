// Keep border and shadow classes in INPUT_STATE so normal and invalid styles cannot compete.
export const FIELD = "mb-4 block";

export const FIELD_LABEL = "mb-[7px] block text-[14px] font-semibold text-fg";

export const FIELD_HINT = "mt-[7px] text-[13px] text-fg-3";

/** Validation message: plain red text directly under its field, no icon. */
export const FIELD_ERR = "mt-[7px] block text-[13px] text-red";

export const INPUT =
  "w-full rounded-control border bg-surface px-[13px] py-2.5 text-[15px] text-fg [font-family:inherit] [transition:.15s] placeholder:text-fg-faint focus:outline-none";

export const INPUT_STATE = {
  normal: "border-border-strong focus:border-blue focus:shadow-glow",
  invalid: "border-red shadow-[0_0_0_4px_var(--color-red-tint)]",
} as const;

export const SELECT_EXTRA = "appearance-none pr-[38px]";

export const TEXTAREA_EXTRA = "min-h-[84px] resize-y leading-[1.55]";

export const TOGGLE =
  "relative inline-flex cursor-pointer items-center gap-[11px] text-[15px] font-medium";

export const TOGGLE_INPUT = "peer absolute opacity-0";

export const TOGGLE_TRACK =
  "relative h-6 w-[42px] flex-none rounded-pill bg-border-strong [transition:.2s] after:absolute after:left-[3px] after:top-[3px] after:size-[18px] after:rounded-pill after:bg-thumb after:shadow-sm after:content-[''] after:[transition:.2s] peer-checked:bg-blue peer-checked:after:translate-x-[18px] peer-focus-visible:shadow-glow";

// Slider thumbs need browser-specific pseudo-elements in app.css.
export const SLIDER =
  "slider h-[7px] w-full appearance-none rounded-pill bg-surface-3 outline-none";

export const RADIO_CARD =
  "flex cursor-pointer gap-3 rounded-md border p-3.5 [transition:.15s] [&_input]:mt-0.5 [&_input]:accent-blue";

export const RADIO_CARD_STATE = {
  idle: "border-border-strong hover:border-blue",
  sel: "border-blue bg-blue-tint shadow-glow",
} as const;

/** Legacy `.radio-card .rc-title`. */
export const RC_TITLE = "text-[15px] font-bold";

/** Legacy `.radio-card .rc-desc`. */
export const RC_DESC = "mt-[3px] text-[13px] text-fg-2";
