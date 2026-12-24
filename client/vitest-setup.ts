/**
 * Enable the codemagicPatch Vitest plugin so the native fake is installed before the SDK
 * loads.
 */
import { installPatchFake } from "./src/fake/vitest";

installPatchFake();
