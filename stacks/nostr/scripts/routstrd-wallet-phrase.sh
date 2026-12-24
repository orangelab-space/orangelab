#!/usr/bin/env bash
#
# Print the Cashu wallet recovery phrase from the running routstrd pod.
# Read-only: reads /data/wallet/config.json and extracts its mnemonic.
#
set -euo pipefail

namespace=routstrd
deployment=routstrd
container=routstrd
config_path=/data/wallet/config.json

usage() {
    cat <<EOF
Usage:
  $0          Show this help
  $0 --show   Print the Cashu wallet recovery phrase (mnemonic)

Reads /data/wallet/config.json from the running routstrd pod and prints its
mnemonic. Keep the output secret; anyone with it controls the wallet.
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

phrase=$(jq -r '.mnemonic // empty' <<<"$config")
if [[ -z "$phrase" ]]; then
    printf 'No mnemonic found in %s (is the wallet encrypted?)\n' "$config_path" >&2
    exit 1
fi

printf '%s\n' "$phrase"
