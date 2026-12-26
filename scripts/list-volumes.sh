#!/usr/bin/env bash
# Lists every volume of the enabled apps as static (fromVolume) or dynamic.
# Usage: ./scripts/list-volumes.sh [stack-dir...]
#   ./scripts/list-volumes.sh              current directory
#   ./scripts/list-volumes.sh . stacks/*/  all stacks, from the repository root

set -euo pipefail

# Every Longhorn volume has a storageSize, set in the stack or in Pulumi.yaml.
# Prints "static <volume> <longhorn-volume>" or "dynamic <volume>" lines.
list_volumes() {
  jq -r '
    map_values(.value // "") as $c
    | $c | keys[]
    | select(endswith(":enabled") and $c[.] == "true")
    | rtrimstr(":enabled") as $app
    # Media apps can point at a shared volume defined by a profile
    | ($c["\($app):media"] // "") as $profile
    | (
        ($c | keys[]
          | select(startswith("\($app):") and endswith("storageSize"))
          | ltrimstr("\($app):") | rtrimstr("storageSize")
          | select($c["\($app):\(.)enabled"] != "false")
          | select(($c["\($app):\(.)hostPath"] // "") == "")
          | {name: ($app + "/" + . | rtrimstr("/")),
             from: ($c["\($app):\(.)fromVolume"] // ""), prefix: .}
          # debug only mounts a volume when fromVolume is set
          | select($app != "debug" or .from != "")
          | select(.prefix != "media/" or .from != "" or $profile == "")),
        (select($profile != ""
            and ($c["\($app):media/fromVolume"] // "") == ""
            and ($c["\($app):media/hostPath"] // "") == "")
          | {name: "\($app)/media", from: ($c["\($profile):fromVolume"] // "")}
          | select(.from != ""))
      )
    | if .from == "" then "dynamic \(.name)" else "static \(.name) \(.from)" end
  ' | sort -u
}

[ $# -gt 0 ] || set -- .

status=0
for dir in "$@"; do
  [ $# -eq 1 ] || echo "=== $dir"
  if ! config=$(pulumi config --json --cwd "$dir"); then
    echo "Error: cannot read Pulumi config in $dir. Is a stack selected there?" >&2
    status=1
    continue
  fi
  volumes=$(list_volumes <<< "$config")
  echo "Static volumes (fromVolume):"
  awk '$1 == "static" { print "  " $2 " <- " $3 }' <<< "$volumes"
  echo "Dynamic volumes (data is deleted with the app):"
  awk '$1 == "dynamic" { print "  " $2 }' <<< "$volumes"
  echo
done
exit $status
