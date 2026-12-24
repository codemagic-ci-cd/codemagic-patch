#!/usr/bin/env bash

LOCAL_EVAL_LOG_PREFIX="${LOCAL_EVAL_LOG_PREFIX:-local-eval}"

log() { printf '[%s] %s\n' "${LOCAL_EVAL_LOG_PREFIX}" "$*" >&2; }
fail() { printf '[%s] FAIL: %s\n' "${LOCAL_EVAL_LOG_PREFIX}" "$*" >&2; exit 1; }

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "missing required command: $1"
}
