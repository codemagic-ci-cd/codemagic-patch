/**
 * Jest resets modules without clearing the global fake. Install each seed before loadSdk so
 * the previous SDK's pending activation timer is cancelled.
 */

import type { Spec } from "../NativeCodemagicPatch";
import { createPatchFake, patchFakeNativeModule } from "./createPatchFake";
import type { PatchFake, PatchFakeSeed } from "./types";

export type {
  PatchFake,
  PatchFakeMethod,
  PatchFakeSeed,
  PatchFakeServer,
  PatchInstalledPackageSeed,
  PatchPackageSeed,
  PatchReleaseSeed,
} from "./types";

// The subset of the Jest object this adapter uses. Jest hands `jest` to every
// module it loads, so this is a free variable at runtime, not an import.
interface JestRuntime {
  mock(moduleName: string, factory: () => unknown): unknown;
  requireActual<T = unknown>(moduleName: string): T;
  resetModules(): unknown;
}
declare const jest: JestRuntime;

/**
 * Shared with `jest-setup.js` through this module's build output. The registry
 * mock reads `nativeModule` from here on every lookup, so whichever copy of
 * this adapter installed the fake (the `dist` one from `jest-setup`, or the
 * TypeScript source under the `react-native` condition) serves it.
 */
interface JestFakeState {
  registryMocked: boolean;
  nativeModule: Spec | null;
  /** Cancels the pending `ON_NEXT_SUSPEND` timer of the SDK the last `loadSdk()` imported. */
  disposeSdk: (() => void) | null;
}

const STATE_KEY = "__codemagicPatchJestFake";

function fakeState(): JestFakeState {
  const scope = globalThis as unknown as Record<string, JestFakeState | undefined>;
  let state = scope[STATE_KEY];
  if (!state) {
    state = { registryMocked: false, nativeModule: null, disposeSdk: null };
    scope[STATE_KEY] = state;
  }
  return state;
}

interface TurboModuleRegistryModule {
  get(name: string): unknown;
  getEnforcing(name: string): unknown;
}

function mockTurboModuleRegistry(): void {
  const state = fakeState();
  if (state.registryMocked) {
    return;
  }
  // Mock just the registry so other TurboModules keep the consumer's preset. The alias
  // prevents babel-jest from hoisting the factory before its dependencies.
  const mockJest = jest;
  mockJest.mock("react-native/Libraries/TurboModule/TurboModuleRegistry", () => {
    const actual = mockJest.requireActual<TurboModuleRegistryModule>(
      "react-native/Libraries/TurboModule/TurboModuleRegistry",
    );
    const current = (name: string): Spec | null =>
      name === "NativeCodemagicPatch"
        ? ((globalThis as unknown as Record<string, JestFakeState | undefined>)[STATE_KEY]
            ?.nativeModule ?? null)
        : null;
    return {
      ...actual,
      get: (name: string) => current(name) ?? actual.get(name),
      getEnforcing: (name: string) => current(name) ?? actual.getEnforcing(name),
    };
  });
  state.registryMocked = true;
}

/**
 * Make `seed` the native state the SDK sees, replacing any earlier fake. Only
 * SDK instances imported after this call use it: call it before importing the
 * app graph, or follow it with `loadSdk()`.
 */
export function installPatchFake(seed: PatchFakeSeed = {}): PatchFake {
  const fake = createPatchFake(seed);
  mockTurboModuleRegistry();
  fakeState().nativeModule = patchFakeNativeModule(fake);
  return fake;
}

/**
 * Reset Jest's module registry and import a fresh SDK, which hydrates from the
 * current fake. Modules that import the SDK must be required again after this
 * to share the fresh instance.
 */
export async function loadSdk(): Promise<typeof import("../index")> {
  const state = fakeState();
  if (!state.nativeModule) {
    throw new Error(
      "loadSdk: no Codemagic Patch fake is installed. Call installPatchFake() or add @codemagic/react-native-patch/jest-setup to setupFiles.",
    );
  }
  state.disposeSdk?.();
  state.disposeSdk = null;
  jest.resetModules();
  // `require`, not `import()`: Jest only runs dynamic import in CommonJS
  // modules with --experimental-vm-modules.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sdk = require("../index") as typeof import("../index");
  // Same fresh registry, so this is the runtime the SDK above runs on.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const runtime = require("../runtime") as typeof import("../runtime");
  state.disposeSdk = runtime.clearSuspendActivationTimer;
  return sdk;
}
