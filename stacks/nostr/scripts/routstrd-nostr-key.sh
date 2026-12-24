#!/usr/bin/env bash
#
# Print the Nostr identity secret key (nsec) from the running routstrd pod.
# Read-only: reads /data/config.json and extracts its nsec.
#
set -euo pipefail

namespace=routstrd
deployment=routstrd
container=routstrd
config_path=/data/config.json

usage() {
    cat <<EOF
Usage:
  $0          Show this help
  $0 --show   Print the Nostr identity secret key (nsec)

Reads /data/config.json from the running routstrd pod and prints its nsec.
Keep the output secret; anyone with it controls the identity.
EOF
}

if (($# == 0)) || [[ ${1:-} == -h || ${1:-} == --help ]]; then
    usage
    exit 0
fi

if [[ $1 != --show ]] || (($# > 1)); then
    usage >&2
    exit 2
fi

if ! command -v kubectl >/dev/null 2>&1; then
    printf 'kubectl not found in PATH.\n' >&2
    exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
    printf 'jq not found in PATH.\n' >&2
    exit 1
fi

config=$(
    kubectl -n "$namespace" exec "deploy/$deployment" -c "$container" -- \
        cat "$config_path"
) || {
    printf 'Cannot read %s from deploy/%s in namespace %s. Is routstrd running?\n' \
        "$config_path" "$deployment" "$namespace" >&2
    exit 1
}

nsec=$(jq -r '.nsec // empty' <<<"$config")
if [[ -z "$nsec" ]]; then
    printf 'No nsec found in %s\n' "$config_path" >&2
    exit 1
fi

printf '%s\n' "$nsec"
