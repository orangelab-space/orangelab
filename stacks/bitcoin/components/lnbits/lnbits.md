# LNbits

|               |                                                         |
| ------------- | ------------------------------------------------------- |
| Homepage      | https://lnbits.com/                                     |
| Source code   | https://github.com/lnbits/lnbits                        |
| Releases      | https://github.com/lnbits/lnbits/releases               |
| Documentation | https://docs.lnbits.org/                                |
| Configuration | https://github.com/lnbits/lnbits/blob/main/.env.example |
| Docker Image  | https://hub.docker.com/r/lnbits/lnbits                  |
| Dockerfile    | https://github.com/lnbits/lnbits/blob/main/Dockerfile   |
| Endpoints     | `https://<app>.<domain>/`                               |

LNbits is a multi-user Lightning accounts and payments platform. It provides
isolated sub-wallets with their own API keys and an extension framework
(LNURLp lightning addresses, tip jars, paywalls, point-of-sale, and more).

LNbits does not run a Lightning node. It starts with the built-in VoidWallet
funding source, so invoices are simulated until a real funding source is
configured. Data (SQLite database and extensions) is kept on the `lnbits`
Longhorn volume mounted at `/app/data`.

## Installation

```sh
cd stacks/bitcoin
pulumi config set lnbits:enabled true
pulumi config set lnbits:hostname wallet # endpoint and Lightning Address domain
pulumi config set lnbits:superuser/username admin
pulumi config set --secret lnbits:superuser/password '<strong-password>'
# Optional: allow /register and first Pocket ID login account creation
pulumi config set lnbits:allowNewAccounts true
pulumi up
```

An init step runs database migrations and creates the local superuser if it is
missing, from `lnbits:superuser/username` and secret
`lnbits:superuser/password`. `lnbits:superuser/id` (32 hex chars) is the
superuser account ID; it is generated when unset, or set it explicitly to adopt
an existing account. This sets `SUPER_USER` directly instead of relying on the
Admin UI first-run prompt described in the LNbits
[Super User guide](https://docs.lnbits.com/guide/core/super-user).

`lnbits:adminUi` defaults to `true` and shows the Admin dashboard; its editable
settings are stored in the LNbits database. Leave it enabled; set it to `false`
only for a public deployment that should use environment-authoritative config.
With `false`, the admin dashboard pages are disabled, while the normal user GUI
(wallets, payments, extensions, account) remains.

`lnbits:allowNewAccounts` controls both username/password registration and
creation of LNbits accounts on first Pocket ID sign-in. It is `false` by default;
set it to `true` and run `pulumi up`.

`lnbits:allowCustomLightningAddresses` defaults to `false`: wallet Lightning
Addresses are generated and read-only, but a superuser can still assign one from
the Users page. Set it to `true` and run `pulumi up` to let wallet owners edit
their address in wallet settings. The Lightning Address domain is
`lnbits:hostname` (default `lnbits`), so `<name>@<hostname>.<domain>` follows the
endpoint.

Until a funding source is configured, LNbits uses VoidWallet and shows its
"funding source unavailable" banner; payments stay disabled.

For a persistent production instance, create a static volume named `lnbits` and
attach it, so data survives disable/enable cycles:

```sh
pulumi config set lnbits:fromVolume lnbits
```

## Single sign-on (Pocket ID)

LNbits supports native OIDC. Deploy once so the endpoint exists, then from
`stacks/bitcoin`:

```sh
pulumi config set lnbits:auth/allowedGroups admin,lnbits-users
./components/lnbits/pocket-lnbits.sh
# apply the clientId/clientSecret commands printed by the script, then:
pulumi config set lnbits:auth pocket
pulumi up
```

LNbits v1.7.1 omits the OAuth `state` when starting generic OIDC login, which
Pocket ID rejects; the component mounts a patched `oidc.py` to send a state
value and sets `OIDC_CLIENT_CUSTOM_ICON` because the bundled default icon path
is broken.

The callback URL registered with Pocket ID is
`https://<app>.<domain>/api/v1/auth/oidc/token`. The groups in `allowedGroups`
must already exist in Pocket ID (see
[Pocket groups](../../../../components/security/pocket/pocket.md#groups-and-access-control)).
Username/password login stays enabled for the local superuser. New Pocket ID
users get an LNbits account on first sign-in only when
`lnbits:allowNewAccounts` is `true` (otherwise create accounts as superuser).

## Configuration

```sh
# (Optional)
pulumi config set lnbits:image lnbits/lnbits:<version>
pulumi config set lnbits:storageSize 1Gi

# (Optional) Keep AUTH_SECRET_KEY stable across restores and redeploys
pulumi config set --secret lnbits:AUTH_SECRET_KEY <openssl rand -hex 32>
```

## Funding source

LNbits starts with `VoidWallet`, which accepts API calls but processes no real
payments. To fund through Alby Hub, create a Connect App/NWC connection in Alby
Hub (scopes: `pay_invoice`, `make_invoice`, `lookup_invoice`,
`list_transactions`, `get_balance`, `get_info`) and set its pairing URL:

```sh
pulumi config set --secret lnbits:nwc/pairingUrl '<nostr+walletconnect://...>'
pulumi up
```

When `lnbits:nwc/pairingUrl` is set, the component selects `NWCWallet`; unset it
to return to `VoidWallet`. This follows the LNbits
[funding-source convention](https://docs.lnbits.com/guide/wallets/)
(`LNBITS_BACKEND_WALLET_CLASS` plus the backend's variables), but the component
only wires NWC and VoidWallet today. Other LNbits backends (Strike, LND, CLN,
etc.) need their backend class and credentials added to the component; changing
the funding source only in the Admin UI is overwritten by the component-managed
settings on restart. Switching backends also requires the new backend to cover
the existing LNbits wallet balances.

With `lnbits:adminUi: false`, the admin dashboard pages are unavailable; manage
extensions with `lnbits-cli extensions …` and settings through Pulumi config.
With the Admin UI enabled, other editable settings live in the LNbits database;
the component-managed base URL, OIDC, funding source, and account settings are
re-synced from Pulumi config on each start.
