#!/usr/bin/env bash
#
# Run a routstrd CLI command inside the running routstrd pod.
#
set -euo pipefail

namespace=routstrd
deployment=routstrd
container=routstrd

usage() {
    cat <<EOF
Usage: $0 <routstrd args...>

Run the routstrd CLI in deploy/$deployment (namespace $namespace).

Examples:
  $0 wallet status
  $0 balance
  $0 receive 2100
EOF
}

if [[ ${1:-} == -h || ${1:-} == --help ]]; then
    usage
    exit 0
fi

if (($# == 0)); then
    usage >&2
    exit 2
fi

if ! command -v kubectl >/dev/null 2>&1; then
    printf 'kubectl not found in PATH.\n' >&2
    exit 1
fi

kubectl_args=(-n "$namespace" exec "deploy/$deployment" -c "$container")
if [[ -t 0 && -t 1 ]]; then
    kubectl_args+=(-it)
fi

exec kubectl "${kubectl_args[@]}" -- sh -c '
    if [ -x /usr/local/bin/routstrd ]; then
        exec /usr/local/bin/routstrd "$@"
    fi
    exec /data/bin/routstrd "$@"
' sh "$@"
