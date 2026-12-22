import "server-only"

import { sendOwnerAlertEmail } from "@lib/email"
import { retryOnConflict } from "@lib/orders/store"
import { writeClient } from "@/sanity/write-client"

const ALERT_ID = "shopAlert.melhor-envio-token"
const EVERY_MS = 12 * 60 * 60 * 1000

// Only one caller in 12 hours gets the claim.
function claim(now: Date) {
  return retryOnConflict("[shipping] token alert", async () => {
    const state = await writeClient.fetch<{
      _rev: string
      lastSentAt: string | null
    } | null>(`*[_id == $id][0] { _rev, lastSentAt }`, { id: ALERT_ID })
    const last = state?.lastSentAt
    if (last && now.getTime() - new Date(last).getTime() < EVERY_MS) return null
    const lastSentAt = now.toISOString()
    const tx = writeClient.transaction()
    if (state) {
      tx.patch(ALERT_ID, (patch) =>
        patch.ifRevisionId(state._rev).set({ lastSentAt })
      )
    } else {
      tx.create({ _id: ALERT_ID, _type: "shopAlert", lastSentAt })
    }
    // The transaction id is the new revision.
    return (await tx.commit()).transactionId
  })
}

// Never throws: a customer is waiting for the answer that hit the refused token.
export async function alertTokenRefused(status: number) {
  try {
    const now = new Date()
    const revision = await claim(now)
    if (!revision) return
    const sent = await sendOwnerAlertEmail(
      {
        reason: "token_refused",
        order: null,
        detail: `O Melhor Envio respondeu ${status}.`,
      },
      `token-refused/${now.toISOString()}`
    )
    if (sent) return
    // Nothing went out: the next refusal may try again.
    await writeClient
      .patch(ALERT_ID)
      .ifRevisionId(revision)
      .unset(["lastSentAt"])
      .commit()
  } catch (err) {
    console.error(`[shipping] token alert failed (${(err as Error).name})`)
  }
}
