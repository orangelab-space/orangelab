# Routstrd — operating notes

Agent-facing detail for [`components/routstrd/routstrd.md`](../components/routstrd/routstrd.md).

## CLI notes

- `scripts/exec-routstr.sh` runs in the `routstrd` container. With the auth
  proxy the image bundles CLI v0.5.2 while the daemon runs v0.6.3; wallet and
  receive commands work, but newer flags or subcommands may differ.
- `balance --api-keys` prints stored provider API keys in plaintext. Never run
  it in an agent session or paste its output; use `balance` or `wallet status`.
- `receive <amount>` prints a terminal QR and invoice, then polls until paid.
  Every invocation creates a new invoice. Run it once in the background with
  output redirected to a file — not through `sed`/`head`, which block-buffers
  and hides the invoice — and clean up the polling CLI after payment.

## NWC auto-refill

- `nwc connect <pairing>` saves `nwc.connectionString` in `/data/config.json`
  and reconnects the wallet adapter. `nwc auto-refill on` persists
  `nwc.autoRefill` (`enabled`, `threshold`, `amount`, `cooldownMs`) there too.
  Neither is Pulumi config: values survive pod restarts but not a replaced
  volume.
- The loop runs in the daemon every 5 s. Before creating a mint quote it reads
  the NWC balance and requires `amount + 500` sats (fee buffer); otherwise it
  skips the refill and backs off for 10 minutes without creating an invoice. It
  uses the default mint, so one must be configured.
- NWC uses `get_balance`, `get_info` and `pay_invoice`. Reads time out after
  15 s and payments after 45 s; a timeout rebuilds the relay connection. A
  timed-out payment is not retried until its mint quote settles, preventing a
  double payment.
- Logs lines starting `[auto-refill]` in the daemon container. `nwc status`
  shows connection and auto-refill settings; `balance` shows the resulting
  Cashu balance. Auto-refill pays from the NWC wallet directly and is not
  recorded in another wallet's ledger (such as LNbits/Hermes).

## Funding and failover testing

- `wallet status` shows Cashu mint balances; `balance` includes provider API-key
  balances as well. Requests are checked against accepted mint balance and
  return 402 `insufficient_balance` with `required`/`available` when short.
- Required sats scale with the request (model and `max_tokens`), so a tiny
  request can succeed with 1 sat. Use a large `max_tokens` (e.g. `16384`) to
  exercise the 402 path with a small balance.
- With `agentgateway:retryStatusCodes=402` and a failover virtual model
  (`default`: routstrd priority 0, opencode priority 1), a 402 marks routstrd
  unhealthy and evicts it for 30s (`consecutiveFailures: 1`; repeated failures
  back off multiplicatively). The failing request itself can still return 402;
  subsequent requests use the OpenCode fallback.
- Eviction state is in gateway memory. After topping up, verify the credit in
  `wallet status`, wait out the eviction TTL, then send a `default` request.
- Confirm routing in the gateway logs using `agw.ai.original_model=default`:
  `endpoint=routstrd.routstrd:8008` (`deepseek-v4.1-flash-1214`) is routstrd,
  `endpoint=opencode.ai:443` (`deepseek-v4.1-flash`) is fallback.
