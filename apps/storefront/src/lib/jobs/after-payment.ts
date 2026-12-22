import "server-only"

import { finishPaidOrder } from "@lib/orders/after-payment"
import { writeClient } from "@/sanity/write-client"

const MAX_ORDERS = 20
// No order is started after this long, so the other jobs still run.
const BUDGET_MS = 12_000

const DUE_QUERY = `
  *[_type == "order" && !(_id in path("drafts.**"))
    && afterPayment == "pendente" && payment.paidAt < $before
  ] | order(payment.paidAt desc)[0...$max]._id
`

export async function runAfterPaymentJob() {
  const stopAt = Date.now() + BUDGET_MS
  // The request that took the payment may still be at work on newer ones.
  const due = await writeClient.fetch<string[]>(DUE_QUERY, {
    before: new Date(Date.now() - 5 * 60_000).toISOString(),
    max: MAX_ORDERS,
  })

  const counts = { done: 0, waiting: 0 }
  for (const id of due) {
    if (Date.now() >= stopAt) break
    await finishPaidOrder(id, "job")
    const state = await writeClient.fetch<string | null>(
      `*[_id == $id][0].afterPayment`,
      { id }
    )
    counts[state === "concluido" ? "done" : "waiting"]++
  }
  return counts
}
