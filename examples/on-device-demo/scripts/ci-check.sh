#!/usr/bin/env bash
# Run without an emulator after SDK or dependency changes. Pass --android-release to check
# embedded bundle wiring with the Android SDK. Verify OTA updates on a device.
set -euo pipefail
cd "$(dirname "$0")/.."

# Prefer the CLI used in the walkthrough. A clean CI checkout can use the repository build.
if command -v cmpatch >/dev/null 2>&1; then
  CMPATCH=(cmpatch)
elif [ -f ../../cli/dist/cmpatch.js ]; then
  CMPATCH=(node ../../cli/dist/cmpatch.js)
else
  echo "error: no cmpatch CLI available." >&2
  echo "  either run ../../scripts/local-eval/up.sh (installs it globally)," >&2
  echo "  or build the repo CLI: (cd ../.. && yarn install && yarn workspace @codemagic/patch-cli build)" >&2
  exit 1
fi

echo "==> yarn install --immutable"
yarn install --immutable

echo "==> typecheck"
yarn typecheck

echo "==> cmpatch bundle (ios) — exercises Metro + Hermes + fingerprint"
OUT_DIR="$(mktemp -d)"
trap 'rm -rf "$OUT_DIR"' EXIT
"${CMPATCH[@]}" bundle --platform ios --output "$OUT_DIR/ios.cmpatch"

echo "==> cmpatch bundle (android)"
"${CMPATCH[@]}" bundle --platform android --output "$OUT_DIR/android.cmpatch"

if [ "${1:-}" = "--android-release" ]; then
  echo "==> android assembleRelease"
  (cd android && ./gradlew assembleRelease)
fi

echo "OK"
