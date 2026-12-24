import { useIsLocalDevSession } from "../../api/hooks/me";

/** Kept in sync with AppShell's `--eval-banner-h` reservation. */
export const EVAL_BANNER_HEIGHT_PX = 34;

export function LocalEvalBanner() {
  const localDev = useIsLocalDevSession();

  if (!localDev) {
    return null;
  }

  return (
    <div
      className="sticky top-0 z-50 truncate bg-yellow-tint px-4 text-center text-[12.5px] font-semibold text-tone-warn"
      role="status"
      style={{
        height: EVAL_BANNER_HEIGHT_PX,
        lineHeight: `${EVAL_BANNER_HEIGHT_PX}px`,
      }}
    >
      Local evaluation mode — authentication is disabled. Do not expose this
      deployment.
    </div>
  );
}
