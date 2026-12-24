export const MENU =
  "absolute z-[60] mt-2 min-w-[248px] animate-pop rounded-[14px] border border-border bg-surface p-1.5 shadow-lg";

export const MENU_RIGHT = "right-0";

export const MENU_LABEL =
  "px-[11px] pb-[5px] pt-[9px] text-[12px] font-bold uppercase tracking-[.1em] text-fg-3";

export const MENU_SEP = "mx-1 my-1.5 h-px bg-border";

export const MENU_ITEM =
  "flex w-full items-center gap-[11px] rounded-sm border-0 bg-transparent px-[11px] py-[9px] text-left text-[15px] font-medium hover:bg-surface-2";

export const MENU_ITEM_TONE = {
  default: "text-fg",
  active: "text-blue",
  danger: "text-red",
  muted: "text-fg-3",
} as const;

/** Standard 17px item glyph; idle items tint it text-fg-3 explicitly. */
export const MENU_ICON = "size-[17px]";

/** Trailing checkmark on the active team row. */
export const MENU_CHECK = "ml-auto size-4 text-blue";

export const KEBAB = "relative";

export const KEBAB_BTN =
  "grid size-8 place-items-center rounded-sm border border-transparent bg-transparent text-fg-3 [transition:.13s] hover:bg-surface-3 hover:text-fg [&_svg]:size-[18px]";
