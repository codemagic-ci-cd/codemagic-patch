# Build once, ship from anywhere: `.cmpatch` releases

This guide walks through building an over-the-air update as a self-describing
**`.cmpatch`** artifact and shipping it either by **dragging it onto the web
dashboard** or with a single CLI command. The build step needs no control-plane
access or credentials, and both upload paths send the same request — so you can
build on CI and let a teammate release from the browser without installing
anything.

## What is a `.cmpatch`?

A `.cmpatch` file is a zip container holding everything intrinsic to one build:

- `cmpatch.json` — the descriptor: platform, target binary version, fingerprint,
  the package hash, the (optional) code signature, baked-in policy defaults, and
  build provenance.
- `bundle.zip` — the release payload, carried **verbatim** so its package hash
  and signature stay valid.
- the sourcemap, when one was produced.

The deployment it targets is **not** baked in, and the policy values above are
baked in only as **defaults** — the effective policy (rollout %, mandatory,
disabled, release notes) is chosen at upload time, so one artifact can go to
any deployment.

## Step 1 — Build the artifact

```sh
cmpatch bundle --platform ios --target-binary-version 1.2.0
```

This bundles your app with no control-plane API and no token — the only network
access is a best-effort, unauthenticated fetch of base bytecode from the public
delivery origin, which degrades quietly offline and can be turned off with
`--base-bytecode off` — and writes `<project>.<platform>.cmpatch` in the
current directory. Useful flags:

- `--output <file.cmpatch>` — choose the output path.
- `--private-key-path <pem>` — code-sign the bundle; the signature travels inside
  the artifact and the private key never leaves your machine.
- `--sourcemap-output <path>` — include a sourcemap.
- `--rollout-percentage`, `--mandatory`, `--disabled`, `--release-notes`,
  `--no-duplicate-release-error` — **seed** the upload policy. These become the
  defaults the upload form/flags start from; they are always overridable later.
- `--bundler auto|metro|expo`, `--entry-file`, `--hermes`, `--extra-hermes-flag`
  — bundling controls, mirroring `release-react`.

The package hash and (if you signed) the signature are computed here, so the
artifact is tamper-evident from this point on.

`bundle` never aligns its Hermes bytecode with an embedded bundle registered
through `cmpatch binary register --artifact`, because it makes no API
call. A first release for a binary version built this way gets a larger patch
from the embedded bundle than one built with `release-react`, which aligns it.

## Step 2a — Upload from the web dashboard

1. Open the deployment you want to ship to.
2. Click **New release** (in the header, or in the centre of an empty release
   history). It requires the `release.deploy` role (developer or above).
3. The dialog first asks how to release — **Via CLI** (shows a pre-filled CLI
   command instead) or **Bundle upload**; pick **Bundle upload**.
4. Drag the `.cmpatch` onto the drop zone, or click to pick it.
5. Review the descriptor the dashboard reads back — platform, target version,
   fingerprint, whether it is code-signed, bundle size, and how it was built.
6. Edit the policy if needed (rollout %, release notes, mandatory, create
   disabled, ignore duplicate-release error). It starts from the artifact's
   baked-in defaults.
7. Click **Upload release**. You're taken to the new release as its worker job
   runs.

If the deployment already contains this exact content, the server flags a
duplicate; an **Upload anyway** button re-submits and records it deliberately.
If the app records a platform and the `.cmpatch` was built for the other
platform, the upload is blocked with a message.
If the artifact fingerprint differs from the fingerprint recorded for its
target binary version, the first upload is blocked before any release or job is
created. The dashboard shows the binary version, both complete fingerprints,
the stored source (`registered` or `inferred`), and the fingerprint engines
(noting when different engines computed them); register the store build with
`cmpatch binary register` if the stored value is wrong, or choose **Upload
anyway** to approve that mismatch and retry the same artifact. Each retry uses
a new idempotency key, and approvals are cleared when you choose another
artifact or leave the flow.

The deployment detail page also includes a **Binary versions** card listing
every recorded version with its embedded bundle, source, build number, who
registered it and when, and its current release, plus a pre-filled CLI command
builder and a Remove action that previews delivery changes before confirming.
For React Native apps it also shows each version's fingerprint and engine, and
the command builder writes `cmpatch binary register`; for Capacitor apps it
shows no fingerprint, a version only named by releases reads "not registered",
and the command builder writes `cmpatch-capacitor binary register`. The list
refreshes when you return to the browser tab, or from the card's refresh
button.

## Step 2b — Upload from the CLI

```sh
cmpatch release create \
  --bundle-path ./my-app.ios.cmpatch \
  --server-url https://<your-server> \
  --deployment-id <id> \
  --yes
```

Target the deployment with `--deployment-id`, or with `--app <name>
--deployment <name>`. The CLI must be authenticated — a stored `cmpatch login`
session, `--token cm_pat_...`, or the `CODEMAGIC_PATCH_TOKEN` environment
variable. `--yes` skips the interactive confirmation; in a terminal you can
drop it and confirm at the prompt, but CI/non-TTY runs fail without it. Point
`--bundle-path` at the `.cmpatch`. The build identity
— fingerprint, target binary version, signature, sourcemap — is read from the
descriptor, so you don't repeat them: `--target-binary-version`, `--fingerprint`,
`--private-key-path`, and `--sourcemap` are rejected with a `.cmpatch` to avoid a
mismatch, and `--platform` is ignored (the descriptor's platform is
authoritative and is checked against the app's recorded platform). You can still set upload-time policy:
`--rollout-percentage`, `--mandatory`, `--disabled`, `--release-notes`,
`--no-duplicate-release-error`; anything you omit falls back to the artifact's
baked-in defaults. Add `--dry-run` to preview without uploading.

The CLI also blocks a fingerprint mismatch by default. In an interactive run
without `--yes`, it prints the binary version plus both full fingerprints and
asks once whether to retry. `--yes`, `--non-interactive`, and JSON output never
approve the mismatch; they fail with a hint instead. After independently
checking the native compatibility, pass `--allow-fingerprint-mismatch` to make
that approval explicit in automation. This override omits the opt-in blocking
field, so uploading to an older server remains backward-compatible.

Before anything is sent, the CLI recomputes the bundle's package hash and checks
it against the descriptor, failing fast if the artifact was corrupted.

## How trust works

- The **server** treats the signature as opaque — it only checks that one is
  present when the app requires code signing.
- The **device** verifies the signature against the bundle when it applies the
  update.
- The **CLI** does the fail-fast package-hash check before upload. The
  dashboard only parses the descriptor; a corrupted artifact dropped in the
  browser is caught by the server's authoritative re-hash instead.

Both upload paths use the same multipart contract and opt into the same
server-enforced fingerprint safety check. Older clients that do not send the
new opt-in field retain the previous warning-only behavior.
