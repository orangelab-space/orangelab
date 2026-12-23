#!/usr/bin/env bash
set -euo pipefail

usage() {
    cat <<EOF2
Usage: $0 [options]

Print the npub of the application's marmot-agent connector. One account serves
the whole application; named profiles are reached through gateway.profile_routes,
not through npubs of their own.

Optional parameters (defaults match the AI stack):
  --namespace <ns>        Kubernetes namespace (default: hermes)
  --deployment <name>     Deployment whose pod runs the connector (default: hermes)
  --home <path>           Account home (default: /opt/data/marmot-agents/hermes)
  --container <name>      Container holding the account home (default: hermes)
  -h, --help              Show this help

Reads the public account record only; the signing key is never read.
EOF2
}

namespace='hermes'
deployment='hermes'
container='hermes'
home='/opt/data/marmot-agents/hermes'

while (($# > 0)); do
    case "$1" in
        --namespace) namespace="$2"; shift 2 ;;
        --deployment) deployment="$2"; shift 2 ;;
        --container) container="$2"; shift 2 ;;
        --home) home="$2"; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *)
            printf 'Unknown argument: %s\n\n' "$1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

exec_args=("deploy/$deployment")
if [[ -n $container ]]; then
    exec_args+=(-c "$container")
fi

kubectl -n "$namespace" exec -i "${exec_args[@]}" -- \
    /opt/hermes/.venv/bin/python3 - "$home" <<'PY'
import json
import pathlib
import sys

CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def polymod(values):
    generators = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    checksum = 1
    for value in values:
        top = checksum >> 25
        checksum = ((checksum & 0x1FFFFFF) << 5) ^ value
        for i in range(5):
            if (top >> i) & 1:
                checksum ^= generators[i]
    return checksum


def expand(hrp):
    return [ord(x) >> 5 for x in hrp] + [0] + [ord(x) & 31 for x in hrp]


def encode_hex(hex_key):
    data = bytes.fromhex(hex_key)
    acc = bits = 0
    words = []
    for byte in data:
        acc = (acc << 8) | byte
        bits += 8
        while bits >= 5:
            bits -= 5
            words.append((acc >> bits) & 31)
    if bits:
        words.append((acc << (5 - bits)) & 31)
    hrp = "npub"
    values = expand(hrp) + words
    checksum = polymod(values + [0] * 6) ^ 1
    words += [(checksum >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(CHARSET[w] for w in words)


home = pathlib.Path(sys.argv[1])
matches = []
for record in sorted((home / "accounts").glob("*/account.json")):
    data = json.loads(record.read_text(encoding="utf-8"))
    if data.get("local_signing") is True:
        matches.append(data.get("account_id_hex", ""))
if len(matches) != 1 or len(matches[0]) != 64:
    raise SystemExit("expected exactly one local signing account in the home")
print(encode_hex(matches[0]))
PY
