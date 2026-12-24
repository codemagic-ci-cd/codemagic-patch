export const PIN =
  "inline-flex items-center gap-[5px] rounded-[7px] px-2 py-[3px] text-[11.5px] font-bold [&_svg]:size-[13px]";

export const PIN_TONE = {
  mandatory: "bg-yellow-tint text-yellow",
  sign: "bg-green-tint text-green-deep",
} as const;

export type PinTone = keyof typeof PIN_TONE;
