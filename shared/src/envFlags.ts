/**
 * Non-empty env flag values other than `0` or `false` count as enabled
 * (used for `CI`, `CMPATCH_NO_UPDATE_CHECK`, and `NO_UPDATE_NOTIFIER`).
 */
export function isEnabled(value: string | undefined): boolean {
  return (
    value !== undefined &&
    value !== "" &&
    value !== "0" &&
    value.toLowerCase() !== "false"
  );
}

/**
 * The repo-wide `DO_NOT_TRACK` rule (matching install.sh, localNgrok and
 * installSurvey): `1` or `true`, trimmed, any case.
 */
export function isDoNotTrack(value: string | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}
