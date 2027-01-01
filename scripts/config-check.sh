#!/usr/bin/env bash
#
# Check that the stack config files are safe to commit to a private repository.
#
# Run from the repository root, logged in to the Pulumi backend. Prints setting
# names only, never values. See docs/config-repo.md.

set -euo pipefail

if [[ ! -f Pulumi.yaml || ! -d stacks ]]; then
    printf 'Run this script from the orangelab repository root.\n' >&2
    exit 1
fi

# Prints "<line>: <key>" for settings that look like a secret but are not encrypted.
list_plaintext() {
    awk '
        match($0, /^[ -]*[^ ]+: +[^ ]/) {
            key = $0
            sub(/^[ -]*/, "", key)
            sub(/: .*/, "", key)
            if (key ~ /^(secure|secretsprovider|encryptedkey|encryptionsalt)$/) next
            if (tolower(key) ~ /passw|passphrase|token|secret|credential|pairingurl|key$|:config$/ ||
                $0 ~ /:\/\/[^\/ ]*:[^\/ ]*@/)
                printf "%d: %s\n", NR, key
        }
    ' "$1"
}

# Succeeds when the secrets cannot be decrypted with an empty passphrase.
rejects_empty_passphrase() {
    local output
    output="$(cd "$1" && env -u PULUMI_CONFIG_PASSPHRASE_FILE PULUMI_CONFIG_PASSPHRASE='' \
        pulumi config --stack "$2" --show-secrets --non-interactive 2>&1 >/dev/null)" || true
    [[ "$output" == *'incorrect passphrase'* ]]
}

shopt -s nullglob
failed=0
count=0
for file in Pulumi.*.yaml stacks/*/Pulumi.*.yaml; do
    count=$((count + 1))
    plaintext="$(list_plaintext "$file")"
    if [[ -n "$plaintext" ]]; then
        printf 'REVIEW %s: not encrypted\n' "$file"
        printf '%s\n' "$plaintext" | sed 's/^/    line /'
        failed=1
    fi

    # Only the passphrase provider has a salt, and only encrypted values test it.
    grep -q '^encryptionsalt:' "$file" || continue
    grep -q 'secure:' "$file" || continue
    stack="$(basename "$file" .yaml)"
    if ! rejects_empty_passphrase "$(dirname "$file")" "${stack#Pulumi.}"; then
        printf 'REVIEW %s: the passphrase is empty, or Pulumi could not check it\n' "$file"
        failed=1
    fi
done

if ((count == 0)); then
    printf 'No stack config files found.\n' >&2
    exit 1
fi
((failed)) || printf 'Checked %d files, nothing to review.\n' "$count"
exit "$failed"
