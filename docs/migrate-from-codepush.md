# Migrating from CodePush

This guide is for teams running `react-native-code-push` — against App Center
CodePush, a standalone `code-push-server`, or one of its forks — who are moving
to Codemagic Patch. It covers the two things that change on your side:

1. [Client SDK migration](#1-client-sdk-migration) — swapping
   `react-native-code-push` for `@codemagic/react-native-patch`
2. [CLI usage differences](#2-cli-usage-differences) — moving from the
   `code-push` CLI (or `appcenter codepush`) to `cmpatch`

Server setup is a prerequisite, not part of this guide. See
[`docs/self-hosting-compose.md`](self-hosting-compose.md) for a production
self-host (the [Install guide](https://patch.codemagic.io/docs/install)
is the condensed version), or the
[local quickstart](local-evaluation.md) to evaluate on a
laptop first.

## The mental model carries over

Apps, deployments, deployment keys, `Staging`/`Production`, `release-react`,
target binary versions, mandatory releases, rollout percentages, promote, and
rollback all exist in Codemagic Patch and mean what you expect. The structural
differences worth knowing before you start:

- **Two base URLs instead of one server URL.** Devices fetch manifests and
  download artifacts directly from static storage / a CDN
  (`CodemagicPatchDownloadBaseUrl`), and report metrics to the API server
  (`CodemagicPatchApiUrl`). Your app configures both.
- **Client configuration lives in native resources.** There is no JavaScript
  API for server URLs or stored configuration. A default deployment key
  remains required in native config, and individual update checks can pass
  `deploymentKey` per call.
- **No OTA path across the migration.** Devices running the CodePush SDK can
  never receive a Codemagic Patch release — the swap ships as a regular
  store/binary release (see [§1.6](#16-ship-the-migration-as-a-binary-release)).
- **No server-side data import.** Apps, deployments, release history, and
  metrics are not migrated from a CodePush server. You recreate apps and
  deployments with the CLI and start a fresh release history.

## Prerequisites

- A running Codemagic Patch server you can reach.
- The `cmpatch` CLI installed and authenticated
  ([`cli/README.md`](../cli/README.md)):

  ```sh
  cmpatch init --skip-wire                # from the project root: signs in, creates the apps (Staging + Production), links the project
  cmpatch deployment list --app my-app    # note the new deployment keys
  ```

Use `--skip-wire` because the steps below remove CodePush and install Patch
explicitly; automatic wiring does not migrate an existing OTA integration.

Deployment key **values** are new — CodePush keys cannot be reused. Everywhere
this guide says "deployment key", use the value printed by
`cmpatch deployment list`.

## 1. Client SDK migration

### 1.1 Swap the package

```sh
yarn remove react-native-code-push
yarn add @codemagic/react-native-patch
cd ios && pod install
```

`pod install` is the CocoaPods step. In React Native's SwiftPM mode, run `npx react-native spm` instead; see [React Native SwiftPM mode](https://patch.codemagic.io/docs/setup/native-setup#ios-swiftpm).

Also remove CodePush-specific build wiring and add Patch's build metadata step:

- Android: delete the
  `apply from: "../../node_modules/react-native-code-push/android/codepush.gradle"`
  line from `android/app/build.gradle`.
- Run `cmpatch wire` (or use the Expo config plugin) to add Patch's build
  metadata step (`build-metadata.gradle` on Android and the Xcode run-script
  phase on iOS), which writes `CodemagicPatchBuild.json` (native fingerprint,
  embedded bundle hash, and build time) into each build.
- Any multi-deployment build-config machinery that swapped
  `CodePushDeploymentKey` per build type keeps working conceptually — it just
  writes the new resource names below instead.

### 1.2 Replace native configuration resources

| CodePush (strings.xml / Info.plist) | Codemagic Patch | Notes |
| --- | --- | --- |
| `CodePushDeploymentKey` | `CodemagicPatchDeploymentKey` | New value, from `cmpatch deployment list` |
| Android: `CodePushServerUrl`<br>iOS: `CodePushServerURL` | `CodemagicPatchApiUrl` **and** `CodemagicPatchDownloadBaseUrl` | One URL becomes two: API origin + artifact origin |
| `CodePushPublicKey` | `CodemagicPatchPublicKey` | Optional; only for client-side signature enforcement |

The full resource contract (which URL carries a path prefix, what the SDK
appends) is in [`client/README.md` §Configuration](../client/README.md#configuration)
— follow it as written; this table is only the rename map.

### 1.3 Replace the native bundle wiring

The wiring shape is the same as CodePush — swap the class:

- **Android** (`MainApplication`): `CodePush.getJSBundleFile()` →
  `CodemagicPatch.getJSBundleFile(applicationContext)`. Remove the existing
  `com.microsoft.codepush.react.CodePush` import and add
  `import io.codemagic.patch.CodemagicPatch` (with a trailing semicolon in
  Java).
- **iOS** (`AppDelegate`): `[CodePush bundleURL]` / `CodePush.bundleURL()` →
  `[CodemagicPatch bundleURL]` / `CodemagicPatch.bundleURL()`. In Swift,
  remove `import CodePush` and add `import CodemagicPatchClient`.

Use the per-RN-version snippets in
[`client/README.md` §Configuration](../client/README.md#configuration) — they
cover the RN 0.82+ `reactHost` form on Android and the Objective-C++
forward-declaration needed on RN ≤ 0.76 iOS templates. Expo apps skip this
section entirely and use the bundled config plugin instead
([`client/README.md` §Expo apps](../client/README.md#expo-apps)) — something
CodePush never offered first-party.

### 1.4 Migrate the JS integration

Replace the `codePush()` higher-order component (or decorator) with
`Patch.wrap()`, which renders the root immediately and calls `sync()` once it
has mounted:

```diff
- import codePush from "react-native-code-push";
+ import * as Patch from "@codemagic/react-native-patch";

- export default codePush({ installMode: codePush.InstallMode.ON_NEXT_RESUME })(App);
+ export default Patch.wrap(App, { installMode: Patch.InstallMode.ON_NEXT_RESUME });
```

`wrap()` defaults to `checkFrequency: "ON_APP_START"`. Set `"ON_APP_RESUME"`
to check on mount and foreground return. Use `Patch.CheckFrequency.ON_APP_RESUME` and `Patch.InstallMode.ON_NEXT_RESTART` for named constants; the underlying values remain strings.
There is no `MANUAL` option: use direct APIs without the wrapper for manual checks.
The wrapper does not look for `codePushStatusDidChange` / `codePushDownloadDidProgress`
methods on the root and shows no dialog; pass `onSyncComplete` for each check's final
status and failure reason, and use direct `sync()` for progress.

API mapping:

| `react-native-code-push` | `@codemagic/react-native-patch` | Notes |
| --- | --- | --- |
| `codePush(options)(App)` HOC | `Patch.wrap(App, options?)` | Mount and optional resume checks; no root-instance event hooks or dialog |
| `codePush.sync(options, statusCb, progressCb, mismatchCb)` | `sync(options?, onProgress?)` | Resolves to a final `{ status, failure }`; no per-transition status callback |
| `codePush.checkForUpdate(key?, mismatchCb?)` | `checkForUpdate(deploymentKey?)` | Accepts an optional per-call `deploymentKey`. Binary mismatch callback is replaced by `isStoreUpdateAvailable` / `latestBinaryVersion` on the result |
| `remotePackage.download(progressCb)` | `downloadUpdate(remotePackage, onProgress?)` | Module function, not a method on the package object |
| `localPackage.install(installMode, minBackgroundDuration)` | `installUpdate(localPackage, { installMode, minimumBackgroundDuration })` | |
| `codePush.notifyAppReady()` / `notifyApplicationReady()` | `notifyAppReady()` | `sync()` still calls it internally |
| `codePush.restartApp(onlyIfUpdateIsPending?)` | `restartApp(onlyIfUpdateIsPending?)` | |
| `codePush.allowRestart()` / `disallowRestart()` | `allowRestart()` / `disallowRestart()` | |
| `codePush.getUpdateMetadata(updateState?)` | `getRunningBundleUpdateMetadata()` | Returns only `{ label, packageHash, releaseNotes }` for the running OTA bundle (`null` on the embedded bundle). No `UpdateState` argument — `PENDING` / `LATEST` lookups are not exposed; `isNextVersionReady()` tells whether an installed update is waiting for the next reload, and `checkForUpdate()` returns remote package metadata |
| `codePush.clearUpdates()` | — | The server-driven `embedded-revert` action covers "return the fleet to the binary bundle" |
| `sync({ deploymentKey })` / HOC `deploymentKey` | `sync({ deploymentKey })` / `Patch.wrap(App, { deploymentKey })` | Pass `deploymentKey` per call. The SDK does not store `deploymentKey` between calls, so pass the same key on every update check. A default key remains required in native config ([§1.2](#12-replace-native-configuration-resources)). Disabling the latest release serves the previous enabled release for that binary version. Unlike CodePush, which kept the installed package when every release was disabled, Patch reverts to the embedded bundle when every release for that binary version in that deployment is disabled. See [Test a release in production with selected users](https://patch.codemagic.io/docs/using-patch/preparing-for-production#test-with-selected-users) |
| JS-side server config / stored key override (`setDeploymentKey`) | — | Server URLs and default config live in native resources ([§1.2](#12-replace-native-configuration-resources)). There is no stored key override |

Option and enum mapping:

- **`InstallMode`** — numeric enum → exported string-valued constants (e.g. `Patch.InstallMode.IMMEDIATE`). Existing string literals are also accepted: `"IMMEDIATE"`,
  `"ON_NEXT_RESTART"`, `"ON_NEXT_RESUME"`, `"ON_NEXT_SUSPEND"`. Defaults are
  unchanged from CodePush: `installMode` defaults to `ON_NEXT_RESTART`,
  `mandatoryInstallMode` to `IMMEDIATE`.
- **`minimumBackgroundDuration` is now in milliseconds** (CodePush used
  seconds). A carried-over `minimumBackgroundDuration: 300` now means 300 ms —
  multiply by 1000.
- **`SyncStatus`** — numeric enum → strings (`"up-to-date"`, `"update-installed"`,
  `"embedded-revert-applied"`, `"sync-in-progress"`, or `"error"`). `sync()`
  resolves to `{ status, failure }` (`SyncResult`), where `status` is one of
  those strings and `failure` is `{ code, message }` when `status` is `"error"`
  (or `null` otherwise).
- **`updateDialog` is gone.** The SDK never shows UI. Build your own prompt
  from `checkForUpdate()` metadata (`releaseNotes`, `isMandatory`) and drive
  the manual flow.
- **`checkFrequency` is a `wrap()` option.** Use `Patch.CheckFrequency.ON_APP_START`
  (default) or `Patch.CheckFrequency.ON_APP_RESUME`. For the old `MANUAL` policy,
  remove the wrapper, call `notifyAppReady()` after successful startup, and
  call `sync()` when the user requests a check.
- **New result kind: `embedded-revert`.** `checkForUpdate()` can return
  `{ action: "embedded-revert" }`, meaning the server wants the device back on
  the embedded bundle. `sync()` handles it automatically; a manual flow passes
  the result straight to `installUpdate()`.

The full API surface and option types live in
[`client/src/types.ts`](../client/src/types.ts).

### 1.5 Support floor

Codemagic Patch supports React Native 0.73+ (RN 0.73–0.75 on the Old
Architecture only; New Architecture support starts at RN 0.76) and Expo
SDK 52+ — see [`client/README.md` §Requirements](../client/README.md#requirements).
Apps on older RN versions must upgrade RN before (or with) the migration
binary.

### 1.6 Ship the migration as a binary release

The SDK swap itself cannot be delivered over the air. Plan the cutover as:

1. Ship a store/binary release containing `@codemagic/react-native-patch`,
   configured against your Patch server.
2. Keep the old CodePush server running (read-only is fine) until enough of
   the fleet has rotated onto the new binary — devices on old binaries still
   check the CodePush endpoint.
3. Publish subsequent OTA updates with `cmpatch release-react` targeting the
   new binary versions only.

Verify the integration end to end before shipping — the fastest loop is the
[on-device demo](../examples/on-device-demo/README.md), which runs the full
publish → sync → rollback cycle against the local evaluation stack
(`cmpatch selfhost local-eval`).

## 2. CLI usage differences

Install: `cmpatch` ships as `@codemagic/patch-cli`
([`cli/README.md`](../cli/README.md)). Legacy commands below are the
standalone `code-push` CLI's; `appcenter codepush` subcommands map the same
way.

### 2.1 Authentication and identity

| Legacy | `cmpatch` | Notes |
| --- | --- | --- |
| `code-push register` | — | Accounts come from the server's sign-in (GitHub, Bitbucket Cloud, or GitLab OAuth) or `cmpatch member invite` / `member provision` |
| `code-push login <serverUrl> --accessKey <key>` | `cmpatch login --server-url <url>` | In a terminal it first asks: browser sign-in (loopback redirect) or paste a token; `--token cm_pat_...` for headless machines |
| `code-push logout` | `cmpatch logout` | |
| `code-push whoami` | `cmpatch whoami` | |
| `code-push access-key add/ls/rm` | `cmpatch token create/list/revoke` | Token value shown once at creation |
| `code-push session ls/rm` | `cmpatch logout --all` | Revokes every session and API token on the signed-in account (no per-session list) |

Credentials are stored per server under `~/.codemagic-patch/`. `login` itself
does not set a default server URL — store it once with
`cmpatch config set server-url <url>` (or `cmpatch init`, or the
`CODEMAGIC_PATCH_SERVER_URL` environment variable) instead of passing
`--server-url` per command.

### 2.2 App and deployment management

| Legacy | `cmpatch` | Notes |
| --- | --- | --- |
| `code-push app add/ls/rename/rm` | `cmpatch app create/list/rename/remove` | `app create` seeds `Staging` + `Production`, same as CodePush. Also new: `app show`, `app setting` (e.g. `--require-code-signing`) |
| `code-push app transfer` | `cmpatch app transfer` | Destination by `--dest-team <name>` or `--dest-team-id <id>`; confirms unless `--yes` |
| `code-push collaborator add/ls/rm` | `cmpatch member add/invite/list/update/remove` | Team-scoped roles (`viewer`/`developer`/`admin`/`owner`) instead of per-app collaborators |
| `code-push deployment add/ls/rename/rm/clear` | `cmpatch deployment create/list/rename/remove/clear` | `deployment list` prints deployment keys; metrics live in `cmpatch deployment metrics` |
| `code-push deployment history` | `cmpatch deployment history` | Alias for `release list --include metrics --limit 50` |

### 2.3 Releasing

| Legacy | `cmpatch` | Notes |
| --- | --- | --- |
| `code-push release-react <app> <platform>` | `cmpatch release-react --app <app> --platform <ios\|android>` | Positionals become flags; see the flag map below |
| `code-push release <app> <contents> <targetBinaryVersion>` | `cmpatch release create` | Pre-built bundle via `--bundle-path` (directory, zip, or `.cmpatch` artifact). `--platform` is required unless `--fingerprint` is given or the named app records its platform; a `.cmpatch` carries its own target version and fingerprint, so those flags are rejected with it |
| `code-push release-expo` | — | `release-react` auto-detects Expo (`--bundler auto\|metro\|expo`) |
| `code-push release-native` | `cmpatch binary register --artifact <path>` | Registers a store binary's native fingerprint, build metadata, and embedded bundle (see also `binary list` / `binary remove`) |
| `code-push patch` | `cmpatch release patch` | Rollout, mandatory, description, target binary version |
| `code-push promote` | `cmpatch release promote` | |
| `code-push rollback` | `cmpatch release rollback` | |
| `code-push debug <platform>` | `cmpatch debug <ios\|android>` | Platform stays positional; streams device logs via `adb` / `xcrun` |
| — | `cmpatch release list/show/inspect`, `release disable/enable` | New: inspect worker status (`--wait`), pull a release from/back into static delivery |
| — | `cmpatch deployment metrics`, `cmpatch release metrics` | Replaces reading metrics off `deployment ls` |
| — | `cmpatch init`, `cmpatch context`, `cmpatch doctor`, `cmpatch fingerprint` | Project defaults wizard, effective-config dump, setup diagnosis, fingerprint tooling |

### 2.4 `release-react` flag map

| Legacy | `cmpatch release-react` | Notes |
| --- | --- | --- |
| `<appName>` positional | `--app` | Or a project default from `cmpatch init` |
| `<platform>` positional | `--platform` | Optional when the named app records its platform; required with `--deployment-id` alone or a two-app project config |
| `--deploymentName` / `-d` | `--deployment` | |
| `--targetBinaryVersion` / `-t` | `--target-binary-version` | Auto-detection from `Info.plist` / `build.gradle` is preserved when omitted |
| `--description` | `--release-notes` | |
| `--mandatory` / `-m` | `--mandatory` | |
| `--rollout` / `-r` | `--rollout-percentage` | |
| `--disabled` / `-x` | `--disabled` | |
| `--entryFile` | `--entry-file` | |
| `--gradleFile` | `--gradle-file` | |
| `--plistFile` | `--plist-file` | |
| `--plistFilePrefix` | `--plist-file-prefix` | |
| `--sourcemapOutput` | `--sourcemap-output` | `release create` names the same thing `--sourcemap` |
| `--privateKeyPath` | `--private-key-path` | Code signing parity |
| `--noDuplicateReleaseError` | `--no-duplicate-release-error` | Byte-identical duplicates are rejected by default, as before |
| — | `--allow-fingerprint-mismatch` | New safety override: use only after verifying that the OTA bundle is compatible with the recorded native binary fingerprint |
| `--useHermes` | `--hermes auto\|true\|false` | `auto` reads the project config |
| `--extraHermesFlags` | `--extra-hermes-flag` | Repeatable |
| `--extraBundlerOption` | `--bundler-args` | Repeatable; use `--bundler-args=--reset-cache` for values starting with a dash |
| `--xcodeProjectFile` | `--xcode-project-file` | With `--xcode-target-name` / `--build-configuration-name`, steers the `project.pbxproj` lookup that iOS version detection falls back to when `Info.plist` holds `$(MARKETING_VERSION)` |
| `--xcodeTargetName` | `--xcode-target-name` | |
| `--buildConfigurationName` | `--build-configuration-name` | |
| `--development`, `--bundleName`, `--outputDir`, `--podFile`, `--buildNumber` | — | Dropped: releases are production bundles with platform-standard names |
| — | `--bundler`, `--dry-run`, `--yes`, `--non-interactive`, `--format json\|table` | New |

### 2.5 Behavioral differences to expect

- **Fingerprints are mandatory.** The server rejects a release upload that
  carries no fingerprint, and there is no CLI flag to skip it.
  `release-react` always computes the native-project fingerprint (via
  `@expo/fingerprint`) and fails with a validation error when it can't — run
  from the project root or pass `--project-root`. `release create` computes it the
  same way, or accepts a precomputed value via `--fingerprint`. The
  fingerprint drives compatibility-based delivery across binary versions, a
  concept CodePush did not have.
- **Fingerprint disagreements require a separate decision.** The current CLI
  blocks an upload when its fingerprint differs from the value recorded for the
  target binary version. An interactive run can review both full fingerprints
  and approve a retry. CI, JSON output, `--non-interactive`, and `--yes` do not
  approve the disagreement; after verifying native compatibility, automation
  must pass `--allow-fingerprint-mismatch` explicitly.
- **Interactive mutation confirmation.** In a terminal, release-producing
  commands print their mutation context and require user confirmation; CI
  passes `--yes` to satisfy this general mutation check. It does not bypass the
  fingerprint-specific decision above.
- **Project defaults.** `cmpatch init` writes
  `codemagic-patch.config.json` (app, deployment, platform overrides), so CI
  invocations need fewer flags; explicit flags always win. `cmpatch context`
  shows the effective result.
- **Scriptable output.** Most commands accept `--format json|table`; piped
  output defaults to JSON, so the CLI is directly scriptable
  ([`cli/README.md` §Output formats](../cli/README.md#output-formats)).

The complete command list lives in the
[CLI command reference](https://patch.codemagic.io/docs/reference/cli-reference); run
`cmpatch help` or `cmpatch <command> --help` for full flag semantics.
