export const CHIP =
  "inline-flex items-center gap-1.5 rounded-[6px] border px-3 py-1 text-[12px] font-semibold leading-4 [&_svg]:size-[13px]";

/** Tones; "neutral" is the bare `.chip` (surface-2 fill, visible border). */
export const CHIP_TONE = {
  neutral: "border-border bg-surface-2 text-fg-2",
  blue: "border-transparent bg-blue-tint text-blue",
  aqua: "border-transparent bg-aqua-tint text-tone-aqua",
  green: "border-transparent bg-green-tint text-green-deep",
  yellow: "border-transparent bg-yellow-tint text-tone-yellow",
  magenta: "border-transparent bg-magenta-tint text-tone-magenta",
  red: "border-transparent bg-red-tint text-red",
  slate: "border-transparent bg-slate-tint text-tone-slate",
} as const;

export type ChipTone = keyof typeof CHIP_TONE;
