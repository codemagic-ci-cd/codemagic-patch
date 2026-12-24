export const CODEBLOCK =
  "relative overflow-auto rounded-md bg-inverse px-[18px] py-4 font-mono text-[12.5px]/[1.7] text-inverse-fg";

export const CODEBLOCK_COPY_BTN =
  "absolute right-[11px] top-[11px] grid h-[26px] w-7 place-items-center rounded-[7px] border-0 [transition:.13s] [&_svg]:size-[15px]";

export const CODEBLOCK_COPY_BTN_IDLE =
  "bg-[rgba(255,255,255,.09)] text-inverse-fg hover:bg-[rgba(255,255,255,.18)] hover:text-white";

export const CODEBLOCK_COPY_BTN_COPIED =
  "bg-[color-mix(in_srgb,var(--color-green)_25%,transparent)] text-code-ok";

export const CODEBLOCK_TOKEN = {
  cmd: "text-aqua",
  flag: "text-magenta",
  str: "text-code-str",
} as const;
