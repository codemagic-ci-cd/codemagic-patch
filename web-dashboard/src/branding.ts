export const PRODUCT_NAME = "Codemagic Patch";
export const SDK_DISPLAY_NAME = "Codemagic Patch SDK";
export const SOURCE_REPO_URL =
  "https://github.com/codemagic-ci-cd/codemagic-patch";
export const PATCH_DOCS_SITE_URL = "https://patch.codemagic.io/docs";

/** Public agent-skills marketplace package (Codemagic's skills repo). */
export const CODEMAGIC_SKILLS_REPO = "codemagic-ci-cd/codemagic-skills";

export const PATCH_REACT_NATIVE_SETUP_SKILL = "patch-react-native-setup";
export const PATCH_CAPACITOR_SETUP_SKILL = "patch-capacitor-setup";

export type SkillsFramework = "react-native" | "capacitor";

/** Paste-to-agent prompt; keep in sync with docs-site PatchSkillInstall. */
export function skillsInstallPromptFor(framework: SkillsFramework): string {
  const skill =
    framework === "capacitor"
      ? PATCH_CAPACITOR_SETUP_SKILL
      : PATCH_REACT_NATIVE_SETUP_SKILL;
  return `Install the ${skill} skill from ${CODEMAGIC_SKILLS_REPO}`;
}
