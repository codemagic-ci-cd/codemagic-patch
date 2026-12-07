# `@codemagic/patch-server`

Control-plane server for Codemagic Patch.

This package owns the API surface, release orchestration, and worker execution
path that produces OTA artifacts for the data plane. Supported self-hosting
runs API routes and worker logic together in `MODE=all`. Split deployments with
separate API and worker services are a work in progress.

## Requirements

- Node.js `>= 22.20.0`
- Yarn `4.12.0` via Corepack
- Docker Desktop or another local Docker runtime for running local Postgres and Silo

The minimum Node version is declared via the `engines` field in the root `package.json`; Yarn is pinned via Corepack (the `packageManager` field). The published Docker images build on a fixed `node:22.23.5-alpine` base for reproducibility.

## Deployment Guides

For deployment, see [`docs/self-hosting-compose.md`](../docs/self-hosting-compose.md)
(Docker Compose, driven by `cmpatch selfhost install`) or the
[Install guide](https://patch.codemagic.io/docs/install#fly) (Fly.io via
`cmpatch selfhost install --fly`). Operators bringing their own platform can
consult the unsupported reference at
[`docs/custom-deployment.md`](../docs/custom-deployment.md).

## Install

From the repository root:

```bash
corepack enable
yarn install
```

## Run The Server Locally

API-capable modes (`MODE=all` and `MODE=api`) **require OAuth** — the
server refuses to boot without `GITHUB_OAUTH_CLIENT_ID`,
`BITBUCKET_OAUTH_CLIENT_ID`, or `GITLAB_OAUTH_CLIENT_ID`. Run Postgres, then start
the server with the OAuth env configured. From the repository root:

```bash
DATABASE_URL=postgresql://codemagic_patch:codemagic_patch@127.0.0.1:55432/codemagic_patch_test \
WORKER_SHARED_SECRET=replace-with-at-least-32-characters \
GITHUB_OAUTH_CLIENT_ID=<github-oauth-app-client-id> \
GITHUB_OAUTH_CLIENT_SECRET=<github-oauth-app-client-secret> \
OAUTH_CLI_AUTH_SECRET=<32+-char-random-secret> \
INITIAL_ADMIN_EMAILS=admin@example.com \
yarn workspace @codemagic/patch-server dev
```

Runtime defaults:

- `MODE=all`
- `HOST=0.0.0.0`
- `PORT=3000`
- `LOGGER=true`

### Health Endpoints

API-capable modes (`MODE=all` and `MODE=api`) expose two unauthenticated
health routes:

- `GET /health` — liveness. Always returns `200` with `{ "ok": true, "mode": "<mode>" }`
  while the process is up; it checks no dependencies, so container healthchecks
  and restart policies do not flap on transient database hiccups.
- `GET /health/ready` — readiness. Runs a time-bounded `SELECT 1` against
  Postgres and returns `200` with `{ "ok": true, "mode": "<mode>", "checks": { "db": "ok" } }`
  when the database is reachable, or `503` with `"db": "error"` otherwise. Use
  this for load-balancer/Kubernetes readiness probes. Like `/health`, the route
  is unauthenticated; it reveals only database up/down state.

`MODE=all` exposes registered `/v1` control-plane routes. People authenticate
through **browser OAuth sign-in** (the dashboard and `cmpatch login` share
it); machines/CI authenticate with personal
API tokens (`cm_pat_...`) stored as one-way hashes in Postgres and sent as
`Authorization: Bearer <token>`. `WORKER_SHARED_SECRET` must be non-empty after
trimming and at least 32 characters long when worker capabilities are enabled in
`MODE=all`.

The GitHub OAuth app needs an **Authorization callback URL**
(`https://<host>/auth/callback`) and a client secret. `GITHUB_OAUTH_SCOPES`
defaults to `read:user user:email`; `GITHUB_OAUTH_BASE_URL` and
`GITHUB_API_BASE_URL` default to GitHub.com. Bitbucket uses
`BITBUCKET_OAUTH_CLIENT_ID` / `BITBUCKET_OAUTH_CLIENT_SECRET` (consumer with
the account + email scopes); GitLab uses `GITLAB_OAUTH_CLIENT_ID` /
`GITLAB_OAUTH_CLIENT_SECRET` (application with the `read_user` scope,
`GITLAB_OAUTH_BASE_URL` defaulting to `https://gitlab.com`). For custom deployments, provide the
same environment variables through your platform's secret/config system.

### First admin

There is no token-minting bootstrap step. The single team is provisioned on boot
as the fixed `default-team` (the name is not configurable); team creation is removed from
the CLI and dashboard. The first admin account is created the first time an email
listed in `INITIAL_ADMIN_EMAILS` signs in via OAuth (it is allowed past
invite-only registration). That email must match the **verified** primary email
of the admin's GitHub, Bitbucket, or GitLab account — that first sign-in also makes the admin the
team's owner:

```bash
cmpatch login --server-url http://localhost:3000
```

To grant an existing user owner access to an already-seeded or internally created
team, the resource-level grant command still exists:

```bash
DATABASE_URL=postgresql://codemagic_patch:codemagic_patch@127.0.0.1:55432/codemagic_patch_test \
yarn workspace @codemagic/patch-server auth:grant-team-owner \
  --team-id team_abc \
  --email admin@example.com
```

Useful variants:

```bash
PORT=4000 DATABASE_URL=postgresql://codemagic_patch:codemagic_patch@127.0.0.1:55432/codemagic_patch_test WORKER_SHARED_SECRET=replace-with-at-least-32-characters yarn workspace @codemagic/patch-server dev
LOGGER=false DATABASE_URL=postgresql://codemagic_patch:codemagic_patch@127.0.0.1:55432/codemagic_patch_test WORKER_SHARED_SECRET=replace-with-at-least-32-characters yarn workspace @codemagic/patch-server dev
```

Team/app/deployment management handlers are part of the API-capable runtime. In
the supported auth path, user-backed principals get owner membership on new
teams and route access is filtered by membership/RBAC.

Example release read:

```bash
curl -H "Authorization: Bearer ${CODEMAGIC_PATCH_TOKEN}" \
  http://127.0.0.1:3000/v1/releases/rel_123
```

Example release history:

```bash
curl -H "Authorization: Bearer ${CODEMAGIC_PATCH_TOKEN}" \
  "http://127.0.0.1:3000/v1/deployments/dpl_123/releases?limit=50&offset=0"
```

The release-history API supports `limit`, `offset`, `binary_version`, `binary_version_prefix`, and `include=metrics` (which attaches per-release counters read from the dedicated metric read pool).

Useful optional environment variables beyond the defaults:

- `PUBLIC_API_URL`: bare origin (`https://api.example.com`) returned as `api_url` by `GET /v1/sdk-config` when the CLI and SDKs reach the API at a different host than the dashboard.
- `DATABASE_MAX_CONNECTIONS`: main Postgres pool size per process (default `10`; the server also opens a dedicated 2-connection pool for metric reads).

Low-level API example (team creation; self-hosted installs use the pre-provisioned `default-team`):

```bash
curl -X POST http://127.0.0.1:3000/v1/teams \
  -H "Authorization: Bearer ${CODEMAGIC_PATCH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"name":"example-team"}'
```

Example API token creation for the authenticated user:

```bash
curl -X POST http://127.0.0.1:3000/v1/auth/tokens \
  -H "Authorization: Bearer ${CODEMAGIC_PATCH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"display_name":"ci-main","expires_in_days":90}'
```

OTA manifest and download URLs are data-plane download URLs (object storage, optionally fronted by a CDN). They are
not protected by control-plane bearer tokens. Current user auth supports
DB-backed personal API tokens and OAuth session access tokens. The built-in
provider paths are GitHub, Bitbucket, and GitLab browser sign-in (shared by the
dashboard and `cmpatch login`); full user administration remains deferred.

## Storage Adapters

The server selects an object storage backend at boot via the `STORAGE_ADAPTER` environment variable.

| Value              | Description                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| `memory` (default) | In-memory map. Loses all data on restart. Suitable for tests and quick local exploration.                |
| `s3`               | S3-compatible backend (AWS S3, Silo, Cloudflare R2, etc.). Requires `S3_*` environment variables below. |
| `gcs`              | Native Google Cloud Storage backend. Requires public/internal GCS buckets and Application Default Credentials. |

When `STORAGE_ADAPTER=s3` is set:

| Variable                 | Required | Default                     | Notes                                                                                                                                                                              |
| ------------------------ | -------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`        | yes      | —                           | Client-facing base URL for public artifact keys. Required for `s3` because the API server does not serve OTA artifacts.                                                            |
| `S3_BUCKET`              | yes      | —                           | Bucket holding published artifacts (and staging objects when `S3_INTERNAL_BUCKET` is unset).                                                                                       |
| `S3_INTERNAL_BUCKET`     | no       | —                           | Optional private bucket for `_internal/` staging and upload objects so they stay separate from the public `S3_BUCKET`.                                                             |
| `S3_REGION`              | no       | `us-east-1`                 | AWS region or any region literal accepted by the backend. Silo ignores it.                                                                                                         |
| `S3_ENDPOINT`            | no       | —                           | Custom endpoint URL. Required for Silo / R2 / non-AWS backends.                                                                                                                    |
| `S3_FORCE_PATH_STYLE`    | no       | `false`                     | Set to `true` for Silo and other backends without virtual-host-style addressing.                                                                                                   |
| `S3_ACCESS_KEY_ID`       | no       | —                           | Static access key. Set together with `S3_SECRET_ACCESS_KEY` or omit both to use the AWS SDK's default credential chain. The server refuses to start if only one of the two is set. |
| `S3_SECRET_ACCESS_KEY`   | no       | —                           | Static secret key. Must be set together with `S3_ACCESS_KEY_ID`.                                                                                                                   |
| `MANIFEST_CACHE_CONTROL` | no       | derived from `DELIVERY_ADAPTER` | Cache policy applied to mutable `manifest.json` and `meta.json` uploads.                                                                                                           |

Example (Silo running on `localhost:9000`):

```bash
STORAGE_ADAPTER=s3 \
PUBLIC_BASE_URL=http://localhost:9000/codemagic-patch \
S3_ENDPOINT=http://localhost:9000 \
S3_BUCKET=codemagic-patch \
S3_FORCE_PATH_STYLE=true \
S3_ACCESS_KEY_ID=minio \
S3_SECRET_ACCESS_KEY=minio12345 \
yarn workspace @codemagic/patch-server dev
```

When `STORAGE_ADAPTER=gcs` is set:

| Variable                 | Required | Default                     | Notes                                                                                                                                                 |
| ------------------------ | -------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`        | yes      | —                           | Client-facing base URL for public artifact keys. For direct GCS delivery, use `https://storage.googleapis.com/<public-bucket>`.                       |
| `GCS_PUBLIC_BUCKET`      | yes      | —                           | Bucket for public OTA manifests, bundles, patches, and `meta.json`.                                                                                   |
| `GCS_INTERNAL_BUCKET`    | yes      | —                           | Bucket for `_internal/*` upload staging and worker-private artifacts. Must differ from `GCS_PUBLIC_BUCKET`.                                            |
| `MANIFEST_CACHE_CONTROL` | no       | derived from `DELIVERY_ADAPTER` | Cache policy applied to mutable `manifest.json` and `meta.json` uploads.                                                                              |

The GCS adapter uses the native `@google-cloud/storage` client and Application
Default Credentials. On GCP this normally means the Compute Engine service
account; locally use `GOOGLE_APPLICATION_CREDENTIALS` or `gcloud auth
application-default login` for manual GCS runs.

Example (direct GCS delivery for a custom or maintainer-operated deployment):

```bash
STORAGE_ADAPTER=gcs \
PUBLIC_BASE_URL=https://storage.googleapis.com/codemagic-patch-public \
GCS_PUBLIC_BUCKET=codemagic-patch-public \
GCS_INTERNAL_BUCKET=codemagic-patch-internal \
yarn workspace @codemagic/patch-server dev
```

### Serving artifacts from object storage

Object storage adapters only handle object persistence. The URL surfaced in
client manifests is still produced by `DeliveryAdapter`, which currently
concatenates `PUBLIC_BASE_URL` with the raw storage key. `PUBLIC_BASE_URL` is
required for S3/GCS-backed runtimes because the API server does not serve
manifests or artifacts.

For S3-compatible single-bucket deployments, two operational concerns still
matter before pointing clients at a real S3 or Silo deployment:

1. **`_internal/` keys must not be reachable through `PUBLIC_BASE_URL`.** The bucket holds both public release artifacts (`{deployment_key}/{binary_version}/...`) and private staging / worker-internal objects under `_internal/`. Exposing the bucket root directly leaks those internal objects. Use one of:
   - a reverse proxy in front of the bucket that only forwards public-prefix paths and rejects `_internal/*`, or
   - a bucket policy / CDN rule that explicitly denies anonymous reads under `_internal/*` (recommended; example below).
2. **Mutable JSON cache behavior follows the delivery topology.** The worker uploads `manifest.json` and `meta.json` with `Cache-Control: no-cache, must-revalidate` under `DELIVERY_ADAPTER=base-url`, whose purge is a no-op, and `public, max-age=0, s-maxage=300, must-revalidate` under `cloudflare`/`cloudfront`, where clients still revalidate while a shared cache has a five-minute bound that complements best-effort purge. `MANIFEST_CACHE_CONTROL` overrides either.

For GCS, the intended safety boundary is two buckets: `GCS_PUBLIC_BUCKET`
receives only public OTA keys, while `GCS_INTERNAL_BUCKET` receives `_internal/*`
staging and worker-private keys. Point `PUBLIC_BASE_URL` at the public bucket
only, and grant anonymous object reads only there if direct public bucket
delivery is desired.

#### Recommended bucket policy (option 1.b)

The dev stack at [`docker-compose.dev.yml`](../docker-compose.dev.yml) ships a working reference at [`examples/local-dev/minio-bucket-policy.json`](../examples/local-dev/minio-bucket-policy.json). That file hard-codes the literal bucket name `codemagic-patch` because that is what the dev compose creates; **for any other bucket you must replace `codemagic-patch` in both `Resource` ARNs before applying** (or use the parametrized template below). The same policy shape works on AWS S3, Silo, Cloudflare R2, and any backend that evaluates IAM-style policies; the explicit `Deny` wins over the broader `Allow` for overlapping resources, so `_internal/*` stays private even when the bucket root is anonymously readable:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowPublicReadOnPublicArtifacts",
      "Effect": "Allow",
      "Principal": "*",
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::<bucket>/*"]
    },
    {
      "Sid": "DenyPublicReadOnInternalPrefix",
      "Effect": "Deny",
      "Principal": "*",
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::<bucket>/_internal/*"]
    }
  ]
}
```

Replace `<bucket>` with the value of `S3_BUCKET`. Apply with whichever tool the backend uses — `aws s3api put-bucket-policy`, Silo's `mc anonymous set-json`, or your CDN's equivalent.

The cache-header default keeps direct clients revalidating in every topology,
and only grants a shared CDN cache its five-minute window when a purging
delivery adapter is configured to cut that window short. Override
`MANIFEST_CACHE_CONTROL` only when a deployment has a deliberate, verified
cache/purge policy.

## Common Commands

From the repository root:

```bash
yarn workspace @codemagic/patch-server build
yarn workspace @codemagic/patch-server lint
yarn workspace @codemagic/patch-server typecheck
```
