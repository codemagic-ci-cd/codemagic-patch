#!/usr/bin/env bash

SELFHOST_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELFHOST_REPO_ROOT="$(cd "${SELFHOST_SCRIPT_DIR}/../.." && pwd)"
SELFHOST_COMPOSE_FILE="${SELFHOST_COMPOSE_FILE:-${SELFHOST_REPO_ROOT}/docker-compose.selfhost.yml}"
# Apply operator overrides last so maintenance commands use the same stack as installation.
SELFHOST_COMPOSE_OVERRIDE_FILE="${SELFHOST_COMPOSE_OVERRIDE_FILE:-${SELFHOST_REPO_ROOT}/docker-compose.selfhost.override.yml}"
# Compose overlays can add services but cannot remove them. Keep bundled services out of the
# base file.
SELFHOST_COMPOSE_BUNDLED_DB_FILE="${SELFHOST_REPO_ROOT}/deploy/selfhost/compose.bundled-db.yml"
SELFHOST_COMPOSE_EXTERNAL_DB_FILE="${SELFHOST_REPO_ROOT}/deploy/selfhost/compose.external-db.yml"
SELFHOST_COMPOSE_BUNDLED_STORAGE_FILE="${SELFHOST_REPO_ROOT}/deploy/selfhost/compose.bundled-storage.yml"
SELFHOST_COMPOSE_BUNDLED_STORAGE_CDN_ORIGIN_FILE="${SELFHOST_REPO_ROOT}/deploy/selfhost/compose.bundled-storage-cdn-origin.yml"
SELFHOST_COMPOSE_STORAGE_S3_FILE="${SELFHOST_REPO_ROOT}/deploy/selfhost/compose.external-storage-s3.yml"
SELFHOST_COMPOSE_STORAGE_GCS_FILE="${SELFHOST_REPO_ROOT}/deploy/selfhost/compose.external-storage-gcs.yml"
SELFHOST_COMPOSE_HTTP_FILE="${SELFHOST_REPO_ROOT}/deploy/selfhost/compose.http.yml"
SELFHOST_COMPOSE_NGROK_FILE="${SELFHOST_REPO_ROOT}/deploy/selfhost/compose.ngrok.yml"
# The agent image, for the throwaway container selfhost_ngrok_address starts
# before the stack exists. compose.ngrok.yml pins the same reference; the
# environment override exists for test harnesses.
SELFHOST_NGROK_IMAGE="${SELFHOST_NGROK_IMAGE:-ngrok/ngrok:3.39.11-alpine@sha256:187e588f6c4efe3b29cd3eea9fcd768a1afa7342319e3cee9aeb5af6a9cf64fd}"
# Keep the pinned Caddy image consistent across the installer and Compose defaults.
SELFHOST_CADDY_IMAGE="caddy:2-alpine@sha256:eb4d35b7452d1ab6171fbdbe8d9275b2301dad6dad92115d91e19fb9b24d510f"
# The value installs wrote while caddy was built on the host from the source
# tree (deploy/selfhost/Dockerfile.caddy, now gone). Nothing builds it any more
# and no registry has it, so migrate_selfhost_caddy_image replaces it.
SELFHOST_LEGACY_CADDY_IMAGE="codemagic-patch-caddy:selfhost"
# Back up the GCS key with the deployment. Only tests can override its path because
# the Compose overlay always mounts the default file.
# shellcheck disable=SC2034  # consumed by the sourcing scripts (install/backup/restore/upgrade)
SELFHOST_GCS_KEY_FILE="${SELFHOST_GCS_KEY_FILE:-${SELFHOST_REPO_ROOT}/gcs-service-account.json}"
SELFHOST_ENV_FILE="${SELFHOST_ENV_FILE:-${SELFHOST_REPO_ROOT}/.env.selfhost}"
SELFHOST_PROJECT_NAME="${SELFHOST_PROJECT_NAME:-codemagic-patch-selfhost}"
SELFHOST_DEFAULT_TIMEOUT_SECONDS="${SELFHOST_TIMEOUT_SECONDS:-300}"

# Provider order determines validation and output order. Only GitHub supports legacy
# installations with a client ID but no secret.
SELFHOST_OAUTH_PROVIDERS="GITHUB BITBUCKET GITLAB"
# shellcheck disable=SC2034  # read by name (${!var}) from the loops over SELFHOST_OAUTH_PROVIDERS
{
  SELFHOST_OAUTH_GITHUB_NAME="GitHub"
  SELFHOST_OAUTH_GITHUB_SECRET_NOUN="client"
  SELFHOST_OAUTH_GITHUB_SCOPES_DEFAULT="read:user user:email"
  SELFHOST_OAUTH_GITHUB_OPTIONAL_KEYS=""

  SELFHOST_OAUTH_BITBUCKET_NAME="Bitbucket"
  SELFHOST_OAUTH_BITBUCKET_SECRET_NOUN="consumer"
  SELFHOST_OAUTH_BITBUCKET_SCOPES_DEFAULT=""
  SELFHOST_OAUTH_BITBUCKET_OPTIONAL_KEYS=""

  SELFHOST_OAUTH_GITLAB_NAME="GitLab"
  SELFHOST_OAUTH_GITLAB_SECRET_NOUN="application"
  SELFHOST_OAUTH_GITLAB_SCOPES_DEFAULT="read_user"
  SELFHOST_OAUTH_GITLAB_OPTIONAL_KEYS="GITLAB_OAUTH_BASE_URL GITLAB_API_BASE_URL"
}

# The env keys (and flags) one provider accepts, in .env.selfhost order. The
# redirect allowlist is derived from the API domain, never given, so it is
# not listed.
selfhost_oauth_provider_keys() {
  local provider="$1"
  local optional_var="SELFHOST_OAUTH_${provider}_OPTIONAL_KEYS"
  local scopes_default_var="SELFHOST_OAUTH_${provider}_SCOPES_DEFAULT"
  printf '%s_OAUTH_CLIENT_ID %s_OAUTH_CLIENT_SECRET' "$provider" "$provider"
  [ -z "${!optional_var}" ] || printf ' %s' "${!optional_var}"
  [ -z "${!scopes_default_var}" ] || printf ' %s_OAUTH_SCOPES' "$provider"
  printf '\n'
}

# The env keys of every provider.
selfhost_oauth_keys() {
  local provider
  for provider in $SELFHOST_OAUTH_PROVIDERS; do
    selfhost_oauth_provider_keys "$provider"
  done
}

# The install.sh flag for an OAuth env key.
selfhost_oauth_flag() {
  printf -- '--%s' "$(printf '%s' "$1" | tr '[:upper:]_' '[:lower:]-')"
}

log_selfhost() {
  printf '[selfhost] %s\n' "$*"
}

warn_selfhost() {
  printf '[selfhost] WARN: %s\n' "$*" >&2
}

fail_selfhost() {
  printf '[selfhost] FAIL: %s\n' "$*" >&2
  exit 1
}

require_command_selfhost() {
  command -v "$1" >/dev/null 2>&1 || fail_selfhost "missing required command: $1"
}

require_env_file_selfhost() {
  [ -f "$SELFHOST_ENV_FILE" ] ||
    fail_selfhost "missing ${SELFHOST_ENV_FILE}; run scripts/selfhost/install.sh first"
}

# Assert an env var loaded from the env file is set and non-empty. Call before
# any destructive step so a missing value fails the script up front instead of
# tripping `set -u` later (e.g. after volumes have already been wiped).
require_selfhost_env_var() {
  local name="$1"
  if [ -z "${!name:-}" ]; then
    fail_selfhost "${name} is missing or empty in ${SELFHOST_ENV_FILE}; fix the env file and rerun."
  fi
}

# Parse dotenv values literally. Sourcing the file could execute operator-supplied text as
# shell commands.
load_selfhost_env() {
  require_env_file_selfhost
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    # Skip blank lines.
    case "$line" in
      *[![:space:]]*) ;;
      *) continue ;;
    esac
    # Trim leading whitespace, then skip comment lines.
    line="${line#"${line%%[![:space:]]*}"}"
    case "$line" in
      '#'*) continue ;;
    esac
    # Optional "export " prefix, as compose/godotenv accepts.
    case "$line" in
      export[[:space:]]*) line="${line#export}"; line="${line#"${line%%[![:space:]]*}"}" ;;
    esac
    case "$line" in
      *=*) ;;
      *) continue ;;
    esac
    key="${line%%=*}"
    value="${line#*=}"
    # Trim trailing whitespace from the key; skip non-identifier keys.
    key="${key%"${key##*[![:space:]]}"}"
    case "$key" in
      '' | *[!A-Za-z0-9_]*) continue ;;
    esac
    # Parse the value the way compose's dotenv does: a quoted value keeps its
    # contents verbatim and drops anything (e.g. a trailing comment) after the
    # closing quote; an unquoted value is trimmed and an inline comment (a '#'
    # introduced by whitespace) is stripped. A '#' without leading whitespace
    # stays part of the value.
    case "$value" in
      [[:space:]]*) value="${value#"${value%%[![:space:]]*}"}" ;;
    esac
    case "$value" in
      '"'*) value="${value#\"}"; value="${value%%\"*}" ;;
      "'"*) value="${value#\'}"; value="${value%%\'*}" ;;
      *)
        case "$value" in
          *[[:space:]]'#'*) value="${value%%[[:space:]]'#'*}" ;;
        esac
        value="${value%"${value##*[![:space:]]}"}"
        ;;
    esac
    export "$key=$value"
  done <"$SELFHOST_ENV_FILE"
}

# Refuse to start without an override that the installed stack depends on.
: "${SELFHOST_REQUIRE_COMPOSE_OVERRIDE_FROM_CALLER=${SELFHOST_REQUIRE_COMPOSE_OVERRIDE:-}}"

selfhost_compose_override_required() {
  case "$SELFHOST_REQUIRE_COMPOSE_OVERRIDE_FROM_CALLER" in
    true | 1) return 0 ;;
    '') ;;
    *) return 1 ;;
  esac
  [ -f "$SELFHOST_ENV_FILE" ] &&
    grep -Eq '^[[:space:]]*(export[[:space:]]+)?SELFHOST_REQUIRE_COMPOSE_OVERRIDE[[:space:]]*=[[:space:]]*["'\'']?(true|1)' \
      "$SELFHOST_ENV_FILE"
}

# Read the last value in the file so exported shell variables cannot silently change the
# stack layout.
selfhost_env_value_from_file() {
  local flag="$1"
  local line value
  [ -f "$SELFHOST_ENV_FILE" ] || return 0
  # Whitespace around `=` must parse the same way load_selfhost_env and
  # compose's dotenv parse it: a line those two accept but this grep misses
  # would silently fall back to bundled — the exact wrong-stack assembly the
  # fail-hard rule exists to prevent.
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${flag}[[:space:]]*=" "$SELFHOST_ENV_FILE" | tail -n 1)" || return 0
  value="${line#*=}"
  case "$value" in
    [[:space:]]*) value="${value#"${value%%[![:space:]]*}"}" ;;
  esac
  case "$value" in
    '"'*) value="${value#\"}"; value="${value%%\"*}" ;;
    "'"*) value="${value#\'}"; value="${value%%\'*}" ;;
    *)
      case "$value" in
        *[[:space:]]'#'*) value="${value%%[[:space:]]'#'*}" ;;
      esac
      value="${value%"${value##*[![:space:]]}"}"
      ;;
  esac
  printf '%s' "$value"
}

# The mode-flag-named alias every existing caller uses. Same reader.
selfhost_mode_from_env_file() {
  selfhost_env_value_from_file "$1"
}

# The recorded scheme selects the overlay. ngrok still uses HTTPS for public URLs.
selfhost_scheme_from_env_file() {
  local scheme
  scheme="$(selfhost_env_value_from_file SELFHOST_SCHEME)"
  printf '%s' "${scheme:-https}"
}

# The URL scheme clients use for a stack scheme: http for the plain-HTTP
# stack, https for the other two — the ngrok address is https although Caddy
# behind it serves plain HTTP.
selfhost_url_scheme() {
  case "$1" in
    http) printf 'http' ;;
    *) printf 'https' ;;
  esac
}

selfhost_env_file_has_key() {
  local flag="$1"
  [ -f "$SELFHOST_ENV_FILE" ] || return 1
  grep -Eq "^[[:space:]]*(export[[:space:]]+)?${flag}[[:space:]]*=" "$SELFHOST_ENV_FILE"
}

# Check only what is needed to select the Compose files. Maintenance must still work with
# invalid delivery settings.
validate_selfhost_stack_shape() {
  local storage_mode origin_mode origin_domain origin_secret scheme
  storage_mode="$(selfhost_mode_from_env_file SELFHOST_STORAGE_MODE)"
  origin_mode="$(selfhost_mode_from_env_file SELFHOST_STORAGE_ORIGIN_MODE)"
  scheme="$(selfhost_scheme_from_env_file)"

  case "${origin_mode:-direct}" in
    direct | cdn-origin) ;;
    *) fail_selfhost "SELFHOST_STORAGE_ORIGIN_MODE=${origin_mode} in ${SELFHOST_ENV_FILE} is not a recognized value; allowed values: direct, cdn-origin. Fix the flag — falling back to direct here would drop the protected CloudFront origin site from the assembled stack." ;;
  esac

  # The scheme selects the plain-HTTP or ngrok overlay, so an unrecognized
  # value must fail here like the mode flags do: falling back to https would
  # recreate a deployment installed for plain HTTP or ngrok as one that tries
  # to obtain certificates it cannot get, and take every URL clients were
  # given with it.
  case "$scheme" in
    https | http | ngrok) ;;
    *) fail_selfhost "SELFHOST_SCHEME=${scheme} in ${SELFHOST_ENV_FILE} is not a recognized value; allowed values: https, http, ngrok. Fix the flag — falling back to https here would try to obtain certificates for a stack that was installed for plain HTTP or ngrok." ;;
  esac

  [ "${origin_mode:-direct}" = "cdn-origin" ] || return 0
  # The cdn-origin overlay is only appended for bundled storage, so the same
  # flag on an external bucket assembles the ordinary external stack. That is a
  # wrong belief, not a wrong stack; validate_selfhost_delivery_config rejects
  # it at install time.
  [ "${storage_mode:-bundled}" = "bundled" ] || return 0

  # An empty value in either slot makes Caddy's header matcher malformed, which
  # fails the WHOLE Caddyfile to adapt — API and dashboard sites included, not
  # just the origin. Fail before `up -d` rather than after.
  origin_domain="$(selfhost_mode_from_env_file CODEMAGIC_PATCH_STORAGE_ORIGIN_DOMAIN)"
  origin_secret="$(selfhost_mode_from_env_file CLOUDFRONT_ORIGIN_VERIFY_SECRET)"
  [ -n "$origin_domain" ] || fail_selfhost "CODEMAGIC_PATCH_STORAGE_ORIGIN_DOMAIN is missing or empty in ${SELFHOST_ENV_FILE}; it is required when SELFHOST_STORAGE_ORIGIN_MODE=cdn-origin."
  [ -n "$origin_secret" ] || fail_selfhost "CLOUDFRONT_ORIGIN_VERIFY_SECRET is missing or empty in ${SELFHOST_ENV_FILE}; it is required when SELFHOST_STORAGE_ORIGIN_MODE=cdn-origin."
  # CLOUDFRONT_ORIGIN_VERIFY_SECRET_PREVIOUS is deliberately optional: only a
  # rotation in flight has a second live value. The compose overlay falls back
  # to the current secret, so an absent or emptied slot is the normal steady
  # state rather than a config error.
}

# Validate the settings the server needs to boot before restarting it.
validate_selfhost_delivery_bootable() {
  local delivery_adapter distribution_id
  local cloudfront_access_key cloudfront_secret_key
  delivery_adapter="$(selfhost_mode_from_env_file DELIVERY_ADAPTER)"
  [ "${delivery_adapter:-base-url}" = "cloudfront" ] || return 0

  distribution_id="$(selfhost_mode_from_env_file CLOUDFRONT_DISTRIBUTION_ID)"
  cloudfront_access_key="$(selfhost_mode_from_env_file CLOUDFRONT_ACCESS_KEY_ID)"
  cloudfront_secret_key="$(selfhost_mode_from_env_file CLOUDFRONT_SECRET_ACCESS_KEY)"

  [ -n "$distribution_id" ] || fail_selfhost "CLOUDFRONT_DISTRIBUTION_ID is missing or empty in ${SELFHOST_ENV_FILE}; it is required when DELIVERY_ADAPTER=cloudfront. The server refuses to start without it, so fix this before the stack is recreated."
  if { [ -n "$cloudfront_access_key" ] && [ -z "$cloudfront_secret_key" ]; } ||
    { [ -z "$cloudfront_access_key" ] && [ -n "$cloudfront_secret_key" ]; }; then
    fail_selfhost "CLOUDFRONT_ACCESS_KEY_ID and CLOUDFRONT_SECRET_ACCESS_KEY in ${SELFHOST_ENV_FILE} must be set together, or both omitted to use the AWS SDK default credential chain. The server refuses to start on a half pair, so fix this before the stack is recreated."
  fi
}

# Reserve delivery consistency checks for installation so a broken configuration remains
# repairable.
validate_selfhost_delivery_config() {
  local storage_mode origin_mode delivery_adapter
  storage_mode="$(selfhost_mode_from_env_file SELFHOST_STORAGE_MODE)"
  origin_mode="$(selfhost_mode_from_env_file SELFHOST_STORAGE_ORIGIN_MODE)"
  delivery_adapter="$(selfhost_mode_from_env_file DELIVERY_ADAPTER)"

  validate_selfhost_delivery_bootable

  if [ "${storage_mode:-bundled}" != "bundled" ]; then
    if [ "${origin_mode:-direct}" != "direct" ] ||
      selfhost_env_file_has_key CODEMAGIC_PATCH_STORAGE_ORIGIN_DOMAIN ||
      selfhost_env_file_has_key CLOUDFRONT_ORIGIN_VERIFY_SECRET ||
      selfhost_env_file_has_key CLOUDFRONT_ORIGIN_VERIFY_SECRET_PREVIOUS; then
      fail_selfhost "SELFHOST_STORAGE_ORIGIN_MODE=cdn-origin and the CODEMAGIC_PATCH_STORAGE_ORIGIN_DOMAIN/CLOUDFRONT_ORIGIN_VERIFY_SECRET variables are bundled-storage-only. ${SELFHOST_ENV_FILE} selects SELFHOST_STORAGE_MODE=${storage_mode}; remove those values and use SELFHOST_STORAGE_ORIGIN_MODE=direct."
    fi
  fi

  if [ "${storage_mode:-bundled}" = "bundled" ] &&
    [ "${delivery_adapter:-base-url}" = "cloudfront" ] &&
    [ "${origin_mode:-direct}" != "cdn-origin" ]; then
    fail_selfhost "DELIVERY_ADAPTER=cloudfront with bundled storage requires SELFHOST_STORAGE_ORIGIN_MODE=cdn-origin; direct mode has no protected CloudFront origin site."
  fi

  if [ "${origin_mode:-direct}" = "direct" ] &&
    { selfhost_env_file_has_key CODEMAGIC_PATCH_STORAGE_ORIGIN_DOMAIN ||
      selfhost_env_file_has_key CLOUDFRONT_ORIGIN_VERIFY_SECRET ||
      selfhost_env_file_has_key CLOUDFRONT_ORIGIN_VERIFY_SECRET_PREVIOUS; }; then
    fail_selfhost "CODEMAGIC_PATCH_STORAGE_ORIGIN_DOMAIN and CLOUDFRONT_ORIGIN_VERIFY_SECRET variables require SELFHOST_STORAGE_ORIGIN_MODE=cdn-origin; direct mode would ignore them."
  fi

  if [ "${origin_mode:-direct}" = "cdn-origin" ] &&
    [ "${delivery_adapter:-base-url}" != "cloudfront" ]; then
    warn_selfhost "SELFHOST_STORAGE_ORIGIN_MODE=cdn-origin is active while DELIVERY_ADAPTER=${delivery_adapter:-base-url}; the protected origin site will remain available for rollback/debugging but is idle until CloudFront delivery is selected."
  fi
}

# Validate the merged ports because a later override can expose a loopback-only HTTP stack.
validate_selfhost_http_loopback_only() {
  local rendered published loopback
  # A rendering error is left to the real invocation, which reports it.
  rendered="$(docker compose --project-name "$SELFHOST_PROJECT_NAME" --env-file "$SELFHOST_ENV_FILE" "$@" config 2>/dev/null)" || return 0
  published="$(printf '%s\n' "$rendered" | grep -c '^ *published:' || true)"
  loopback="$(printf '%s\n' "$rendered" | grep -c '^ *host_ip: 127\.0\.0\.1$' || true)"
  [ "$published" -eq "$loopback" ] && return 0
  fail_selfhost "SELFHOST_SCHEME=http in ${SELFHOST_ENV_FILE}, but the assembled stack publishes a port on every interface (a published port without host_ip 127.0.0.1). Plain HTTP serves this machine alone, and that is the loopback binding — not Caddy's localhost site address, which any machine on the network satisfies by sending Host: localhost. Look for a plain ports: entry in ${SELFHOST_COMPOSE_OVERRIDE_FILE} (on http it must bind to 127.0.0.1, or use ports: !override), and check that this docker compose release understands the !override tag. Published ports as rendered:
$(printf '%s\n' "$rendered" | grep -n -B1 -A3 '^ *published:')"
}

# The -f list for this deployment, into SELFHOST_COMPOSE_FILE_ARGS, chosen by
# the mode flags in the env file. compose_selfhost runs compose with it, and
# selfhost_compose_command prints it for an operator to run by hand.
selfhost_compose_file_args() {
  local db_mode storage_mode origin_mode scheme
  db_mode="$(selfhost_mode_from_env_file SELFHOST_DATABASE_MODE)"
  storage_mode="$(selfhost_mode_from_env_file SELFHOST_STORAGE_MODE)"
  origin_mode="$(selfhost_mode_from_env_file SELFHOST_STORAGE_ORIGIN_MODE)"
  scheme="$(selfhost_scheme_from_env_file)"

  # An unrecognized mode must fail hard, never fall back to bundled: on an
  # external-DB deployment a typo'd flag would assemble the bundled stack,
  # start a fresh empty Postgres, and come up healthy while looking empty.
  local -a compose_files=(-f "$SELFHOST_COMPOSE_FILE")
  case "${db_mode:-bundled}" in
    bundled) compose_files+=(-f "$SELFHOST_COMPOSE_BUNDLED_DB_FILE") ;;
    external) compose_files+=(-f "$SELFHOST_COMPOSE_EXTERNAL_DB_FILE") ;;
    *) fail_selfhost "SELFHOST_DATABASE_MODE=${db_mode} in ${SELFHOST_ENV_FILE} is not a recognized value; allowed values: bundled, external. Fix the flag — falling back to the bundled database here could start an empty Postgres instead of your external one." ;;
  esac
  case "${storage_mode:-bundled}" in
    bundled)
      compose_files+=(-f "$SELFHOST_COMPOSE_BUNDLED_STORAGE_FILE")
      if [ "${origin_mode:-direct}" = "cdn-origin" ]; then
        compose_files+=(-f "$SELFHOST_COMPOSE_BUNDLED_STORAGE_CDN_ORIGIN_FILE")
      fi
      ;;
    s3) compose_files+=(-f "$SELFHOST_COMPOSE_STORAGE_S3_FILE") ;;
    gcs) compose_files+=(-f "$SELFHOST_COMPOSE_STORAGE_GCS_FILE") ;;
    *) fail_selfhost "SELFHOST_STORAGE_MODE=${storage_mode} in ${SELFHOST_ENV_FILE} is not a recognized value; allowed values: bundled, s3, gcs. Fix the flag — falling back to bundled storage here could point the stack at an empty Silo instead of your external bucket." ;;
  esac
  # The plain-HTTP overlay only adds to caddy, so it goes after every overlay
  # that selects a Caddyfile; the ngrok overlay selects one itself and must
  # win over the storage overlays' choice, so it takes the same position.
  # validate_selfhost_stack_shape has already rejected any value other than
  # https/http/ngrok.
  case "$scheme" in
    http) compose_files+=(-f "$SELFHOST_COMPOSE_HTTP_FILE") ;;
    ngrok) compose_files+=(-f "$SELFHOST_COMPOSE_NGROK_FILE") ;;
  esac
  # Operator overlay stays last so it can tweak whatever the mode overlays set.
  if [ -f "$SELFHOST_COMPOSE_OVERRIDE_FILE" ]; then
    compose_files+=(-f "$SELFHOST_COMPOSE_OVERRIDE_FILE")
  fi
  SELFHOST_COMPOSE_FILE_ARGS=("${compose_files[@]}")
}

# The compose invocation compose_selfhost runs, shell-quoted, for guidance
# that tells the operator to run a compose command themselves.
selfhost_compose_command() {
  selfhost_compose_file_args
  printf 'docker compose --project-name %q --env-file %q' "$SELFHOST_PROJECT_NAME" "$SELFHOST_ENV_FILE"
  printf ' %q' "${SELFHOST_COMPOSE_FILE_ARGS[@]}"
}

compose_selfhost() {
  if [ ! -f "$SELFHOST_COMPOSE_OVERRIDE_FILE" ] && selfhost_compose_override_required; then
    fail_selfhost "this deployment requires ${SELFHOST_COMPOSE_OVERRIDE_FILE} (SELFHOST_REQUIRE_COMPOSE_OVERRIDE=true in ${SELFHOST_ENV_FILE}), but the file is missing — running compose without it would silently revert the stack to the base configuration. Restore the override (re-run the installer that wrote it), or set SELFHOST_REQUIRE_COMPOSE_OVERRIDE=false to proceed without it."
  fi

  validate_selfhost_stack_shape

  local scheme
  scheme="$(selfhost_scheme_from_env_file)"
  selfhost_compose_file_args
  local -a compose_files=("${SELFHOST_COMPOSE_FILE_ARGS[@]}")

  # The loopback rule guards the commands that apply port bindings (and
  # `config`, which is how the stack is inspected), not every ps/logs/exec:
  # those run in readiness loops and must not re-render the stack each time.
  if [ "$scheme" = "http" ]; then
    case "${1:-}" in
      up | create | config) validate_selfhost_http_loopback_only "${compose_files[@]}" ;;
    esac
  fi

  # Exported variables override --env-file in Compose. Clear stale values before applying
  # the deployment settings.
  CLOUDFRONT_ORIGIN_VERIFY_SECRET_PREVIOUS="$(selfhost_mode_from_env_file CLOUDFRONT_ORIGIN_VERIFY_SECRET_PREVIOUS)" \
    docker compose \
    --project-name "$SELFHOST_PROJECT_NAME" \
    --env-file "$SELFHOST_ENV_FILE" \
    "${compose_files[@]}" \
    "$@"
}

selfhost_container_id() {
  local service="$1"
  compose_selfhost ps -q "$service"
}

selfhost_health_status() {
  local service="$1"
  local container_id
  container_id="$(selfhost_container_id "$service")"
  [ -n "$container_id" ] || return 1
  selfhost_container_health_status "$container_id"
}

selfhost_container_health_status() {
  local container_id="$1"
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container_id"
}

# Fail fast if a service container is not running. Use before operations that
# require a live stack (e.g. backup) so a stopped stack errors immediately
# instead of after wait_for_selfhost_service's full timeout.
require_selfhost_service_running() {
  local service="$1"
  if [ -z "$(compose_selfhost ps --status running -q "$service" 2>/dev/null)" ]; then
    fail_selfhost "the self-host stack is not running (${service} is down); start it before continuing — e.g. scripts/selfhost/install.sh, or: docker compose --project-name ${SELFHOST_PROJECT_NAME} --env-file ${SELFHOST_ENV_FILE} -f ${SELFHOST_COMPOSE_FILE} -f <mode overlays> up -d (the -f list depends on the SELFHOST_DATABASE_MODE/SELFHOST_STORAGE_MODE flags in the env file; the overlays live in ${SELFHOST_REPO_ROOT}/deploy/selfhost/, e.g. compose.bundled-db.yml for the default bundled database)"
  fi
}

# An optional container id waits on that exact container instead of resolving
# the service through compose, whose env file or compose files may have
# changed since the container was created.
wait_for_selfhost_service() {
  local service="$1"
  local timeout_seconds="${2:-$SELFHOST_DEFAULT_TIMEOUT_SECONDS}"
  local container_id="${3:-}"
  local deadline
  local status
  deadline=$((SECONDS + timeout_seconds))

  while [ "$SECONDS" -lt "$deadline" ]; do
    if [ -n "$container_id" ]; then
      status="$(selfhost_container_health_status "$container_id" 2>/dev/null || true)"
    else
      status="$(selfhost_health_status "$service" 2>/dev/null || true)"
    fi
    case "$status" in
      healthy|running)
        log_selfhost "${service} is ${status}"
        return 0
        ;;
      unhealthy|exited|dead)
        selfhost_service_logs "$service" "$container_id"
        fail_selfhost "${service} is ${status}"
        ;;
    esac
    sleep 3
  done

  selfhost_service_logs "$service" "$container_id"
  fail_selfhost "timed out waiting for ${service}"
}

selfhost_service_logs() {
  local service="$1"
  local container_id="${2:-}"
  if [ -n "$container_id" ]; then
    docker logs --tail=80 "$container_id" >&2 || true
  else
    compose_selfhost logs --tail=80 "$service" >&2 || true
  fi
}

wait_for_selfhost_http() {
  local url="$1"
  local label="$2"
  local timeout_seconds="${3:-$SELFHOST_DEFAULT_TIMEOUT_SECONDS}"
  local heartbeat_seconds="${SELFHOST_HTTP_HEARTBEAT_SECONDS:-30}"
  local start
  local deadline
  local next_heartbeat
  local status
  local elapsed
  start="$SECONDS"
  deadline=$((start + timeout_seconds))
  next_heartbeat=$((start + heartbeat_seconds))

  while [ "$SECONDS" -lt "$deadline" ]; do
    status="$(curl -sS -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)"
    case "$status" in
      2*|3*)
        log_selfhost "${label} is reachable: ${url}"
        return 0
        ;;
    esac
    if [ "$SECONDS" -ge "$next_heartbeat" ]; then
      elapsed=$((SECONDS - start))
      log_selfhost "still waiting for ${label} (${elapsed}s/${timeout_seconds}s, last status ${status:-none}): ${url}"
      next_heartbeat=$((SECONDS + heartbeat_seconds))
    fi
    sleep 5
  done

  # On the ngrok stack the public address is the agent's, not a DNS record
  # and a certificate: its log names the cause (a token revoked, the address
  # taken by another agent), so it is shown next to caddy's.
  if [ -f "$SELFHOST_ENV_FILE" ] && [ "$(selfhost_scheme_from_env_file)" = "ngrok" ]; then
    compose_selfhost logs --tail=40 ngrok >&2 || true
    compose_selfhost logs --tail=40 caddy >&2 || true
    fail_selfhost "${label} did not become reachable at ${url}; check the ngrok agent's log above (\`docker compose logs ngrok\` in the stack) — a revoked authtoken, or the address already online from another ngrok agent, stops it — and the caddy log"
  fi
  compose_selfhost logs --tail=80 caddy >&2 || true
  fail_selfhost "${label} did not become reachable at ${url}; check DNS, firewall, and Caddy certificate logs"
}

# Stable and ephemeral ngrok addresses share suffixes. Only the first label distinguishes
# them.
selfhost_ngrok_address_is_ephemeral() {
  local label="${1#https://}"
  label="${label%%/*}"
  label="${label%%.*}"
  printf '%s\n' "$label" |
    grep -Eq '^[0-9a-f]+(-(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){4}$'
}

# Pass the token by environment name to keep it out of argv. The CLI classifies errors by
# their wording.
selfhost_ngrok_address() {
  local domain="${1:-}"
  # Names the caller's own flag in the ephemeral failure below: --domain
  # here, --api-domain from install.sh, --ngrok-domain once the CLI has
  # rewritten the message.
  local domain_flag="${2:---domain}"
  local timeout_seconds="${SELFHOST_NGROK_TIMEOUT_SECONDS:-45}"
  local container="codemagic-patch-ngrok-probe-$$"
  local deadline output url state
  local -a endpoint=(http 80)

  [ -n "${NGROK_AUTHTOKEN:-}" ] ||
    fail_selfhost "NGROK_AUTHTOKEN is not set. Copy your authtoken from https://dashboard.ngrok.com/get-started/your-authtoken (a free account works), export NGROK_AUTHTOKEN, and rerun."
  docker info >/dev/null 2>&1 ||
    fail_selfhost "Docker is not running, or this user cannot reach it; start Docker and rerun."
  if [ -n "$domain" ]; then
    endpoint+=(--url "https://${domain}")
  fi

  export NGROK_AUTHTOKEN
  # A leftover agent holds the address and prevents the real stack from starting.
  local stale
  stale="$(docker ps -aq --filter "name=codemagic-patch-ngrok-probe-" 2>/dev/null || true)"
  if [ -n "$stale" ]; then
    # shellcheck disable=SC2086  # one container id per word
    docker rm -f $stale >/dev/null 2>&1 || true
  fi
  # shellcheck disable=SC2064  # the name is fixed now, on purpose
  trap "docker rm -f '${container}' >/dev/null 2>&1 || true" EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  docker run -d --name "$container" -e NGROK_AUTHTOKEN "$SELFHOST_NGROK_IMAGE" \
    "${endpoint[@]}" --log stdout --log-format json >/dev/null ||
    fail_selfhost "could not start the ngrok agent container (${SELFHOST_NGROK_IMAGE}); check that Docker can pull it, and rerun."

  deadline=$((SECONDS + timeout_seconds))
  while :; do
    url="$(docker exec "$container" wget -qO- http://127.0.0.1:4040/api/endpoints 2>/dev/null |
      sed -n 's/.*"url":"\(https:\/\/[^"]*\)".*/\1/p' | head -n 1 || true)"
    output="$(docker logs "$container" 2>&1 || true)"
    if [ -z "$url" ]; then
      url="$(printf '%s\n' "$output" | grep 'started tunnel' |
        sed -n 's/.*"url":"\(https:\/\/[^"]*\)".*/\1/p' | head -n 1 || true)"
    fi
    if [ -n "$url" ]; then
      selfhost_ngrok_probe_done "$container"
      # An ephemeral address cannot carry an install: the OAuth callback is
      # registered against it, and ngrok issues a different address on the
      # next run, so the install would break the moment that happened. Stop
      # before anything is written rather than part-way through.
      if [ -z "$domain" ] && selfhost_ngrok_address_is_ephemeral "$url"; then
        fail_selfhost "ngrok gave this account the ephemeral address ${url}, which changes every time the agent restarts. An install is tied to its address through the OAuth callback, so it would stop working as soon as that happened. Rerun with ${domain_flag} <domain>, naming the dev domain shown under Domains at https://dashboard.ngrok.com/domains — every account has one, free plans included."
      fi
      printf '%s\n' "$url"
      return 0
    fi
    state="$(docker inspect -f '{{.State.Status}}' "$container" 2>/dev/null || true)"
    if printf '%s\n' "$output" | grep -q 'ERR_NGROK_' || [ "$state" = "exited" ] || [ "$state" = "dead" ]; then
      selfhost_ngrok_probe_done "$container"
      selfhost_ngrok_fail "$output" "$domain"
    fi
    [ "$SECONDS" -lt "$deadline" ] || break
    sleep 1
  done
  selfhost_ngrok_probe_done "$container"
  fail_selfhost "ngrok did not report an address within ${timeout_seconds}s; check that this machine can reach ngrok (a proxy or firewall can block the agent), and rerun."
}

# Removes selfhost_ngrok_address's probe, and the traps that were standing by
# to remove it.
selfhost_ngrok_probe_done() {
  docker rm -f "$1" >/dev/null 2>&1 || true
  trap - EXIT INT TERM HUP
}

# The stack's ngrok agent reports its endpoint, or an ERR_NGROK_ code, within
# seconds of starting. Failing on the code here beats the five-minute public
# wait that would otherwise end in a generic timeout. An agent that has said
# neither when the time is up is left to the public wait, which shows its log
# if the address never answers.
wait_for_selfhost_ngrok_online() {
  local timeout_seconds="${SELFHOST_NGROK_TIMEOUT_SECONDS:-45}"
  local deadline output
  deadline=$((SECONDS + timeout_seconds))
  while :; do
    output="$(compose_selfhost logs --no-color ngrok 2>&1 || true)"
    if printf '%s\n' "$output" | grep -q 'started tunnel'; then
      log_selfhost "ngrok is serving https://${CODEMAGIC_PATCH_API_DOMAIN}"
      return 0
    fi
    if printf '%s\n' "$output" | grep -q 'ERR_NGROK_'; then
      selfhost_ngrok_fail "$output" "$CODEMAGIC_PATCH_API_DOMAIN"
    fi
    [ "$SECONDS" -lt "$deadline" ] || break
    sleep 2
  done
  warn_selfhost "the ngrok agent has not reported its endpoint after ${timeout_seconds}s; waiting on the public address instead"
}

# Turns an agent's failure output into the instruction that fixes it; $2 is
# the domain it was asked to serve, when one was named. The codes are ngrok's
# own (https://ngrok.com/docs/errors/); anything else is relayed as the agent
# reported it.
selfhost_ngrok_fail() {
  local output="$1" domain="${2:-}" code detail
  code="$(printf '%s\n' "$output" | grep -o 'ERR_NGROK_[0-9]*' | head -n 1 || true)"
  case "$code" in
    ERR_NGROK_105 | ERR_NGROK_107 | ERR_NGROK_4018)
      fail_selfhost "ngrok rejected the authtoken (${code}). Copy it again from https://dashboard.ngrok.com/get-started/your-authtoken and rerun."
      ;;
    ERR_NGROK_334)
      detail="this ngrok account's address"
      [ -z "$domain" ] || detail="https://${domain}"
      fail_selfhost "${detail} is already online from another ngrok agent (${code}). An address serves one agent at a time: stop the other one — an \`ngrok http …\` in another terminal, for example — and rerun, or use another domain your ngrok plan has reserved (paid plans)."
      ;;
    # A domain the account may not use: a paid-plan feature on the free plan
    # (313, 314, 412, 15002), one it has not reserved (319, 354), one another
    # account holds (320), or one reserved in another region (322).
    ERR_NGROK_313 | ERR_NGROK_314 | ERR_NGROK_319 | ERR_NGROK_320 | ERR_NGROK_322 | ERR_NGROK_354 | ERR_NGROK_412 | ERR_NGROK_15002)
      detail="$(printf '%s\n' "$output" | grep -m 1 'ERR_NGROK_' || true)"
      fail_selfhost "this ngrok account cannot serve ${domain:-that domain} (${code}): reserve it under Domains at https://dashboard.ngrok.com/domains (a paid-plan feature), or leave the domain out to use the account's own dev domain. ngrok said: ${detail}"
      ;;
  esac
  detail="$(printf '%s\n' "$output" | grep -m 1 -E 'ERR_NGROK_|"lvl":"(eror|crit)"' || true)"
  [ -n "$detail" ] || detail="$(printf '%s\n' "$output" | tail -n 3)"
  fail_selfhost "the ngrok agent stopped before reporting an address${code:+ (${code})}: ${detail}"
}

random_selfhost_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
    return
  fi

  local secret
  secret="$(LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 64 || true)"
  [ "${#secret}" -eq 64 ] || fail_selfhost "could not generate a random secret"
  printf '%s' "$secret"
  printf '\n'
}

strip_trailing_slash() {
  local value="$1"
  printf '%s' "${value%/}"
}

# Validate (and migrate) the OAuth env the server refuses to boot without.
# Call after load_selfhost_env. Pre-OAuth installs recorded the admin email
# only as ACME_EMAIL, so INITIAL_ADMIN_EMAILS is backfilled from it; the
# CLI auth secret is server-local and can simply be generated.
ensure_selfhost_oauth_env() {
  local env_changed=0

  # The server refuses to boot in MODE=all/api unless at least one OAuth
  # provider is configured.
  local provider id_var secret_var noun_var configured=0
  for provider in $SELFHOST_OAUTH_PROVIDERS; do
    id_var="${provider}_OAUTH_CLIENT_ID"
    [ -z "${!id_var:-}" ] || configured=1
  done
  if [ "$configured" -eq 0 ]; then
    fail_selfhost "Neither GITHUB_OAUTH_CLIENT_ID, BITBUCKET_OAUTH_CLIENT_ID, nor GITLAB_OAUTH_CLIENT_ID is set in ${SELFHOST_ENV_FILE}. At least one OAuth sign-in provider is required. Create a GitHub OAuth App, a Bitbucket OAuth consumer, or a GitLab application and add its client id and secret to the env file, then rerun. Existing API tokens keep working."
  fi

  # The server rejects partially configured OAuth providers.
  for provider in $SELFHOST_OAUTH_PROVIDERS; do
    id_var="${provider}_OAUTH_CLIENT_ID"
    secret_var="${provider}_OAUTH_CLIENT_SECRET"
    noun_var="SELFHOST_OAUTH_${provider}_SECRET_NOUN"
    if [ -n "${!id_var:-}" ] && [ -z "${!secret_var:-}" ]; then
      case "$provider" in
        GITHUB) fail_selfhost "GITHUB_OAUTH_CLIENT_ID is set in ${SELFHOST_ENV_FILE} but GITHUB_OAUTH_CLIENT_SECRET is missing. Every sign-in path performs the confidential web code exchange, which needs the client secret: add an Authorization callback URL $(selfhost_url_scheme "$(selfhost_scheme_from_env_file)")://${CODEMAGIC_PATCH_API_DOMAIN:-<your API domain>}/auth/callback to your GitHub OAuth App, generate a client secret, and add GITHUB_OAUTH_CLIENT_SECRET to the env file (or remove the client id to run without GitHub sign-in), then rerun." ;;
        *) fail_selfhost "${id_var} is set in ${SELFHOST_ENV_FILE} but ${secret_var} is missing. Add the ${!noun_var} secret (or remove the client id), then rerun." ;;
      esac
    fi
  done

  # OAUTH_CLI_AUTH_SECRET signs the CLI browser-login authorization codes.
  # Older env files carry it under the legacy name
  # OAUTH_DEVICE_POLL_TOKEN_SECRET, which the server reads as a permanent
  # fallback — keep whichever is present, generate only when both are absent.
  if [ -z "${OAUTH_CLI_AUTH_SECRET:-}" ] && [ -z "${OAUTH_DEVICE_POLL_TOKEN_SECRET:-}" ]; then
    log_selfhost "OAUTH_CLI_AUTH_SECRET is missing; generating one"
    set_selfhost_env_value OAUTH_CLI_AUTH_SECRET "$(random_selfhost_secret)"
    env_changed=1
  elif [ -n "${OAUTH_CLI_AUTH_SECRET:-}" ] && [ "${#OAUTH_CLI_AUTH_SECRET}" -lt 32 ]; then
    # The server enforces this minimum at boot; fail here instead of after
    # the backup/build.
    fail_selfhost "OAUTH_CLI_AUTH_SECRET in ${SELFHOST_ENV_FILE} is shorter than 32 characters and the server will refuse to boot with it. Set a longer value, or remove the line to have one generated."
  elif [ -z "${OAUTH_CLI_AUTH_SECRET:-}" ] && [ "${#OAUTH_DEVICE_POLL_TOKEN_SECRET}" -lt 32 ]; then
    fail_selfhost "OAUTH_DEVICE_POLL_TOKEN_SECRET in ${SELFHOST_ENV_FILE} is shorter than 32 characters and the server will refuse to boot with it. Set a longer value (or replace the line with OAUTH_CLI_AUTH_SECRET), or remove it to have one generated."
  fi

  # The server requires INITIAL_ADMIN_EMAILS only under invite-only
  # registration; an open-registration stack boots without it.
  if [ "${REGISTRATION_MODE:-invite_only}" != "open" ] &&
    [ -z "${INITIAL_ADMIN_EMAILS:-}" ]; then
    if [ -n "${ACME_EMAIL:-}" ]; then
      log_selfhost "INITIAL_ADMIN_EMAILS is missing; backfilling from ACME_EMAIL=${ACME_EMAIL}"
      warn_selfhost "the admin must sign in with the GitHub, Bitbucket, or GitLab account whose verified primary email is ${ACME_EMAIL}; edit INITIAL_ADMIN_EMAILS in ${SELFHOST_ENV_FILE} if that is not the admin's email"
      set_selfhost_env_value INITIAL_ADMIN_EMAILS "$ACME_EMAIL"
      env_changed=1
    else
      fail_selfhost "INITIAL_ADMIN_EMAILS is missing from ${SELFHOST_ENV_FILE} and there is no ACME_EMAIL to backfill from. Add INITIAL_ADMIN_EMAILS=<admin email> (the admin's verified primary email on GitHub, Bitbucket, or GitLab), then rerun."
    fi
  fi

  if [ "$env_changed" -eq 1 ]; then
    load_selfhost_env
  fi
}

set_selfhost_env_value() {
  local key="$1"
  local value="$2"
  local tmp
  tmp="$(mktemp "${SELFHOST_ENV_FILE}.XXXXXX")"

  # Pass the replacement through the environment because awk -v interprets backslash
  # escapes.
  CMPATCH_ENV_LINE="${key}=${value}" awk -v key="$key" '
    BEGIN { replaced = 0; line = ENVIRON["CMPATCH_ENV_LINE"] }
    index($0, key "=") == 1 {
      print line
      replaced = 1
      next
    }
    { print }
    END {
      if (replaced == 0) {
        print line
      }
    }
  ' "$SELFHOST_ENV_FILE" >"$tmp"

  chmod 600 "$tmp"
  mv "$tmp" "$SELFHOST_ENV_FILE"
}

# Keep secrets single-quoted so Compose cannot interpolate them.
set_selfhost_env_literal() {
  local key="$1"
  local value="$2"
  set_selfhost_env_value "$key" "'${value}'"
}

remove_selfhost_env_value() {
  local key="$1"
  local tmp
  tmp="$(mktemp "${SELFHOST_ENV_FILE}.XXXXXX")"

  awk -v key="$key" '
    index($0, key "=") == 1 {
      next
    }
    { print }
  ' "$SELFHOST_ENV_FILE" >"$tmp"

  chmod 600 "$tmp"
  mv "$tmp" "$SELFHOST_ENV_FILE"
}

# Point CODEMAGIC_PATCH_CADDY_IMAGE at the stock image when the env file lacks
# it (older than the key) or still names the locally built legacy image. Any
# other non-empty value is an operator override and is kept. Updates the file
# and the exported value, so the next compose call sees it either way.
migrate_selfhost_caddy_image() {
  local current="${CODEMAGIC_PATCH_CADDY_IMAGE:-}"

  if [ -z "$current" ]; then
    log_selfhost "CODEMAGIC_PATCH_CADDY_IMAGE was missing; defaulting to ${SELFHOST_CADDY_IMAGE}"
  elif [ "$current" = "$SELFHOST_LEGACY_CADDY_IMAGE" ]; then
    log_selfhost "CODEMAGIC_PATCH_CADDY_IMAGE=${current} was built on this host, which the stack no longer does; switching to the stock ${SELFHOST_CADDY_IMAGE}"
  else
    return 0
  fi
  set_selfhost_env_value CODEMAGIC_PATCH_CADDY_IMAGE "$SELFHOST_CADDY_IMAGE"
  export CODEMAGIC_PATCH_CADDY_IMAGE="$SELFHOST_CADDY_IMAGE"
}

# ---------------------------------------------------------------------------
# The published server image
# ---------------------------------------------------------------------------

# The server image a source build produces. Compose tags the build result
# with the service's image value, so a source build always sets this local
# ref first: a `repo:tag@sha256:` ref cannot be a build tag. On its own the
# value is not a legacy install; together with branch `main` it is.
# shellcheck disable=SC2034  # consumed by the sourcing scripts (install/upgrade)
SELFHOST_LOCAL_SERVER_IMAGE="codemagic-patch-server:selfhost"
SELFHOST_SERVER_TAG_PREFIX="codemagic-patch-server-v"
SELFHOST_SERVER_IMAGE_ASSET="server-image.json"
# The repository releases (and their server-image.json) come from, as
# owner/name. Test-only override: CMPATCH_TEST_SOURCE_REPO=owner/name, the
# same variable the CLI reads, points the asset download and the expected
# image repository (ghcr.io/<owner/name lowercased>-server) at a scratch
# repository. The CLI exports it to the scripts it runs when it is set; it is
# never written to the env file.
SELFHOST_SOURCE_REPO_SLUG="codemagic-ci-cd/codemagic-patch"

selfhost_source_repo_slug() {
  local slug="${CMPATCH_TEST_SOURCE_REPO:-$SELFHOST_SOURCE_REPO_SLUG}"
  case "$slug" in
    */*/* | /* | */ | *[!A-Za-z0-9._/-]*) fail_selfhost "CMPATCH_TEST_SOURCE_REPO must be owner/name, got ${slug}" ;;
    */*) ;;
    *) fail_selfhost "CMPATCH_TEST_SOURCE_REPO must be owner/name, got ${slug}" ;;
  esac
  printf '%s' "$slug"
}

selfhost_source_repo_url() {
  printf 'https://github.com/%s' "$(selfhost_source_repo_slug)"
}

selfhost_server_image_repository() {
  printf 'ghcr.io/%s-server' "$(selfhost_source_repo_slug | tr '[:upper:]' '[:lower:]')"
}

# The server release tag the checkout's HEAD is at, or nothing. One release
# commit carries every component's tag, so this filters `tag --points-at`
# rather than trusting `describe --exact-match` to pick the server one.
selfhost_server_tag_at_head() {
  git -C "$SELFHOST_REPO_ROOT" tag --points-at HEAD 2>/dev/null |
    grep "^${SELFHOST_SERVER_TAG_PREFIX}" | head -n 1 || true
}

# Use the last successful checkout as a rollback hint. Only the schema check determines
# database compatibility.
record_selfhost_source_revision() {
  local revision
  [ -f "$SELFHOST_ENV_FILE" ] || return 0
  revision="$(git -C "$SELFHOST_REPO_ROOT" rev-parse --verify --quiet 'HEAD^{commit}' 2>/dev/null)" || return 0
  [ -n "$revision" ] || return 0
  set_selfhost_env_value SELFHOST_SOURCE_REVISION "$revision"
}

# Check the target image against applied migrations before allowing a downgrade. An older
# server may not understand the current schema.

# Makes the server image <ref> available on this host, without touching the
# stack: a plain `docker pull` (so the check's `compose run` neither pulls nor
# builds on its own, and the recreate finds it here), or with <local-only> = 1
# (--local-image) only a check that the image is already here. Returns 1 with
# SELFHOST_SCHEMA_ERROR set.
selfhost_fetch_server_image() {
  local ref="$1" local_only="${2:-0}"
  SELFHOST_SCHEMA_ERROR=""
  if [ "$local_only" -eq 1 ]; then
    docker image inspect "$ref" >/dev/null 2>&1 && return 0
    SELFHOST_SCHEMA_ERROR="--local-image was given but ${ref} is not present locally; build it first"
    return 1
  fi
  # The CLI's upgrade progress keys on this wording.
  log_selfhost "pulling target server image ${ref}"
  docker pull "$ref" && return 0
  SELFHOST_SCHEMA_ERROR="could not pull ${ref}; check the image reference and that this host can reach its registry (docker login for a private one)"
  return 1
}

# Use the deployment's database settings without starting dependencies. Return 3 for unknown
# migrations, 4 for an unreachable database and 5 for an image without schema checks.
selfhost_schema_compat() {
  local ref="$1" output err_file status=0
  SELFHOST_SCHEMA_UNKNOWN=""
  SELFHOST_SCHEMA_ERROR=""
  err_file="$(mktemp "${TMPDIR:-/tmp}/selfhost-schema-check.XXXXXX")"
  output="$(
    export CODEMAGIC_PATCH_SERVER_IMAGE="$ref"
    compose_selfhost run --rm --no-deps -T server node dist/schemaCheck.js 2>"$err_file"
  )" || status=$?
  SELFHOST_SCHEMA_EXIT="$status"
  output="$(printf '%s\n' "$output" | tr -d '\r' | grep '"schemaVersion"' | tail -n 1 || true)"
  SELFHOST_SCHEMA_ERROR="$(tr -d '\r' <"$err_file" | sed '/^[[:space:]]*$/d' | tail -n 1)"
  if [ "$status" -eq 1 ] && grep -q "Cannot find module.*schemaCheck" "$err_file"; then
    status=5
  fi
  rm -f "$err_file"
  # shellcheck disable=SC2034  # consumed by the sourcing scripts (upgrade/schema-check)
  SELFHOST_SCHEMA_APPLIED_COUNT="$(printf '%s' "$output" |
    sed -n 's/.*"applied"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p')"
  case "$status" in
    0) return 0 ;;
    3)
      # Migration names are [0-9a-z_], so the array needs no real JSON parser.
      SELFHOST_SCHEMA_UNKNOWN="$(printf '%s' "$output" |
        sed -n 's/.*"unknown"[[:space:]]*:[[:space:]]*\[\([^]]*\)\].*/\1/p' |
        tr -d '"' | tr ',' ' ' | tr -s '[:space:]' ' ' | sed 's/^ //;s/ $//')"
      return 3
      ;;
    4 | 5) return "$status" ;;
    *) return 1 ;;
  esac
}

# The message for selfhost_schema_compat's non-zero status $1 on the image
# $2, shared by upgrade.sh and schema-check.sh. $3 says what the stack was
# left as.
selfhost_schema_message() {
  local ref="$2" left="${3:-Nothing was changed.}"
  local skip="pass --skip-schema-check to upgrade without this check (unsafe: nothing then stops an older server from starting on a newer schema)"
  case "$1" in
    3)
      printf 'the database has migrations %s does not know (%s); running it would run an older server on a newer schema. %s Wait for a release that includes them, or restore the database from the backup taken before they were applied (%s/scripts/selfhost/restore.sh --restore-env <backup>).' \
        "$ref" "$(printf '%s' "${SELFHOST_SCHEMA_UNKNOWN:-the check named none}" | sed 's/ /, /g')" "$left" "$SELFHOST_REPO_ROOT"
      ;;
    4)
      printf "could not read the database's migration state (%s); start the stack (%s up -d) and rerun, or %s. %s" \
        "${SELFHOST_SCHEMA_ERROR:-no detail}" "$(selfhost_compose_command)" "$skip" "$left"
      ;;
    5) printf 'the server image %s predates the schema check (it needs 0.10.0 or newer); %s. %s' "$ref" "$skip" "$left" ;;
    *)
      printf 'the schema check of %s failed (exit %s: %s); fix that and rerun, or %s. %s' \
        "$ref" "$SELFHOST_SCHEMA_EXIT" "${SELFHOST_SCHEMA_ERROR:-no output}" "$skip" "$left"
      ;;
  esac
}

# One string field of a small JSON document, read without jq or node (the
# host has neither). The asset is flat and its values carry no quotes, so a
# value that would need escaping simply fails the cross-checks.
selfhost_json_string_field() {
  tr -d '\n\r' <"$1" |
    sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p"
}

selfhost_json_number_field() {
  tr -d '\n\r' <"$1" |
    sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\\([0-9][0-9]*\\).*/\\1/p"
}

# Verify the asset against the checked-out tag, commit and expected image repository before
# trusting its digest.
resolve_server_image_for_head() {
  local tag version url asset http_code curl_status=0 schema image asset_tag digest revision commit
  SELFHOST_RESOLVED_SERVER_IMAGE=""
  tag="$(selfhost_server_tag_at_head)"
  [ -n "$tag" ] || fail_selfhost "the checkout in ${SELFHOST_REPO_ROOT} is not at a ${SELFHOST_SERVER_TAG_PREFIX}* release tag, so there is no published server image to resolve"
  version="${tag#"$SELFHOST_SERVER_TAG_PREFIX"}"
  url="$(selfhost_source_repo_url)/releases/download/${tag}/${SELFHOST_SERVER_IMAGE_ASSET}"
  asset="$(mktemp "${TMPDIR:-/tmp}/selfhost-server-image.XXXXXX")"

  log_selfhost "resolving the published server image for ${tag}"
  http_code="$(curl -sSL --connect-timeout 15 --max-time 60 -o "$asset" -w '%{http_code}' "$url" 2>/dev/null)" || curl_status=$?
  case "${curl_status}:${http_code}" in
    0:200) ;;
    0:404)
      rm -f "$asset"
      fail_selfhost "this release has no published image (${tag} has no ${SELFHOST_SERVER_IMAGE_ASSET}); use --image <ref> to run an image you choose, or --build-from-source to build the server here."
      ;;
    *)
      rm -f "$asset"
      fail_selfhost "could not reach GitHub releases for ${url} (curl exit ${curl_status}, HTTP ${http_code:-none}). Retry, or pass --image <ref> to run an image you choose, or --build-from-source to build the server here."
      ;;
  esac

  schema="$(selfhost_json_number_field "$asset" schemaVersion)"
  image="$(selfhost_json_string_field "$asset" image)"
  asset_tag="$(selfhost_json_string_field "$asset" tag)"
  digest="$(selfhost_json_string_field "$asset" digest)"
  revision="$(selfhost_json_string_field "$asset" revision | tr '[:upper:]' '[:lower:]')"
  rm -f "$asset"

  [ "$schema" = "1" ] ||
    fail_selfhost "${SELFHOST_SERVER_IMAGE_ASSET} on ${tag} has schemaVersion ${schema:-<missing>}, which these scripts do not understand; use --image <ref> or --build-from-source."
  [ "$asset_tag" = "$version" ] ||
    fail_selfhost "${SELFHOST_SERVER_IMAGE_ASSET} on ${tag} does not match the release: \"tag\" is ${asset_tag:-<missing>}, expected ${version}"
  [ "$image" = "$(selfhost_server_image_repository)" ] ||
    fail_selfhost "${SELFHOST_SERVER_IMAGE_ASSET} on ${tag} does not match the release: \"image\" is ${image:-<missing>}, expected $(selfhost_server_image_repository)"
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] ||
    fail_selfhost "${SELFHOST_SERVER_IMAGE_ASSET} on ${tag} does not match the release: \"digest\" is ${digest:-<missing>}, expected sha256:<64 hex characters>"
  commit="$(git -C "$SELFHOST_REPO_ROOT" rev-parse "${tag}^{commit}" 2>/dev/null || true)"
  if [ -z "$commit" ] || [ "$revision" != "$commit" ]; then
    fail_selfhost "${SELFHOST_SERVER_IMAGE_ASSET} on ${tag} does not match the release: \"revision\" is ${revision:-<missing>}, expected ${commit:-the commit ${tag} points at}"
  fi

  SELFHOST_RESOLVED_SERVER_IMAGE="${image}:${asset_tag}@${digest}"
  log_selfhost "published server image for ${tag}: ${SELFHOST_RESOLVED_SERVER_IMAGE}"
}

confirm_selfhost_destructive_action() {
  local prompt="$1"
  local expected="$2"
  local answer

  printf '%s\n' "$prompt"
  printf 'Type %s to continue: ' "$expected"
  read -r answer
  [ "$answer" = "$expected" ] || fail_selfhost "confirmation did not match; aborting"
}

# Yes/no prompt. Returns 0 for yes, 1 for no. With no TTY (non-interactive) it
# returns the default without prompting. The second argument sets the default
# ("yes" or "no"; defaults to "no").
prompt_yes_no() {
  local prompt="$1"
  local default="${2:-no}"
  local hint
  local answer

  if [ "$default" = "yes" ]; then
    hint="[Y/n]"
  else
    hint="[y/N]"
  fi

  if [ ! -t 0 ]; then
    [ "$default" = "yes" ]
    return
  fi

  printf '%s %s ' "$prompt" "$hint"
  read -r answer
  answer="$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]')"
  case "$answer" in
    y | yes) return 0 ;;
    n | no) return 1 ;;
    "") [ "$default" = "yes" ] ;;
    *) return 1 ;;
  esac
}
