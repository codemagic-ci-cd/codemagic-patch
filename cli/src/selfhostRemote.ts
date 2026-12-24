/** Batch the host survey into the pairing round trip to avoid repeated SSH handshakes. */

import { resolve } from "node:path";

import {
  captureRemoteShell,
  pairedSshInvocation,
  type RunProcess,
} from "./remoteExec";

/** The default checkout the documented ssh one-liner produces. */
export const DEFAULT_REMOTE_CHECKOUT = "codemagic-patch";

/** Where the CLI keeps every backup it is responsible for, under the remote home. */
export const REMOTE_BACKUP_DIRECTORY = "codemagic-patch-backups";

/**
 * Where this machine keeps the backups and records it holds for one server:
 * `codemagic-patch-backups/<host>` under the working directory. A downloaded
 * ssh backup lands here, and so do a Fly upgrade's baseline and `ROLLBACK.md`.
 */
export function localBackupRoot(host: string): string {
  return resolve(process.cwd(), REMOTE_BACKUP_DIRECTORY, host);
}

/** `2026-08-27T14-02-11`: names a backup or record, sorts chronologically and needs no shell quoting. */
export function utcStamp(now: number): string {
  return new Date(now).toISOString().replace(/:/gu, "-").replace(/\..*$/u, "");
}

/**
 * Which cloud a host is on, as far as the probe can tell.
 *
 * Used for one thing only: translating "open ports 80 and 443" into the words
 * that provider's console actually uses (Security Group, VPC firewall rule,
 * Cloud Firewall). A wrong guess costs a slightly-off hint, never a failure,
 * which is why DMI strings are enough and no metadata round trip is required
 * to reach an answer.
 */
export type CloudProvider =
  | "aws"
  | "azure"
  | "digitalocean"
  | "gcp"
  | "hetzner"
  | "other";

/** How usable Docker is on the host, which is what selects the bootstrap edge. */
export type DockerState =
  /** No `docker` binary. */
  | "absent"
  /** Installed, but this login cannot reach the daemon socket — the group fix. */
  | "denied"
  /** Installed and the daemon answers. */
  | "ok"
  /** Installed, daemon not running or otherwise unreachable. */
  | "down";

/**
 * The extra facts `selfhost install` needs, collected in the *same* round trip
 * as the base facts. Absent for the maintenance commands, whose probe must not
 * pay for a metadata-service timeout or the health curls — up to two 8-second
 * ones on the fallback path — they have no use for.
 */
export type RemoteInstallFacts = {
  arch: string | null;
  cloudProvider: CloudProvider | null;
  /** `docker compose version --short`, or null when Compose v2 is missing. */
  dockerComposeVersion: string | null;
  dockerState: DockerState;
  /** `docker --version`, verbatim. */
  dockerVersion: string | null;
  /**
   * Whether `curl` is on the PATH. Needed by `install.sh` itself, by `smoke.sh`,
   * and — before either — by the Docker bootstraps, which download with it.
   */
  hasCurl: boolean;
  /** Whether `git` is on the PATH — the clone and every later upgrade need it. */
  hasGit: boolean;
  /** Probe from the host so readiness reflects the deployment's own configuration. */
  healthy: boolean | null;
  /** MemTotal, as reported by the kernel. Null when /proc/meminfo is unreadable. */
  memoryTotalBytes: number | null;
  osId: string | null;
  osPretty: string | null;
  /**
   * os-release `VERSION_ID`. The one distro decision it exists for: Amazon
   * Linux 2023 and Amazon Linux 2 share `ID=amzn`, and only the former has the
   * packages the dedicated Docker bootstrap installs.
   */
  osVersionId: string | null;
  /** The address DNS records must point at. Null when nothing could report one. */
  publicIp: string | null;
};

export type RemoteHostFacts = {
  /**
   * The CLI-managed backup root, as a canonical absolute path.
   *
   * Never `~/…`: env assignments are serialized single-quoted into the
   * generated script, and a quoted tilde does not expand — `backup.sh` would
   * create a literal `~` directory relative to the checkout while the CLI
   * displayed a home-relative path that does not exist. `~` survives only as
   * presentation shorthand, and only after the absolute path is known.
   */
  backupRoot: string;
  /** Check for --directory support before relying on an exact output path. */
  backupScriptSupportsDirectory: boolean | null;
  /** Absolute path of the repo checkout, or null when there is none. */
  checkoutPath: string | null;
  /** `bundled` / `external`, read from the deployment's own env file. */
  databaseMode: string | null;
  /**
   * `base-url` / `cloudflare` / `cloudfront`. The delivery choice is
   * first-install-only, so this is what tells a resume it must not re-offer it.
   */
  deliveryAdapter: string | null;
  /** Whether `.env.selfhost` exists — the first half of install-state detection. */
  envFilePresent: boolean;
  /**
   * `GITLAB_OAUTH_BASE_URL` from the deployment's own env file: the
   * self-managed origin, or null on gitlab.com. An OAuth repair collects no
   * origin, so this is what lets it point at the instance's Applications page.
   */
  gitlabBaseUrl: string | null;
  home: string;
  /** Present only for a probe run with `scope: "install"`. */
  install?: RemoteInstallFacts;
  /**
   * `SERVER_URL` from the deployment's own env file. This is what lets a
   * command invoked with a bare `user@vps` still record its pairing under the
   * right URL — the re-pairing-from-a-second-machine path.
   */
  serverUrl: string | null;
  /**
   * `CODEMAGIC_PATCH_STORAGE_DOMAIN` from the deployment's own env file. The
   * resume and repair edges collect no answers, so this is the only way to
   * name the download domain in a CDN reminder afterwards.
   */
  storageDomain: string | null;
  /** `bundled` / `s3` / `gcs`. */
  storageMode: string | null;
};

export type RemoteProbeInput = {
  identityFile?: string;
  /** The checkout to look for; defaults to `<home>/codemagic-patch`. */
  remotePath?: string;
  runProcess: RunProcess;
  /**
   * `"install"` adds the host survey (OS, RAM, Docker, cloud, public IP, and
   * the deployment's health) to the same script. Defaults to `"maintenance"`,
   * which asks none of it.
   */
  scope?: "install" | "maintenance";
  sshTarget: string;
};

export class RemoteHostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RemoteHostError";
  }
}

/**
 * `key=value` lines, so an ssh banner or a warning the merged stream carried
 * along is ignored rather than corrupting the result.
 */
const PROBE_SCRIPT = [
  'home="$(cd "$HOME" && pwd -P)"',
  'printf "home=%s\\n" "$home"',
  'printf "backup_root=%s\\n" "${home}/__BACKUP_DIR__"',
  'server_url=""',
  'checkout="${CMPATCH_REMOTE_PATH:-${home}/__CHECKOUT__}"',
  'if [ -d "$checkout" ]; then',
  '  checkout="$(cd "$checkout" && pwd -P)"',
  '  printf "checkout=%s\\n" "$checkout"',
  // The capability question, asked of the script's own option parser: the
  // `--directory)` case arm is the only thing that proves the flag is handled
  // rather than merely mentioned in a comment or a usage line.
  '  backup_script="${checkout}/scripts/selfhost/backup.sh"',
  // `-r`, not `-f`: a `backup.sh` this login cannot read makes grep answer "no
  // match" for a reason that has nothing to do with the flag, and reporting
  // that as flag=0 would advise an upgrade for a permissions problem. Unreadable
  // reports nothing instead, which is the honest "not asked" answer.
  '  if [ -r "$backup_script" ]; then',
  '    if grep -q -- "--directory)" "$backup_script" 2>/dev/null; then',
  '      printf "backup_directory_flag=1\\n"',
  "    else",
  '      printf "backup_directory_flag=0\\n"',
  "    fi",
  "  fi",
  '  env_file="${checkout}/.env.selfhost"',
  '  if [ -f "$env_file" ]; then',
  '    printf "env_present=1\\n"',
  '    printf "database_mode=%s\\n" "$(read_env_value SELFHOST_DATABASE_MODE)"',
  '    printf "storage_mode=%s\\n" "$(read_env_value SELFHOST_STORAGE_MODE)"',
  '    printf "delivery_adapter=%s\\n" "$(read_env_value DELIVERY_ADAPTER)"',
  '    printf "storage_domain=%s\\n" "$(read_env_value CODEMAGIC_PATCH_STORAGE_DOMAIN)"',
  '    server_url="$(read_env_value SERVER_URL)"',
  '    printf "server_url=%s\\n" "$server_url"',
  '    printf "gitlab_base_url=%s\\n" "$(read_env_value GITLAB_OAUTH_BASE_URL)"',
  "  fi",
  "fi",
].join("\n");

/**
 * Liveness can pass while the database is down. Fall back only for missing or redirected
 * readiness endpoints. A real readiness failure must keep install recovery available.
 */
export const HEALTH_PROBE_SCRIPT = [
  'if [ -n "$server_url" ]; then',
  '  ready_status="$(curl -sS -m 8 -o /dev/null -w "%{http_code}" "${server_url}/health/ready" 2>/dev/null || true)"',
  '  case "$ready_status" in',
  '    2*) printf "health=ok\\n" ;;',
  "    3*|404|501)",
  '      if curl -fsS -m 8 -o /dev/null "${server_url}/health" 2>/dev/null; then',
  '        printf "health=ok\\n"',
  "      else",
  '        printf "health=fail\\n"',
  "      fi",
  "      ;;",
  '    *) printf "health=fail\\n" ;;',
  "  esac",
  "fi",
].join("\n");

/**
 * Ask cloud metadata for the public address because the local interface may sit behind NAT.
 */
export const PUBLIC_ADDRESS_PROBE_SCRIPT = [
  'dmi="$(cat /sys/class/dmi/id/sys_vendor /sys/class/dmi/id/product_name 2>/dev/null | tr "\\n" " " || true)"',
  'metadata_ip=""',
  'case "$dmi" in',
  '  *Amazon*|*amazon*)',
  '    printf "cloud=aws\\n"',
  '    token="$(curl -s -m 2 -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 60" 2>/dev/null || true)"',
  '    metadata_ip="$(curl -s -m 2 -H "X-aws-ec2-metadata-token: ${token}" "http://169.254.169.254/latest/meta-data/public-ipv4" 2>/dev/null || true)"',
  "    ;;",
  '  *Google*|*google*)',
  '    printf "cloud=gcp\\n"',
  '    metadata_ip="$(curl -s -m 2 -H "Metadata-Flavor: Google" "http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip" 2>/dev/null || true)"',
  "    ;;",
  '  *DigitalOcean*|*Droplet*)',
  '    printf "cloud=digitalocean\\n"',
  '    metadata_ip="$(curl -s -m 2 "http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address" 2>/dev/null || true)"',
  "    ;;",
  '  *Hetzner*)',
  '    printf "cloud=hetzner\\n"',
  '    metadata_ip="$(curl -s -m 2 "http://169.254.169.254/hetzner/v1/metadata/public-ipv4" 2>/dev/null || true)"',
  "    ;;",
  '  *Microsoft*)',
  '    printf "cloud=azure\\n"',
  '    metadata_ip="$(curl -s -m 2 -H "Metadata:true" "http://169.254.169.254/metadata/instance/network/interface/0/ipv4/ipAddress/0/publicIpAddress?api-version=2021-02-01&format=text" 2>/dev/null || true)"',
  "    ;;",
  '  *) printf "cloud=other\\n" ;;',
  "esac",
  // The fallback answers for every plain VPS, where the public address sits on
  // the interface itself and there is no metadata service to ask.
  'if [ -z "$metadata_ip" ]; then',
  '  metadata_ip="$(ip route get 1.1.1.1 2>/dev/null | sed -n "s/.*src \\([0-9.]*\\).*/\\1/p" | head -n 1 || true)"',
  "fi",
  // A metadata service that answers with an HTML error page must not be
  // reported as an address.
  'case "$metadata_ip" in',
  '  *[!0-9.]*|"") ;;',
  '  *) printf "public_ip=%s\\n" "$metadata_ip" ;;',
  "esac",
].join("\n");

/**
 * Under `set -eu`, each optional probe must tolerate missing tools and unreachable metadata
 * services so installation can proceed.
 */
const INSTALL_PROBE_SCRIPT = [
  'printf "arch=%s\\n" "$(uname -m 2>/dev/null || true)"',
  "if [ -r /etc/os-release ]; then",
  // Subshelled: os-release assigns NAME/ID/VERSION, and this script has its own
  // `home`/`checkout` variables that must survive it.
  "  (",
  "    . /etc/os-release",
  '    printf "os_id=%s\\n" "${ID:-}"',
  '    printf "os_version=%s\\n" "${VERSION_ID:-}"',
  '    printf "os_pretty=%s\\n" "${PRETTY_NAME:-}"',
  "  )",
  "fi",
  'mem_kb="$(awk "/^MemTotal:/ {print \\$2}" /proc/meminfo 2>/dev/null || true)"',
  'printf "memory_kb=%s\\n" "${mem_kb:-}"',
  'docker_state=absent',
  "if command -v docker >/dev/null 2>&1; then",
  "  docker_state=down",
  '  printf "docker_version=%s\\n" "$(docker --version 2>/dev/null || true)"',
  '  printf "docker_compose_version=%s\\n" "$(docker compose version --short 2>/dev/null || true)"',
  "  if docker info >/dev/null 2>&1; then",
  "    docker_state=ok",
  // The group fix is a distinct edge from "the daemon is down", and only the
  // socket's own error tells them apart.
  '  elif docker info 2>&1 | grep -qi "permission denied"; then',
  "    docker_state=denied",
  "  fi",
  "fi",
  'printf "docker_state=%s\\n" "$docker_state"',
  'if command -v git >/dev/null 2>&1; then printf "git_present=1\\n"; else printf "git_present=0\\n"; fi',
  'if command -v curl >/dev/null 2>&1; then printf "curl_present=1\\n"; else printf "curl_present=0\\n"; fi',
  PUBLIC_ADDRESS_PROBE_SCRIPT,
  HEALTH_PROBE_SCRIPT,
].join("\n");

/**
 * The same dotenv reading rule `common.sh`'s own reader uses (optional
 * `export`, whitespace around `=`, single or double quotes). A value this
 * missed would silently read as the default mode, and the CLI would then
 * describe a backup as containing a component it does not.
 */
const READ_ENV_VALUE_FUNCTION = [
  "read_env_value() {",
  '  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" "$env_file" | tail -n 1 || true)"',
  '  value="${line#*=}"',
  '  value="${value#"${value%%[![:space:]]*}"}"',
  '  value="${value%"${value##*[![:space:]]}"}"',
  '  value="${value%\\"}"',
  '  value="${value#\\"}"',
  "  value=\"${value%\\'}\"",
  "  value=\"${value#\\'}\"",
  '  printf "%s" "$value"',
  "}",
].join("\n");

export async function probeRemoteHost(
  input: RemoteProbeInput,
): Promise<RemoteHostFacts> {
  const body = [
    READ_ENV_VALUE_FUNCTION,
    PROBE_SCRIPT.replaceAll("__BACKUP_DIR__", REMOTE_BACKUP_DIRECTORY).replaceAll(
      "__CHECKOUT__",
      DEFAULT_REMOTE_CHECKOUT,
    ),
    ...(input.scope === "install" ? [INSTALL_PROBE_SCRIPT] : []),
  ].join("\n");

  const result = await captureRemoteShell({
    body,
    connection: connectionFor(input),
    ...(input.remotePath !== undefined
      ? { env: { CMPATCH_REMOTE_PATH: input.remotePath } }
      : {}),
    runProcess: input.runProcess,
  });

  if (result.exitCode !== 0) {
    throw new RemoteHostError(
      `could not read the server at ${input.sshTarget} (ssh exited with status ${String(
        result.exitCode ?? 1,
      )}).`,
    );
  }

  const values = parseKeyValueOutput(result.output);
  const home = values.home;
  if (home === undefined) {
    throw new RemoteHostError(
      `${input.sshTarget} did not report its home directory; the connection may have been closed before the check finished.`,
    );
  }

  return {
    backupRoot: values.backup_root ?? `${home}/${REMOTE_BACKUP_DIRECTORY}`,
    backupScriptSupportsDirectory:
      values.backup_directory_flag === undefined
        ? null
        : values.backup_directory_flag === "1",
    checkoutPath: values.checkout ?? null,
    databaseMode: emptyToNull(values.database_mode),
    deliveryAdapter: emptyToNull(values.delivery_adapter),
    envFilePresent: values.env_present === "1",
    gitlabBaseUrl: emptyToNull(values.gitlab_base_url),
    home,
    ...(input.scope === "install"
      ? { install: readInstallFacts(values) }
      : {}),
    serverUrl: emptyToNull(values.server_url),
    storageDomain: emptyToNull(values.storage_domain),
    storageMode: emptyToNull(values.storage_mode),
  };
}

/** The curl-dependent half of the survey, on its own. */
export type RemotePublicAddressFacts = Pick<
  RemoteInstallFacts,
  "cloudProvider" | "publicIp"
>;

/** Retry metadata discovery after bootstrap installs curl. */
export async function probeRemotePublicAddress(
  input: Pick<RemoteProbeInput, "identityFile" | "runProcess" | "sshTarget">,
): Promise<RemotePublicAddressFacts> {
  const result = await captureRemoteShell({
    body: PUBLIC_ADDRESS_PROBE_SCRIPT,
    connection: connectionFor(input),
    runProcess: input.runProcess,
  });

  if (result.exitCode !== 0) {
    throw new RemoteHostError(
      `could not read the public address of ${input.sshTarget} (ssh exited with status ${String(
        result.exitCode ?? 1,
      )}).`,
    );
  }

  return readPublicAddressFacts(parseKeyValueOutput(result.output));
}

const CLOUD_PROVIDERS: readonly CloudProvider[] = [
  "aws",
  "azure",
  "digitalocean",
  "gcp",
  "hetzner",
  "other",
];

const DOCKER_STATES: readonly DockerState[] = ["absent", "denied", "down", "ok"];

/**
 * The half of the survey's parse that belongs to
 * `PUBLIC_ADDRESS_PROBE_SCRIPT`, shared with the second ask so the two cannot
 * read the same two keys differently.
 */
function readPublicAddressFacts(
  values: Record<string, string>,
): RemotePublicAddressFacts {
  const cloud = values.cloud as CloudProvider | undefined;

  return {
    cloudProvider:
      cloud !== undefined && CLOUD_PROVIDERS.includes(cloud) ? cloud : null,
    publicIp: publicIpv4OrNull(emptyToNull(values.public_ip)),
  };
}

function readInstallFacts(values: Record<string, string>): RemoteInstallFacts {
  const memoryKilobytes = Number.parseInt(values.memory_kb ?? "", 10);
  const dockerState = values.docker_state as DockerState | undefined;

  return {
    ...readPublicAddressFacts(values),
    arch: emptyToNull(values.arch),
    dockerComposeVersion: emptyToNull(values.docker_compose_version),
    // An unrecognised value is treated as "no Docker" rather than trusted:
    // every other branch would proceed to a build that cannot run.
    dockerState:
      dockerState !== undefined && DOCKER_STATES.includes(dockerState)
        ? dockerState
        : "absent",
    dockerVersion: emptyToNull(values.docker_version),
    // Like dockerState, a missing or garbled value reads as "absent": every
    // other branch would proceed to a download or a clone that cannot run.
    hasCurl: values.curl_present === "1",
    hasGit: values.git_present === "1",
    healthy: values.health === undefined ? null : values.health === "ok",
    memoryTotalBytes: Number.isNaN(memoryKilobytes)
      ? null
      : memoryKilobytes * 1024,
    osId: emptyToNull(values.os_id),
    osPretty: emptyToNull(values.os_pretty),
    osVersionId: emptyToNull(values.os_version),
  };
}

/**
 * Behind NAT the outbound interface can have a private address that DNS clients cannot
 * reach.
 */
export function publicIpv4OrNull(address: string | null): string | null {
  if (address === null) {
    return null;
  }

  const octets = address.split(".").map((octet) => Number.parseInt(octet, 10));
  const [a, b] = octets;
  if (
    octets.length !== 4 ||
    a === undefined ||
    b === undefined ||
    octets.some((octet) => Number.isNaN(octet) || octet > 255)
  ) {
    return null;
  }

  const unroutable =
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224;

  return unroutable ? null : address;
}

export type RemoteBackup = {
  /**
   * The subdirectory of the backup root this backup sits in (`pre-upgrade`,
   * `pre-restore`), or null for a backup taken directly under the root. The
   * safety backups the scripts take land in these subdirectories with names a
   * user cannot tell apart, so the listing must say which family each entry
   * belongs to.
   */
  category: string | null;
  /** From the backup's own `versions.txt` — the point-in-time anchor. */
  createdAt: string | null;
  /** Absolute path on the server. */
  path: string;
  /** Directory name, which is what the user recognises in the listing. */
  name: string;
  sizeBytes: number | null;
};

/**
 * Lists the backups under the CLI-managed root, newest first.
 *
 * An explicit selection, never newest-directory guessing: the pre-upgrade and
 * safety backups land under the same root by design, so "the newest one" is
 * routinely not the one the user means.
 */
export async function listRemoteBackups(
  input: RemoteProbeInput & { backupRoot: string },
): Promise<RemoteBackup[]> {
  const result = await captureRemoteShell({
    body: [
      'if [ ! -d "$CMPATCH_BACKUP_ROOT" ]; then exit 0; fi',
      'for dir in "$CMPATCH_BACKUP_ROOT"/*/ "$CMPATCH_BACKUP_ROOT"/*/*/; do',
      '  [ -d "$dir" ] || continue',
      '  [ -f "${dir}env.selfhost" ] || continue',
      '  path="$(cd "$dir" && pwd -P)"',
      '  size="$(du -sk "$path" 2>/dev/null | cut -f1)"',
      '  created="$(grep -E "^created_at=" "${dir}versions.txt" 2>/dev/null | tail -n 1 || true)"',
      '  printf "backup\\t%s\\t%s\\t%s\\n" "$path" "${size:-}" "${created#created_at=}"',
      "done",
    ].join("\n"),
    connection: connectionFor(input),
    env: { CMPATCH_BACKUP_ROOT: input.backupRoot },
    runProcess: input.runProcess,
  });

  if (result.exitCode !== 0) {
    throw new RemoteHostError(
      `could not list backups on ${input.sshTarget} (ssh exited with status ${String(
        result.exitCode ?? 1,
      )}).`,
    );
  }

  const root = input.backupRoot.replace(/\/+$/u, "");
  const backups: RemoteBackup[] = [];
  for (const line of result.output.split("\n")) {
    const fields = line.split("\t");
    if (fields[0] !== "backup" || fields[1] === undefined) {
      continue;
    }

    const path = fields[1];
    const relative = path.startsWith(`${root}/`)
      ? path.slice(root.length + 1)
      : null;
    const category =
      relative !== null && relative.includes("/")
        ? relative.slice(0, relative.lastIndexOf("/"))
        : null;
    const sizeKilobytes = Number.parseInt(fields[2] ?? "", 10);
    backups.push({
      category,
      createdAt: emptyToNull(fields[3]?.trim()),
      name: path.slice(path.lastIndexOf("/") + 1),
      path,
      sizeBytes: Number.isNaN(sizeKilobytes) ? null : sizeKilobytes * 1024,
    });
  }

  // Sort by creation time because CLI and safety backups use different directory layouts.
  return backups.sort(
    (left, right) =>
      chronologyKey(right).localeCompare(chronologyKey(left)) ||
      right.path.localeCompare(left.path),
  );
}

function chronologyKey(backup: RemoteBackup): string {
  return (backup.createdAt ?? backup.name).replaceAll(/\D/gu, "");
}

function connectionFor(
  input: Pick<RemoteProbeInput, "identityFile" | "sshTarget">,
) {
  return input.identityFile === undefined
    ? { batchMode: true, target: input.sshTarget }
    : pairedSshInvocation(input.sshTarget, input.identityFile);
}

function parseKeyValueOutput(output: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }

    values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }

  return values;
}

function emptyToNull(value: string | undefined): string | null {
  return value === undefined || value.length === 0 ? null : value;
}
