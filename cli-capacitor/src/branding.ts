// The user-facing product name in CLI prose, as in cli/src/branding.ts. Environment
// variables (`CODEMAGIC_PATCH_*`) are not brand prose — they stay as they are.
export const PRODUCT_NAME = "Codemagic Patch";

/** The public hosted control plane. `login` offers it when nothing names a server. */
export const HOSTED_SERVER_URL = "https://ota.codemagicpatch.dev";

/** User-visible repository links must point at the public repo. */
export const SOURCE_REPO_URL = "https://github.com/codemagic-ci-cd/codemagic-patch";

/** The published docs site; page links derive from this base. */
export const PATCH_DOCS_SITE_URL = "https://patch.codemagic.io/docs";

/** Self-hosted server upgrade guide (R31: never names another CLI). */
export const SERVER_UPGRADE_DOCS_URL = `${PATCH_DOCS_SITE_URL}/setup/ongoing-maintenance#upgrades`;

/** What the user types; error messages that suggest a command spell it with this. */
export const CLI_NAME = "cmpatch-capacitor";
