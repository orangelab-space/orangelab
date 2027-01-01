#!/usr/bin/env bash
#
# Link Pulumi.<stack>.yaml files from a separate repository into this one.
#
# Run from the repository root. See docs/config-repo.md.

set -euo pipefail

usage() {
    cat <<EOF
Usage: $0 [options]

Link the stack config files of a separate repository into the folders where
Pulumi reads them. Safe to re-run; existing files are never overwritten.

Options:
  --config-repo <path>  clone of the config repository (default: $config_repo)
  --adopt               move stack config files that are not links yet into the
                        config repository, then link them
  -h, --help            Show this help

Layout of the config repository:
  core/Pulumi.<stack>.yaml      linked into the repository root
  <module>/Pulumi.<stack>.yaml  linked into stacks/<module>/
EOF
}

config_repo='../orangelab-config'
adopt=false

#
# Parameter parsing
#
while (($# > 0)); do
    case "$1" in
        --config-repo)
            if [[ $# -lt 2 || "$2" == -* ]]; then
                printf 'Missing value for %s\n\n' "$1" >&2
                usage >&2
                exit 2
            fi
            config_repo="$2"
            shift 2
            ;;
        --adopt)
            adopt=true
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            printf 'Unknown parameter: %s\n\n' "$1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

#
# Validation
#
if [[ ! -f Pulumi.yaml || ! -d stacks ]]; then
    printf 'Run this script from the orangelab repository root.\n' >&2
    exit 1
fi
if [[ ! -d "$config_repo" ]]; then
    printf 'Config repository not found: %s\n' "$config_repo" >&2
    exit 1
fi

shopt -s nullglob
failed=0

#
# Adopt existing files
#
if [[ "$adopt" == true ]]; then
    for file in Pulumi.*.yaml stacks/*/Pulumi.*.yaml; do
        [[ -L "$file" ]] && continue
        folder=core
        [[ "$file" == stacks/* ]] && folder="$(basename "$(dirname "$file")")"
        target="$config_repo/$folder/$(basename "$file")"
        if [[ -e "$target" ]]; then
            printf 'CONFLICT %s: already in the config repository, compare the two\n' "$file" >&2
            failed=1
            continue
        fi
        mkdir -p "$config_repo/$folder"
        mv -n "$file" "$target"
        printf 'moved    %s -> %s\n' "$file" "$target"
    done
fi

#
# Link
#
for source in "$config_repo"/*/Pulumi.*.yaml; do
    folder="$(basename "$(dirname "$source")")"
    target_dir="stacks/$folder"
    [[ "$folder" == core ]] && target_dir=.
    link="$target_dir/$(basename "$source")"
    if [[ ! -f "$target_dir/Pulumi.yaml" ]]; then
        printf 'SKIPPED  %s: there is no %s stack here\n' "$source" "$folder" >&2
        failed=1
    elif [[ -L "$link" || ! -e "$link" ]]; then
        ln -sfnr "$source" "$link"
        printf 'linked   %s\n' "$link"
    elif [[ "$adopt" == false ]]; then
        printf 'CONFLICT %s: a file is in the way, compare it or use --adopt\n' "$link" >&2
        failed=1
    fi
done

exit "$failed"
