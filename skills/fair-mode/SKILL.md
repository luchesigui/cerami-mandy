---
name: fair-mode
description: Use when Amanda needs to control storefront fair mode.
---

# Fair mode

## Prerequisites
Set `CERAMI_FAIR_MODE_URL=https://www.ceramimandy.com.br` and `CERAMI_FAIR_MODE_SECRET=<secret>`. Both come from the agent's own secret store or environment. `CERAMI_FAIR_MODE_SECRET` must equal `FAIR_MODE_SECRET` in the Vercel project. The secret value never goes in this repository, in a reply or in a log. If the variable is missing, stop and ask the shop owner for it.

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