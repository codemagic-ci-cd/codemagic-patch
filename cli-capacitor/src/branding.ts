// The user-facing product name in CLI prose, as in cli/src/branding.ts. Environment
// variables (`CODEMAGIC_PATCH_*`) are not brand prose — they stay as they are.
export const PRODUCT_NAME = "Codemagic Patch";

/** User-visible repository links must point at the public repo. */
export const SOURCE_REPO_URL = "https://github.com/codemagic-ci-cd/codemagic-patch";

/** What the user types; error messages that suggest a command spell it with this. */
export const CLI_NAME = "cmpatch-capacitor";
