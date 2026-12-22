import "server-only"

import { closeOrder } from "@lib/orders/payment"
import { writeClient } from "@/sanity/write-client"

const MINUTE = 60_000
const MAX_ORDERS = 100
// No order is started after this long, so the other jobs still run.
const BUDGET_MS = 8_000
// The customer's last request may still be at work when the reservation ends.
const EXPIRY_GRACE_MS = 5 * MINUTE
// Orders from before every order had an expiry.
const NO_EXPIRY_AGE_MS = 60 * MINUTE

const DUE_QUERY = `
  *[_type == "order" && !(_id in path("drafts.**"))
    && !(_id in path("versions.**")) && status == "aguardando_pagamento" && (
      payment.expiresAt < $expiredBefore ||
      (!defined(payment.expiresAt)
        && coalesce(createdAt, _createdAt) < $createdBefore)
    )
  ] | order(coalesce(createdAt, _createdAt) asc)[0...$max]._id
`

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

// Sends no email. A payment that arrives at the same time wins: closing checks
// the order's revision, and an expired order can still be paid.
export async function runExpiredOrdersJob() {
  const stopAt = Date.now() + BUDGET_MS
  const due = await writeClient.fetch<string[]>(DUE_QUERY, {
    expiredBefore: ago(EXPIRY_GRACE_MS),
    createdBefore: ago(NO_EXPIRY_AGE_MS),
    max: MAX_ORDERS,
  })

  const counts = { closed: 0, failed: 0 }
  for (const id of due) {
    if (Date.now() >= stopAt) break
    try {
      if (await closeOrder(id, "expirado")) counts.closed++
    } catch (err) {
      counts.failed++
      console.error(
        `[jobs] expired-orders: ${id} not closed (${(err as Error).name})`
      )
    }
  }
  return counts
}
