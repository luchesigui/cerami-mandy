import "server-only"

import { sendPaymentDigestEmail } from "@lib/email"
import {
  alertOwner,
  confirmReport,
  getPaymentEvent,
  giveUpOnReport,
} from "@lib/orders/payment"
import { getOrder, retryOnConflict } from "@lib/orders/store"
import { writeClient } from "@/sanity/write-client"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MAX_EVENTS = 50
// Leaves time for the digest and for the jobs after this one.
const BUDGET_MS = 30_000
const DIGEST_ID = "jobState.paymentDigest"

// Outcomes that have an alert: the owner may set any event back to "atencao".
const ALERTABLE = [
  "conflict",
  "not_payable",
  "underpaid",
  "other_order",
  "inconclusive",
  "incomplete",
  "unknown_order",
]

type Due = {
  _id: string
  status: "pendente" | "atencao"
  orderId: string | null
  transactionNsu: string | null
  slug: string | null
  receiptUrl: string | null
  receivedAt: string | null
}

type Waiting = {
  orderNumber: string | null
  transactionNsu: string | null
  receivedAt: string | null
}

// A draft is the owner's unpublished edit, not another payment.
const DUE_QUERY = `
  *[_type == "paymentEvent" && !(_id in path("drafts.**")) && (
    (status == "pendente" && receivedAt < $before) ||
    (status == "atencao" && !defined(alertSentAt) && outcome in $alertable)
  )] | order(receivedAt asc)[0...$max] {
    _id, status, orderId, transactionNsu, slug, receiptUrl, receivedAt
  }
`

const WAITING_QUERY = `
  *[_type == "paymentEvent" && !(_id in path("drafts.**"))
    && status == "pendente" && receivedAt < $before
  ] | order(receivedAt asc)[0...$max] { orderNumber, transactionNsu, receivedAt }
`

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

const alerted = async (id: string) =>
  !!(await getPaymentEvent(id))?.alertSentAt

type Result = "confirmed" | "waiting" | "alerted" | "expired"

async function handle(event: Due): Promise<Result> {
  const { _id: id } = event
  if (event.status === "atencao") {
    await alertOwner(id)
    if (!(await alerted(id))) throw new Error("alert not sent")
    return "alerted"
  }

  const { orderId, transactionNsu, slug } = event
  const order = orderId ? await getOrder(orderId) : null
  if (!order || !transactionNsu || !slug) {
    await giveUpOnReport(id, order ? "incomplete" : "unknown_order")
    return "expired"
  }

  const hint = {
    transactionNsu,
    slug,
    receiptUrl: event.receiptUrl ?? undefined,
  }
  if (await confirmReport(order, id, hint)) return "confirmed"

  // Tried one last time above before the owner takes over.
  const age = Date.now() - new Date(event.receivedAt ?? 0).getTime()
  if (age <= 7 * DAY) return "waiting"
  await giveUpOnReport(id, "inconclusive")
  return "expired"
}

const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(
    new Date()
  )

// Only one caller a day gets the claim. Returns the revision that holds it.
async function claimDigest(day: string) {
  return retryOnConflict("[jobs] payment digest", async () => {
    const state = await writeClient.fetch<{
      _rev: string
      day: string | null
    } | null>(`*[_id == $id][0] { _rev, day }`, { id: DIGEST_ID })
    if (state?.day === day) return null
    const tx = writeClient.transaction()
    if (state) {
      tx.patch(DIGEST_ID, (patch) => patch.ifRevisionId(state._rev).set({ day }))
    } else {
      tx.create({ _id: DIGEST_ID, _type: "jobState", day })
    }
    // The transaction id is the new revision.
    return (await tx.commit()).transactionId
  })
}

// Returns how many reports were listed in an email sent now.
async function sendDigest() {
  const waiting = await writeClient.fetch<Waiting[]>(WAITING_QUERY, {
    before: ago(60 * MINUTE),
    max: MAX_EVENTS,
  })
  if (!waiting.length) return 0

  const day = today()
  const claim = await claimDigest(day)
  if (!claim) return 0

  if (await sendPaymentDigestEmail(waiting, `payment-digest/${day}`)) {
    return waiting.length
  }
  // Nothing left today: a later call may try again.
  await writeClient.patch(DIGEST_ID).ifRevisionId(claim).unset(["day"]).commit()
  throw new Error("digest not sent")
}

export async function runPaymentsJob() {
  const counts = {
    confirmed: 0,
    waiting: 0,
    alerted: 0,
    expired: 0,
    digested: 0,
    failed: 0,
  }
  const stopAt = Date.now() + BUDGET_MS
  const due = await writeClient.fetch<Due[]>(DUE_QUERY, {
    before: ago(5 * MINUTE),
    alertable: ALERTABLE,
    max: MAX_EVENTS,
  })

  const failed = (what: string, err: unknown) => {
    counts.failed++
    console.error(`[jobs] payments: ${what} failed (${(err as Error).name})`)
  }

  for (const event of due) {
    if (Date.now() >= stopAt) break
    try {
      counts[await handle(event)]++
    } catch (err) {
      failed(event._id, err)
    }
  }

  try {
    counts.digested = await sendDigest()
  } catch (err) {
    failed("digest", err)
  }

  return counts
}
