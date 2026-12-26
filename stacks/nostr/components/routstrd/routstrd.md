# Routstrd

|                   |                                                                   |
| ----------------- | ----------------------------------------------------------------- |
| Homepage          | https://routstr.com/                                              |
| Source code       | https://github.com/Routstr/routstrd                               |
| Releases          | https://github.com/Routstr/routstrd/releases                      |
| Documentation     | https://github.com/Routstr/routstrd/blob/main/SKILL.md            |
| Configuration     | https://github.com/Routstr/routstrd/blob/main/src/utils/config.ts |
| Operational notes | [spec/routstrd.md](../../spec/routstrd.md)                        |
| Endpoints         | `https://routstrd.<domain>/`                                      |

OpenAI-compatible AI routing daemon for the [Routstr](https://routstr.com/) network. Discovers inference providers over Nostr, verifies Enclava TEE attestations, and pays per request from an in-process Cashu wallet.

- **Private by default** — `routstrd` has no HTTP authentication; `routstrd:network/public` is rejected unless `routstrd:auth` enables the auth proxy sidecar.
- **In-cluster API** — reachable at `http://routstrd.routstrd:8008/v1` from other stacks (e.g. Open WebUI, Hermes, Agentgateway) or via its private tailnet URL.

## Installation

```sh
cd stacks/nostr
pulumi config set routstrd:enabled true
# (Optional) Enclava TEE routing policy: off | auto | required
pulumi config set routstrd:teeMode auto
pulumi up
```

## Post-Installation

Run routstrd CLI commands inside the pod with `./scripts/exec-routstr.sh`:

```sh
./scripts/exec-routstr.sh wallet status   # wallet state, active/default mint, recovery
./scripts/exec-routstr.sh balance         # wallet balance and provider API-key balances
./scripts/exec-routstr.sh models          # curated models; add --all for the full catalog
```

`receive <amount>` prints a terminal QR and invoice, then waits until paid; each
invocation creates a new invoice. `balance --api-keys` prints stored provider API
keys in plaintext — run it only in your own terminal. See
[routstrd operating notes](../../spec/routstrd.md) for the funding and failover
test runbook.

### 1. Fund the Cashu wallet

Recommended: let an NWC wallet (for example Alby Hub) refill the Cashu wallet
automatically when its balance drops below a threshold. Create a Connect App/NWC
connection with `pay_invoice`, `get_balance` and `get_info`, then from
`stacks/nostr`:

```sh
./scripts/exec-routstr.sh nwc connect '<nostr+walletconnect://...>'
# Threshold/amount in sats, cooldown in seconds
./scripts/exec-routstr.sh nwc auto-refill on --threshold 1000 --amount 2000 --cooldown 300
./scripts/exec-routstr.sh nwc status
```

The funding wallet needs at least `amount` plus a 500-sat fee buffer. NWC
settings live in `/data/config.json` on the `routstrd` volume, not Pulumi config;
re-run the commands if the volume is replaced.

Manual funding remains available:

```sh
# Receive a Cashu token
./scripts/exec-routstr.sh receive '<cashu-token>'

# Or create a Lightning invoice (e.g. 2100 sats) and pay it
./scripts/exec-routstr.sh receive 2100
```

Check the wallet state and balances at any time:

```sh
./scripts/exec-routstr.sh wallet status   # state, active/default mint, recovery
./scripts/exec-routstr.sh balance         # wallet and API-key balances
```

### 2. Inspect models and TEE providers

```sh
# List curated models (add --all for the full advertised catalog)
./scripts/exec-routstr.sh models

# List discovered providers and their TEE attestation status
./scripts/exec-routstr.sh providers list

# Check active TEE mode
./scripts/exec-routstr.sh providers tee
```

### 3. Connect a client

#### Agentgateway (recommended)

- Endpoint: `https://ai.<domain>/v1`
- Models: `default`, `reviewer` (routed to routstrd), or `routstrd/deepseek-v4.1-flash-1214`
- Auth: virtual key from `agentgateway:clients`
- See [agentgateway](../../../ai/components/agentgateway/agentgateway.md)

```sh
key=$(pulumi -C stacks/ai stack output --show-secrets --json | jq -r '.apps.agentgateway.apiKeys.opencode')
curl https://ai.<domain>/v1/chat/completions \
  -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
  -d '{"model":"reviewer","messages":[{"role":"user","content":"Reply with OK"}]}'
```

#### Direct

- Endpoint: `https://routstrd.<domain>/v1` (or `http://routstrd.routstrd:8008/v1` in-cluster)
- Auth: none when `routstrd:auth` is unset; with the auth proxy, use a client `sk-...` key as Bearer / `x-api-key`
- Bypasses agentgateway routing, fallback, and virtual keys

```sh
curl https://routstrd.<domain>/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4.1-flash-1214","messages":[{"role":"user","content":"Reply with OK"}]}'
```

## Configuration

### Auth proxy

Public exposure requires the `routstrd-auth` sidecar:

```sh
pulumi config set routstrd:auth nostr
pulumi config set --path 'routstrd:auth/allowedAdmins[0]' npub1...
pulumi config set routstrd:network/public true
pulumi up
```

- `auth: nostr` runs `routstrd-auth` in the pod sharing `/data` and authenticates operators by Nostr identity (NIP-98); the daemon listens on `127.0.0.1:8009`, the proxy on port `8008`.
- `auth/allowedAdmins` (YAML list of npubs/hex) grants admin role and wallet operations; the daemon's own npub is always seeded as admin for the pod CLI.
- Inference clients need an API key (`Bearer sk-...` or `x-api-key`); management endpoints use NIP-98 from registered npubs.
- Unset `auth` = no proxy; `network/public` is rejected and inference has no auth.
- `routstrd:auth/image` defaults to the Cloudron-packaged `routstrd-auth` v0.2.3 image.

After enabling auth, create a client key for agentgateway and store it:

```sh
./scripts/exec-routstr.sh clients add -n agentgateway
pulumi -C stacks/ai config set --secret agentgateway:routstrd/apiKey '<sk-key>'
```

### Default Cashu mint

The wallet uses `https://mint.minibits.cash/Bitcoin` as its default mint and also
trusts `https://mint.cubabitcoin.org` out of the box; receiving a Cashu token
auto-trusts its HTTPS mint. The default is wallet state, not Pulumi config —
change it with the CLI:

```sh
./scripts/exec-routstr.sh wallet mints set-default https://mint.cubabitcoin.org
```

The default applies to new Lightning invoices and wallet operations
(`--mint-url` overrides it per command). Changing it or receiving a token at
another mint does not remove existing mints, and existing balances stay where
they are.

### Enclava TEE routing

```sh
# off | auto | required
pulumi config set routstrd:teeMode required
pulumi up
```

- `off` — no TEE restriction or appraisal.
- `auto` — verifies TEE attestation when a provider advertises an enclave; unattested nodes remain routable.
- `required` — fail-closed; every request must pass live Enclava TEE verification.

### Version

```sh
pulumi config set routstrd:version 0.6.3
pulumi up
```

## Backup

The `/data` Longhorn volume is the only complete copy of the wallet: it holds the Cashu tokens and seed phrase (`/data/wallet`), the Nostr identity (`nsec` in `/data/config.json`), and balances held with providers (`/data/routstr.db`).

### Volume backup

`routstrd:storage/backupEnabled` is `true` by default, which adds the volume to the global Longhorn backup job. That job and its target must exist (`longhorn:backupEnabled` in the core stack); without them `pulumi up` still succeeds but nothing is backed up. See [Backup and Restore](/docs/backup.md) for setup and restoring with `routstrd:fromVolume`.

Backups contain the seed phrase and keys in plain text, so restrict access to the backup target.

Setting `routstrd:enabled` to `false` deletes a dynamically created volume and everything on it. To stop the app and keep the volume, use `routstrd:storageOnly`:

```sh
pulumi config set routstrd:storageOnly true
pulumi up
```

### Seed phrase

The wallet generates a 12-word seed phrase on first start. Write it down on paper before adding funds. From `stacks/nostr`, this prints only the phrase, in your terminal and not in the pod logs:

```sh
./scripts/routstrd-wallet-phrase.sh --show
```

The phrase is a fallback if the volume and its backups are lost. `routstrd` has no command to restore from it; use another Cashu wallet that supports seed restore ([NUT-13](https://github.com/cashubtc/nuts/blob/main/13.md)) and add every mint this wallet used. Stop `routstrd` first, since two wallets must not use the same phrase at once.

The phrase does not recover the Nostr identity or balances held with providers. Print the `nsec` separately if you need it:

```sh
./scripts/routstrd-nostr-key.sh --show
```
