// Keep these Node-only tools out of the device runtime.

export { BUILD_TOOLS_CONTRACT_VERSION } from "./cli";
export {
  computeNativeFingerprint,
  type FingerprintPlatform,
  type NativeFingerprintResult,
} from "./calculator";

import { runCli } from "./cli";

if (typeof require !== "undefined" && require.main === module) {
  void runCli(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
