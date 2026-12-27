#!/usr/bin/env bash
set -euo pipefail

#
# Pocket ID client settings for the OpenThread Border Router web UI.
# Run from the iot stack directory (stacks/iot).
#
app_name=openthread
client_name="OpenThread"
# The route exists only once this client is configured, so build its URL from config.
hostname=$(pulumi config get "${app_name}:hostname")
domain=$(pulumi --cwd "$(git rev-parse --show-toplevel)" config get orangelab:customDomain)
launch_url="https://${hostname}.${domain}"
launch_url="${launch_url%/}"
callback_urls=("$launch_url/oidc/callback")
logout_callback_urls=("$launch_url/oidc/callback")
pkce_enabled=false

# Pocket ID groups allowed to sign in; unset = unrestricted.
allowed_groups=$(pulumi config get "${app_name}:auth/allowedGroups" 2>/dev/null || true)

#
# Shared invocation - identical in every app wrapper.
#
exec "$(git rev-parse --show-toplevel)/scripts/pocket-client.sh" \
    --app-name "$app_name" \
    --client-name "$client_name" \
    --launch-url "$launch_url" \
    --callback-urls "${callback_urls[*]}" \
    --logout-callback-urls "${logout_callback_urls[*]}" \
    --pkce-enabled "$pkce_enabled" \
    --restrict-access "$allowed_groups"
