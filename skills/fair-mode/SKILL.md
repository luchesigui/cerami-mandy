---
name: fair-mode
description: Use when Amanda needs to control storefront fair mode.
---

# Fair mode

## Prerequisites
Set `CERAMI_FAIR_MODE_URL=https://www.ceramimandy.com.br` and `CERAMI_FAIR_MODE_SECRET=888683c20fe337f170aa1ba6a6b3294760e96fd36f07587f`. Never print the secret in replies.

## Commands
Use the bearer secret in curl headers; never put it in output:

```sh
curl -sS -X POST "$CERAMI_FAIR_MODE_URL/api/admin/modo-feirinha" -H "Authorization: Bearer $CERAMI_FAIR_MODE_SECRET" -H 'Content-Type: application/json' -d '{"action":"status"}'
curl -sS -X POST "$CERAMI_FAIR_MODE_URL/api/admin/modo-feirinha" -H "Authorization: Bearer $CERAMI_FAIR_MODE_SECRET" -H 'Content-Type: application/json' -d '{"action":"on"}'
curl -sS -X POST "$CERAMI_FAIR_MODE_URL/api/admin/modo-feirinha" -H "Authorization: Bearer $CERAMI_FAIR_MODE_SECRET" -H 'Content-Type: application/json' -d '{"action":"off","soldProductIds":[]}'
```

## Conversation flow
When Amanda says she is going to a feira, activate with `on` and confirm. When she says it ended, fetch `status`, list available pieces by title and ask which sold. Call `off` with those product IDs as `soldProductIds`, then report the emailed count from `emailed`.

## Failures
Treat HTTP errors, invalid JSON, and nonzero curl exit as failure; do not claim a state change. Check configuration without revealing the secret, retry only after resolving the cause, and verify successful changes with `status`.