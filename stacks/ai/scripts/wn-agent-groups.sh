#!/usr/bin/env bash
set -euo pipefail

usage() {
    cat <<EOF2
Usage: $0 [options]

List the Marmot groups marmot-agent has seen, with the core's opaque chat id for
each. Group ids are public identifiers; the chat id is the one Hermes sees in
platform routes.

Optional parameters (defaults match the AI stack):
  --namespace <ns>        Kubernetes namespace (default: hermes)
  --deployment <name>     Deployment whose pod runs the connector (default: hermes)
  --home <path>           Account home (default: /opt/data/marmot-agents/hermes)
  --container <name>      Container holding the account home (default: hermes)
  -h, --help              Show this help

Reads marmot-agent-state.json (the core writes it atomically). Use /sethome in a
White Noise chat to set Hermes's home channel; the old hex chat ids are gone.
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
    /opt/hermes/.venv/bin/python3 - "$home/marmot-agent-state.json" <<'PY'
import json
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
try:
    state = json.loads(path.read_text(encoding="utf-8"))
except FileNotFoundError:
    raise SystemExit("no marmot-agent state yet; the core writes it after the first chat")
chats = state.get("conversation", {}).get("chats", {})
if not chats:
    raise SystemExit("no Marmot groups recorded yet")
for group, chat in sorted(chats.items()):
    print(f"{group}  {chat}")
PY
