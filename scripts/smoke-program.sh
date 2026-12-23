#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Joystery Ltd
# Runs a built beepy program as the release smoke test does: version, help, a dry run without a key or network, a usage error,
# a .env file in the working folder that must be ignored, and `beepy mcp` with messages sent the moment it starts (needs Node.js).
# Usage: scripts/smoke-program.sh <path to beepy> <expected version> [runner, e.g. "arch -x86_64"]
set -eu

program="$1"
expected="$2"
runner="${3:-}"
scripts="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d 2>/dev/null || mktemp -d -t beepy-smoke)"
trap 'rm -rf "$work"' EXIT
cd "$work"
# Nothing on stdin: `send` reads a message body from stdin when something is piped in.
exec </dev/null
printf 'BEEPY_API_URL=https://example.invalid\n' > .env
export BEEPY_CONFIG_DIR="$work" BEEPY_NO_UPDATE_CHECK=1 NO_COLOR=1
unset BEEPY_API_KEY BEEPY_API_URL

failed=0
pass() { echo "ok   $1"; }
fail() {
  echo "FAIL $1"
  failed=1
}

# shellcheck disable=SC2086 # $runner is empty or a command with its arguments
if version="$($runner "$program" --version)" && [ "$version" = "$expected" ]; then
  pass "--version prints $expected"
else
  fail "--version prints $expected (got ${version:-nothing})"
fi

# shellcheck disable=SC2086
if $runner "$program" --help | grep -q "send"; then pass "--help lists the commands"; else fail "--help lists the commands"; fi

# shellcheck disable=SC2086
request="$($runner "$program" send Smoke --channel deploys --dry-run --json || true)"
case "$request" in
  *'"dry_run":true'*'"url":"https://api.beepy.io/v1/posts"'*) pass "send --dry-run --json, no key, no network, .env ignored" ;;
  *) fail "send --dry-run --json, no key, no network, .env ignored: $request" ;;
esac

code=0
# shellcheck disable=SC2086
$runner "$program" send --dry-run >/dev/null 2>&1 || code=$?
if [ "$code" = 64 ]; then pass "a usage error exits 64"; else fail "a usage error exits 64 (got $code)"; fi

# shellcheck disable=SC2086
node "$scripts/smoke-mcp.ts" $runner "$program" || failed=1

exit "$failed"
