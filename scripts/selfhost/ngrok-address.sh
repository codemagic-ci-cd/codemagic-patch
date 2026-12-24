#!/usr/bin/env bash
# Probe the account before installation. Keep stdout limited to the address and release the
# probe's claim on exit.

set -euo pipefail

. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

domain=""
domain_given=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --domain) domain="${2:-}"; domain_given=1; shift; [ "$#" -eq 0 ] || shift ;;
    --domain=*) domain="${1#--domain=}"; domain_given=1; shift ;;
    -h | --help)
      # The header comment, however long it grows.
      awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *) fail_selfhost "unknown option: $1 (the token comes from the NGROK_AUTHTOKEN environment variable, never from an argument)" ;;
  esac
done

# A pasted address is as good as a bare domain: the scheme and a trailing
# slash are dropped, and anything else that is not a hostname is refused.
domain="${domain#https://}"
domain="${domain%/}"
if [ "$domain_given" -eq 1 ]; then
  case "$domain" in
    *.*) ;;
    *) fail_selfhost "--domain must be a domain such as patch-test.ngrok.app (got '${domain}')" ;;
  esac
  case "$domain" in
    *[!A-Za-z0-9.-]* | .* | *.)
      fail_selfhost "--domain must be a domain such as patch-test.ngrok.app (got '${domain}')" ;;
  esac
fi

require_command_selfhost docker
selfhost_ngrok_address "$domain" "--domain"
