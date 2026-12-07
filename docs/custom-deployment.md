# Custom Deployment

> **Status: reference material — unsupported custom topology.** Supported
> self-hosting paths are Docker Compose
> ([`docs/self-hosting-compose.md`](self-hosting-compose.md), driven by
> `cmpatch selfhost install`) and Fly.io (`cmpatch selfhost install --fly`, see
> [Install › Fly.io](https://patch.codemagic.io/docs/install#fly)). The Compose
> path is not limited to the bundled stack: it also connects to an external
> PostgreSQL and/or external object storage (R2, S3, or GCS) — see
> [External database and external storage](self-hosting-compose.md#external-database-and-external-storage).

This guide is for operators running Codemagic Patch entirely outside the
Compose stack, on their own platform and reverse proxy. It is not a turnkey
deployment path; it documents what the server requires from its runtime. You
provide the platform, reverse proxy, database, object storage, backups,
upgrades, and monitoring.

## Runtime Shape

Run one Codemagic Patch server process in `MODE=all`.

```text
Mobile devices --> public OTA artifact URL
CLI/operators  --> Codemagic Patch server API
Codemagic Patch server --> PostgreSQL
Codemagic Patch server --> object storage
```

Split deployments with separate API and worker services are a work in progress.

## Required Services

- One container or process running the server image in `MODE=all`.
- PostgreSQL for metadata, auth, release state, jobs, audit, and metrics.
- S3-compatible storage or GCS for OTA artifacts.
- A public HTTPS API URL for CLI and control-plane access.
- A public HTTPS artifact base URL for mobile devices.
- A private secret/config mechanism for database credentials, worker secret,
  storage credentials, and the OAuth sign-in settings.
- A backup and restore plan for PostgreSQL and object storage together.

## Required Server Configuration

Set these values in the server runtime environment:

```bash
MODE=all
HOST=0.0.0.0
PORT=3000
RUN_MIGRATIONS=true
DATABASE_URL=postgresql://...
WORKER_SHARED_SECRET=<32+-chars>
STORAGE_ADAPTER=s3
PUBLIC_BASE_URL=https://storage.example.com/codemagic-patch
```

(`MANIFEST_CACHE_CONTROL` is optional tuning — the built-in default follows
`DELIVERY_ADAPTER`. With `base-url` it is `no-cache, must-revalidate`, because
that adapter's purge is a no-op and nothing could shorten a shared cache's TTL
after a rollback. With `cloudflare` or `cloudfront` it is
`public, max-age=0, s-maxage=300, must-revalidate`: clients still revalidate,
while a failed purge is bounded to five minutes at the edge.)

An OAuth sign-in provider is **required** for `MODE=all`/`MODE=api` — the
server refuses to boot without at least one of GitHub
(`GITHUB_OAUTH_CLIENT_ID`), Bitbucket (`BITBUCKET_OAUTH_CLIENT_ID`), or GitLab
(`GITLAB_OAUTH_CLIENT_ID`)
configured. Two more values are refuse-to-boot requirements **regardless of
which provider you pick**: `OAUTH_CLI_AUTH_SECRET` (32+ chars; signs the CLI
browser-login codes) and — under the default invite-only registration —
`INITIAL_ADMIN_EMAILS` — the server hard-fails at startup when it is missing,
since no first account could ever be created. (Installations upgrading from an
older release: the legacy `OAUTH_DEVICE_POLL_TOKEN_SECRET` variable still
fully satisfies the CLI-secret requirement, so you do not need to rename it to
`OAUTH_CLI_AUTH_SECRET`.)

The `/auth/callback` URL you register at the provider is a dashboard SPA
route: the server serves it only when `DASHBOARD_STATIC_DIR` points at the
built dashboard (the official server image sets it to `/app/dashboard`). If
you run the process yourself, add `DASHBOARD_STATIC_DIR=<path-to-built-dashboard>`
to the configuration above — without it, that callback URL will 404.

For GitHub, create a GitHub OAuth App (Authorization callback URL
`https://<host>/auth/callback`), then set:

```bash
GITHUB_OAUTH_CLIENT_ID=<github-oauth-app-client-id>
GITHUB_OAUTH_CLIENT_SECRET=<github-oauth-app-client-secret>
OAUTH_CLI_AUTH_SECRET=<32+-char-random-secret>
GITHUB_OAUTH_SCOPES="read:user user:email"
INITIAL_ADMIN_EMAILS=admin@example.com
```

Optionally add Bitbucket Cloud as an additional sign-in provider, or run
it as the only provider (`OAUTH_CLI_AUTH_SECRET` and `INITIAL_ADMIN_EMAILS`
above still apply). Create an OAuth consumer with callback URL
`https://<host>/auth/callback` and the `account` + `email` scopes set on the
consumer. Setting the client id enables the provider; the secret is then
mandatory — an id without its secret refuses to boot:

```bash
BITBUCKET_OAUTH_CLIENT_ID=<bitbucket-consumer-key>
BITBUCKET_OAUTH_CLIENT_SECRET=<bitbucket-consumer-secret>
```

GitLab can also be the only provider or run alongside the others. Create a
confidential application with redirect URI `https://<host>/auth/callback`
and scope `read_user`, then set `GITLAB_OAUTH_CLIENT_ID` and
`GITLAB_OAUTH_CLIENT_SECRET`. The same CLI signing secret and admin email
requirements apply. For self-hosted GitLab, also set `GITLAB_OAUTH_BASE_URL`
to its origin; see [GitLab sign-in](self-hosting-compose.md#gitlab-sign-in).

The built-in team/app/deployment management APIs are part of the `MODE=all`
control-plane surface. People authenticate through browser OAuth sign-in (the
CLI's `cmpatch login` opens the dashboard sign-in and finishes over a
localhost redirect); machines/CI authenticate with DB-backed personal API
tokens (`cm_pat_...`).

For S3-compatible storage, also provide:

```bash
S3_ENDPOINT=https://...
S3_BUCKET=codemagic-patch
S3_REGION=us-east-1
S3_FORCE_PATH_STYLE=true
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
```

For GCS storage, provide the GCS settings supported by the server runtime
instead of the S3 settings:

```bash
STORAGE_ADAPTER=gcs
PUBLIC_BASE_URL=https://storage.googleapis.com/<public-bucket>
GCS_PUBLIC_BUCKET=<public-bucket>
GCS_INTERNAL_BUCKET=<internal-bucket>
```

The GCS runtime uses Application Default Credentials from the deployment
environment.

## Storage Requirements

The artifact base URL in `PUBLIC_BASE_URL` must map to the storage prefix where
the server writes OTA files.

Public device reads must be allowed for OTA artifact paths such as manifests,
bundles, patches, and deployment metadata. Internal staging paths must not be
publicly readable.

At minimum:

- Allow anonymous `GET` for public OTA artifact keys under the configured
  public prefix.
- Deny anonymous reads for `_internal/*`.
- Deny anonymous bucket listing.
- Keep database state and object-storage state backed up as one logical
  deployment.

## Reverse Proxy And TLS

Terminate HTTPS before requests reach the server. The server listens on HTTP
inside the deployment boundary.

You need two public origins:

- API origin, for example `https://updates.example.com`.
- Artifact origin, for example `https://storage-updates.example.com/codemagic-patch`.

In the mobile app, the API origin is the `CodemagicPatchApiUrl` native resource and
the artifact origin is `CodemagicPatchDownloadBaseUrl` (which equals `PUBLIC_BASE_URL`);
see [`PROTOCOL.md`](../PROTOCOL.md) §Static Delivery Resource Contract.

The artifact origin may point directly at object storage, a CDN, or a reverse
proxy in front of object storage. Do not proxy artifact downloads through the
CodemagicPatch API server.

If the CLI and mobile SDKs reach the API at a different origin than the
dashboard, set `PUBLIC_API_URL` to that bare API origin (for example
`https://api.example.com`). The server returns it as `api_url` from
`GET /v1/sdk-config`, and the dashboard prints it in CLI snippets and SDK
settings.

## First admin

There is no token-minting bootstrap step. The single team is provisioned on boot
as the fixed `default-team` (the name is not configurable). The first admin
account is created the first time an email in `INITIAL_ADMIN_EMAILS` signs in
through any configured OAuth provider (allowed past invite-only registration).
That email must match the admin's **verified** primary email at the provider
(GitHub calls it verified; Bitbucket and GitLab call it confirmed) — that first sign-in also makes
the admin the team owner. The admin then mints tokens for CI as needed:

```bash
cmpatch login --server-url https://updates.example.com
cmpatch token create --server-url https://updates.example.com --name ci
```

If you are migrating from seeded or pre-existing data, grant owner access to the
team that the administrator should operate:

```bash
DATABASE_URL=postgresql://... \
yarn workspace @codemagic/patch-server auth:grant-team-owner \
  --team-id team_abc \
  --email admin@example.com
```

## Smoke Check

Run the same checks the Compose self-host smoke test runs, using your own
tooling. The repository's `scripts/selfhost/smoke.sh` helper is intended for the
Compose self-host path and depends on that local tooling, so custom deployments
should treat it as a reference rather than a ready-to-run command.

Your smoke must prove that:

- the API health check works;
- a release can be published;
- generated manifests and bundle URLs resolve through `PUBLIC_BASE_URL`;
- `_internal/*` is not anonymously readable;
- bucket listing is denied.

## Operations Checklist

- Back up PostgreSQL and object storage before upgrades.
- Restore PostgreSQL and object storage together from the same point in time.
- Keep `WORKER_SHARED_SECRET`, DB credentials, storage credentials, OAuth
  secrets, and API tokens out of logs and source control.
- Run smoke after deploys, restores, storage policy changes, and reverse-proxy
  changes.
- Monitor server health, PostgreSQL capacity, object storage errors, and public
  artifact availability.
- Keep the server and CLI versions aligned during upgrades.

## Not Included

This guide does not provide provider-specific infrastructure modules,
autoscaling, managed database setup, CDN configuration, DNS automation, or
certificate automation. The Pulumi/GCP automation in this repository is
maintainer reference material, not a self-hosting option.
