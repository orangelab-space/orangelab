#!/bin/sh
set -eu

# Env:
#   GH_BIN         installed gh binary
#   GH_CONFIG_DIR  gh config directory shared with the tool shells
#   GITHUB_TOKEN   token secret injected into this init container only

token="${GITHUB_TOKEN:-}"
[ -n "$token" ] || exit 0
# `gh auth login --with-token` refuses to store credentials while GITHUB_TOKEN
# is exported; keep the value in the shell only for the pipe.
unset GITHUB_TOKEN

# Hermes scrubs the token from tool shells, so gh authenticates from its own
# file store. Re-running also refreshes a rotated token.
if printf '%s' "$token" | "$GH_BIN" auth login --with-token; then
    "$GH_BIN" auth status || true
else
    echo "gh: login with the configured token failed; tool shells stay unauthenticated" >&2
fi
