import "server-only"

import crypto from "node:crypto"

import { sendOwnerAlertEmail, type OwnerAlertReason } from "@lib/email"
import { checkPayment, type PaymentCheck } from "@lib/payments/infinitepay"
import { afterResponse } from "@lib/util/after-response"
import {
  OTHER_ORDERS_WITH_TRANSACTION_QUERY,
  PAYMENT_EVENT_BY_ID_QUERY,
  PIECE_LOCKS_QUERY,
} from "@/sanity/queries"
import { writeClient } from "@/sanity/write-client"

import type {
  PAYMENT_EVENT_BY_ID_QUERY_RESULT,
  PIECE_LOCKS_QUERY_RESULT,
} from "../../../sanity.types"
import { finishPaidOrder } from "./after-payment"
import { needsCarrier } from "./shipment"
import { getOrder, patchOrder, retryOnConflict, type Order } from "./store"

export type PaymentEvent = NonNullable<PAYMENT_EVENT_BY_ID_QUERY_RESULT>
type Piece = PIECE_LOCKS_QUERY_RESULT[number]

export type PaymentSource = "webhook" | "retorno"

export type PaymentHint = {
  transactionNsu: string
  slug: string
  receiptUrl?: string
}

export type PaymentOutcome =
  | "inconclusive"
  | "recorded"
  | "paid"
  | "conflict"
  | "not_payable"
  | "underpaid"
  | "other_order"

const toCents = (value: number) => Math.round(value * 100)

const publicId = (orderId: string) => orderId.replace(/^order\./, "")

const unique = (values: string[]) => Array.from(new Set(values))

const pieceIds = (order: Order) =>
  unique(
    (order.items ?? []).flatMap((item) =>
      item.productId ? [item.productId] : []
    )
  )

// Ids are compared as InfinitePay may send them: any case, maybe with spaces.
const normalize = (nsu: string) => nsu.trim().toLowerCase()

const hasTransaction = (order: Order, nsu: string) =>
  [order.payment?.transactionNsu, ...(order.processedEvents ?? [])].some(
    (known) => !!known && normalize(known) === normalize(nsu)
  )

// The deterministic id makes "one transaction, one order" a database constraint.
const eventId = (...parts: string[]) =>
  `paymentEvent.${crypto
    .createHash("sha256")
    .update(parts.join("\n"))
    .digest("hex")
    .slice(0, 32)}`

export function getPaymentEvent(id: string) {
  return writeClient.fetch(PAYMENT_EVENT_BY_ID_QUERY, { id })
}

// The document that holds what was reported for this order. When the transaction's
// own document belongs to another order, this order gets a separate one.
async function findReport(orderKey: string, nsu: string) {
  const primaryId = eventId(normalize(nsu))
  const primary = await getPaymentEvent(primaryId)
  if (!primary || primary.orderId === orderKey) {
    return { id: primaryId, event: primary, belongsElsewhere: false }
  }
  const id = eventId(normalize(nsu), orderKey)
  return { id, event: await getPaymentEvent(id), belongsElsewhere: true }
}

type NewEvent = {
  orderId?: string
  orderNumber?: string
  transactionNsu?: string
  slug?: string
  receiptUrl?: string
  source: PaymentSource
  status: "pendente" | "atencao"
  outcome?: OwnerAlertReason
}

async function createEvent(id: string, fields: NewEvent) {
  const now = new Date().toISOString()
  await writeClient.createIfNotExists({
    _id: id,
    _type: "paymentEvent",
    ...fields,
    attempts: 0,
    receivedAt: now,
    updatedAt: now,
  })
  const event = await getPaymentEvent(id)
  if (!event) throw new Error("payment event was not stored")
  return event
}

// Keeps what the webhook reported before anything is decided, so it can be
// confirmed again later.
export async function storeReport(order: Order, hint: PaymentHint) {
  const fields: NewEvent = {
    orderId: order._id,
    orderNumber: order.number ?? undefined,
    transactionNsu: hint.transactionNsu,
    slug: hint.slug,
    receiptUrl: hint.receiptUrl,
    source: "webhook",
    status: "pendente",
  }
  const primaryId = eventId(normalize(hint.transactionNsu))
  const primary = await createEvent(primaryId, fields)
  return primary.orderId === order._id
    ? primary
    : createEvent(
        eventId(normalize(hint.transactionNsu), order._id),
        fields
      )
}

// A report that cannot be confirmed at all goes straight to the owner.
export async function reportUnprocessable(input: {
  order: Order | null
  orderNsu: string
  orderId?: string
  transactionNsu: string
  slug: string
  receiptUrl?: string
}) {
  const { order, orderNsu, transactionNsu, slug } = input
  if (order && transactionNsu && hasTransaction(order, transactionNsu)) return

  const orderId = order?._id ?? input.orderId
  const id = transactionNsu
    ? (await findReport(orderId ?? orderNsu, transactionNsu)).id
    : eventId("incomplete", order?.number ?? orderNsu, slug)
  await createEvent(id, {
    orderId,
    orderNumber: order?.number ?? undefined,
    transactionNsu: transactionNsu || undefined,
    slug: slug || undefined,
    receiptUrl: input.receiptUrl,
    source: "webhook",
    status: "atencao",
    outcome: order ? "incomplete" : "unknown_order",
  })
  await alertOwner(id)
}

// Never throws: the caller has a more important answer to give.
export async function noteFailedAttempt(id: string, reason: string) {
  try {
    await writeClient
      .patch(id)
      .setIfMissing({ attempts: 0 })
      .inc({ attempts: 1 })
      .set({
        lastError: reason.slice(0, 300),
        updatedAt: new Date().toISOString(),
      })
      .commit()
  } catch (err) {
    console.error(`[payments] attempt not saved (${(err as Error).name})`)
  }
}

// Confirms a stored report, for the webhook and for the scheduled job. Returns
// false when it has to be tried again. The order is the one just read.
export async function confirmReport(
  order: Order,
  reportId: string,
  hint: PaymentHint
) {
  let failure: string
  try {
    const { outcome } = await confirmPayment(order, hint, { source: "webhook" })
    if (outcome !== "inconclusive") return true
    failure = "payment_check: not paid"
    await alertOwner(reportId)
  } catch (err) {
    failure = err instanceof Error ? `${err.name}: ${err.message}` : "unknown"
    console.error(`[payments] ${order.number}: ${failure.slice(0, 300)}`)
  }
  await noteFailedAttempt(reportId, failure)
  return false
}

// Hands a report that is still pending to the owner.
export async function giveUpOnReport(
  id: string,
  outcome: "inconclusive" | "incomplete" | "unknown_order"
) {
  const changed = await retryOnConflict(`[payments] ${id}`, async () => {
    const event = await getPaymentEvent(id)
    if (event?.status !== "pendente") return false
    await writeClient
      .patch(id)
      .ifRevisionId(event._rev)
      .set({
        status: "atencao",
        outcome,
        updatedAt: new Date().toISOString(),
      })
      .unset(["alertSentAt"])
      .commit()
    return true
  })
  if (changed) await alertOwner(id)
  return changed
}

// Sends the alert of an event that needs attention and has none yet. Never throws.
export async function alertOwner(id: string) {
  try {
    const event = await getPaymentEvent(id)
    if (event?.status !== "atencao" || event.alertSentAt || !event.outcome) {
      return
    }
    const reason = event.outcome as OwnerAlertReason
    const sent = await sendOwnerAlertEmail(
      {
        reason,
        order: event.orderId ? await getOrder(event.orderId) : null,
        orderNumber: event.orderNumber,
        transactionNsu: event.transactionNsu,
      },
      `payment-alert/${id}/${reason}`
    )
    if (!sent) {
      console.error(
        `[payments] ${event.orderNumber ?? id}: alert (${reason}) not sent`
      )
      return
    }
    await writeClient
      .patch(id)
      .set({ alertSentAt: new Date().toISOString() })
      .commit()
  } catch (err) {
    console.error(`[payments] ${id}: alert failed (${(err as Error).name})`)
  }
}

type State = {
  order: Order
  reportId: string
  report: PaymentEvent | null
  usedElsewhere: boolean
  // Published documents and drafts of the order's pieces that still exist.
  pieces: Piece[]
}

async function readState(orderId: string, nsu: string): Promise<State | null> {
  const order = await getOrder(orderId)
  if (!order) return null
  const { id, event, belongsElsewhere } = await findReport(orderId, nsu)
  const others = await writeClient.fetch(OTHER_ORDERS_WITH_TRANSACTION_QUERY, {
    orderId,
    nsu: normalize(nsu),
  })
  const ids = pieceIds(order)
  const pieces = await writeClient.fetch(PIECE_LOCKS_QUERY, {
    ids: [...ids, ...ids.map((piece) => `drafts.${piece}`)],
  })
  return {
    order,
    reportId: id,
    report: event,
    usedElsewhere: belongsElsewhere || others.length > 0,
    pieces,
  }
}

type Decision = {
  outcome: PaymentOutcome
  // Fields to set on the order.
  order?: Record<string, unknown>
  // Added to the order's processedEvents.
  addTransaction?: string
  sell?: { soldAt: string; pieces: Piece[] }
  event?: { set: Record<string, unknown>; unset: string[] }
}

type Attempt = PaymentHint & {
  source: PaymentSource
  check: PaymentCheck | null
}

// What the report document should say after this decision, if it has to change.
function eventChange(
  { order, report }: State,
  attempt: Attempt,
  outcome: Exclude<PaymentOutcome, "inconclusive">,
  now: string
): Decision["event"] {
  const resolved = outcome === "paid" || outcome === "recorded"
  if (outcome === "recorded" && report?.status !== "pendente") return
  // The same verdict again: nothing to write, and the owner's status stands.
  if (!resolved && report?.outcome === outcome && report.status !== "pendente") {
    return
  }
  return {
    set: {
      orderId: order._id,
      orderNumber: order.number ?? undefined,
      transactionNsu: attempt.transactionNsu,
      slug: attempt.slug,
      ...(attempt.receiptUrl ? { receiptUrl: attempt.receiptUrl } : {}),
      status: resolved ? "resolvido" : "atencao",
      outcome,
      updatedAt: now,
      ...(resolved ? { resolvedAt: now } : {}),
    },
    unset: [
      "lastError",
      // A new verdict deserves its own alert.
      ...(!resolved && report?.outcome && report.outcome !== outcome
        ? ["alertSentAt"]
        : []),
    ],
  }
}

const heldByAnother = (piece: Piece, orderId: string, date: Date) =>
  !!piece.reservedBy &&
  piece.reservedBy !== orderId &&
  !!piece.reservedUntil &&
  new Date(piece.reservedUntil) > date

// From what is stored now and what InfinitePay answered to what has to be written.
function decide(state: State, attempt: Attempt, date: Date): Decision {
  const { order, pieces, usedElsewhere } = state
  const { check, transactionNsu } = attempt
  const now = date.toISOString()
  const verdict = (
    outcome: Exclude<PaymentOutcome, "inconclusive">,
    writes: Omit<Decision, "outcome" | "event"> = {}
  ): Decision => ({
    outcome,
    ...writes,
    event: eventChange(state, attempt, outcome, now),
  })

  if (hasTransaction(order, transactionNsu)) return verdict("recorded")
  if (!check?.paid) return { outcome: "inconclusive" }
  if (usedElsewhere) return verdict("other_order")
  if (
    order.status !== "aguardando_pagamento" &&
    order.status !== "expirado"
  ) {
    return verdict("not_payable", { addTransaction: transactionNsu })
  }
  if (check.amount < toCents(order.total ?? 0)) return verdict("underpaid")

  const payment = {
    ...order.payment,
    paidAt: now,
    transactionNsu,
    slug: attempt.slug,
    captureMethod: check.captureMethod,
    installments: check.installments,
    paidAmount: check.paidAmount / 100,
    ...(attempt.receiptUrl ? { receiptUrl: attempt.receiptUrl } : {}),
  }

  // The published document says whether a piece is free; a draft only if it is all there is.
  const current = pieceIds(order).flatMap((id) => {
    const piece =
      pieces.find((p) => p._id === id) ??
      pieces.find((p) => p._id === `drafts.${id}`)
    return piece ? [piece] : []
  })
  // A late payment (the customer kept the checkout tab open past the reservation)
  // can collide with someone else's purchase of the last unit.
  const conflicting = current.filter(
    (p) =>
      !p.inventory || (p.inventory <= 1 && heldByAnother(p, order._id, date))
  )

  if (conflicting.length) {
    return verdict("conflict", {
      addTransaction: transactionNsu,
      order: {
        payment,
        status: "pago_conflito",
        conflictNote: `Já vendida(s) ou reservada(s) por outro pedido: ${conflicting
          .map((p) => p.title)
          .join(", ")}`,
      },
    })
  }

  return verdict("paid", {
    addTransaction: transactionNsu,
    order: {
      payment,
      status: "pago",
      // Written with the payment, so the work that follows is never forgotten.
      afterPayment: "pendente",
      ...(needsCarrier(order) ? { "shipping.labelStatus": "pendente" } : {}),
    },
    sell: { soldAt: now, pieces },
  })
}

const isDraft = (piece: Piece) => piece._id.startsWith("drafts.")

// Order, pieces and event change in one transaction, or nothing does.
async function commitDecision(
  { order, reportId, report }: State,
  decision: Decision,
  source: PaymentSource
) {
  const { order: fields, addTransaction, sell, event } = decision
  if (!fields && !addTransaction && !sell && !event) return

  const tx = writeClient.transaction()
  if (fields || addTransaction) {
    patchOrder(tx, order._id, (patch) => {
      let next = patch.ifRevisionId(order._rev)
      if (fields) next = next.set(fields)
      return addTransaction
        ? next
            .setIfMissing({ processedEvents: [] })
            .append("processedEvents", [addTransaction])
        : next
    })
  }
  for (const piece of sell?.pieces ?? []) {
    // The published document has the real count; a draft may be out of date.
    const { inventory } =
      sell?.pieces.find((p) => `drafts.${p._id}` === piece._id) ?? piece
    tx.patch(piece._id, (patch) => {
      // No revision check on drafts: the owner may be typing in the Studio.
      const next = (
        isDraft(piece) ? patch : patch.ifRevisionId(piece._rev)
      ).set({
        inventory: Math.max(0, (inventory ?? 0) - 1),
        soldAt: sell?.soldAt,
      })
      // With units left, another customer may be paying for the next one.
      return sell && heldByAnother(piece, order._id, new Date(sell.soldAt))
        ? next
        : next.unset(["reservedUntil", "reservedBy"])
    })
  }
  if (event) {
    if (report) {
      tx.patch(reportId, (patch) =>
        patch.ifRevisionId(report._rev).set(event.set).unset(event.unset)
      )
    } else {
      tx.create({
        _id: reportId,
        _type: "paymentEvent",
        ...event.set,
        source,
        attempts: 0,
        receivedAt: event.set.updatedAt as string,
      })
    }
  }
  await tx.commit()
}

// Confirms a payment reported by the webhook or the redirect. Their data is only a
// hint: payment_check is the source of truth, and it must cover the order total.
export async function confirmPayment(
  order: Order,
  hint: PaymentHint,
  { source = "retorno" }: { source?: PaymentSource } = {}
): Promise<{ order: Order; outcome: PaymentOutcome }> {
  const transactionNsu = hint.transactionNsu.trim()
  const { slug, receiptUrl } = hint
  if (!transactionNsu || !slug) return { order, outcome: "inconclusive" }

  const verify = () =>
    checkPayment({ orderNsu: publicId(order._id), transactionNsu, slug })
  const notPaid = (current: Order) => {
    console.warn(`[orders] ${current.number}: payment_check not paid`)
    return { order: current, outcome: "inconclusive" as const }
  }

  // Asked once, outside the loop; a transaction the order already has needs no check.
  let check: PaymentCheck | null = null
  const before = (await getOrder(order._id)) ?? order
  if (!hasTransaction(before, transactionNsu)) {
    check = await verify()
    if (!check.paid) return notPaid(before)
  }

  const done = await retryOnConflict(`[orders] ${order.number}`, async () => {
    const state = await readState(order._id, transactionNsu)
    if (!state) return null
    const decision = decide(
      state,
      { transactionNsu, slug, receiptUrl, source, check },
      new Date()
    )
    await commitDecision(state, decision, source)
    return { state, decision }
  })
  if (!done) return { order, outcome: "inconclusive" }

  const { state, decision } = done
  const { outcome } = decision
  if (outcome === "inconclusive") return notPaid(state.order)

  console.info(`[orders] ${state.order.number}: payment ${outcome}`)
  if (sellsMissingPiece(state, decision)) {
    console.warn(
      `[orders] ${state.order.number}: paid with a piece that no longer exists`
    )
  }

  // The write is done: a failed read must not lose the work that follows.
  const updated =
    (await getOrder(order._id).catch(() => null)) ??
    ({ ...state.order, ...decision.order } as Order)

  // The return page only alerts for what it has just written itself.
  if (decision.event || source === "webhook") await alertOwner(state.reportId)
  if (outcome === "paid") {
    await afterResponse(() => finishPaidOrder(order._id))
  }

  return { order: updated, outcome }
}

function sellsMissingPiece({ order }: State, { sell }: Decision) {
  if (!sell) return false
  const found = new Set(sell.pieces.map((p) => p._id.replace(/^drafts\./, "")))
  return pieceIds(order).some((id) => !found.has(id))
}

// Releases reservations still held by this order and sets its final status.
// Returns false when the order was not waiting for payment any more.
export async function closeOrder(
  orderId: string,
  status: "cancelado" | "expirado"
) {
  return retryOnConflict(`[orders] closing ${orderId}`, async () => {
    const order = await getOrder(orderId)
    if (!order || order.status !== "aguardando_pagamento") return false

    const ids = pieceIds(order)
    const pieces = await writeClient.fetch(PIECE_LOCKS_QUERY, {
      ids: [...ids, ...ids.map((id) => `drafts.${id}`)],
    })
    const held = pieces.filter((piece) => piece.reservedBy === orderId)
    const heldIds = new Set(held.map((piece) => piece._id))

    const tx = writeClient.transaction()
    patchOrder(tx, orderId, (patch) =>
      patch.ifRevisionId(order._rev).set({ status })
    )
    for (const piece of held) {
      // A draft goes without a check only when its published piece is checked here.
      const unchecked =
        isDraft(piece) && heldIds.has(piece._id.replace(/^drafts\./, ""))
      tx.patch(piece._id, (patch) =>
        (unchecked ? patch : patch.ifRevisionId(piece._rev)).unset([
          "reservedUntil",
          "reservedBy",
        ])
      )
    }
    await tx.commit()
    return true
  })
}
