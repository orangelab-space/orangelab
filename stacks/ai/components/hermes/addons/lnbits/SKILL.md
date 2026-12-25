---
name: lnbits-wallet
description: 'Use when checking or topping up the agent wallet, creating a receive invoice, or paying a bolt11 invoice (e.g. routstrd).'
version: 1.0.0
---

# LNbits wallet

Your wallet and its API credentials are available as `LNBITS_URL`,
`LNBITS_INVOICE_KEY` and `LNBITS_ADMIN_KEY`. Never print or expose the keys.

- Use the invoice key for balance, history and receive invoices.
- Use the admin key only to pay invoices.
- Amounts are sats. Check the balance before paying, and check payment status
  before retrying an ambiguous payment.

```sh
# Balance (msat)
curl -fsS -H "X-Api-Key: $LNBITS_INVOICE_KEY" "$LNBITS_URL/api/v1/wallet"

# Create a receive invoice
curl -fsS -X POST -H "X-Api-Key: $LNBITS_INVOICE_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"out":false,"amount":1000,"memo":"reason"}' \
  "$LNBITS_URL/api/v1/payments"

# Pay a bolt11 invoice
curl -fsS -X POST -H "X-Api-Key: $LNBITS_ADMIN_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"out":true,"payment_request":"lnbc...","memo":"reason"}' \
  "$LNBITS_URL/api/v1/payments"

# Payment status
curl -fsS -H "X-Api-Key: $LNBITS_INVOICE_KEY" \
  "$LNBITS_URL/api/v1/payments/<payment_hash>"
```
