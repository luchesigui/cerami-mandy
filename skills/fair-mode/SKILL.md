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
```

## Conversation flow

1. When Amanda is going to a fair, call `on` and verify with `status`. Keep the returned `fairId` for this fair. Report every open reservation by title, order number and expiration. Offer only the quantity shown in `fairStock`. An already issued online payment can still arrive.
2. When Amanda says the fair ended, call `status` again. If the fair ID changed, stop and confirm the session. List the pieces by title. Ask which sold and how many units of each, including blind boxes. Include only confirmed sales.
3. Send the following JSON to the same endpoint with the same headers. Replace the example values with the current fair ID and one entry per product sold. Quantities must be positive whole numbers. Use an empty `soldItems` array only when no units sold.

```json
{"action":"off","fairId":"CURRENT_FAIR_ID","soldItems":[{"productId":"PRODUCT_ID","quantity":2}]}
```

4. If the endpoint returns a conflict, refresh `status` and report the affected pieces, available units and order numbers. Reconcile with Amanda before submitting the full corrected list. Do not omit a conflicting sale just to force the fair closed.
5. Verify `active` is false, then report units deducted (`soldMarked`), emails sent (`emailed`), failures (`failed` or `notificationsFailed`) and interests still waiting (`pending`). If `alreadyClosed` is true, no units were deducted by this call. Check stock before claiming a sale was recorded.
6. Retry pending or failed notifications only after verifying the same fair is still closed. Use the original `fairId` and an empty `soldItems` list. The older `soldProductIds` format counts one unit per distinct ID and must never be mixed with `soldItems`.

## Failures
Treat HTTP errors, invalid JSON, and nonzero curl exit as failure; do not claim a state change. Check configuration without revealing the secret, retry only after resolving the cause, and verify successful changes with `status`.
