import "server-only"

import {
  sendOrderConfirmationEmail,
  sendOwnerAlertEmail,
  sendStoreSaleNotificationEmail,
} from "@lib/email"
import { getSiteUrl } from "@lib/util/deploy-env"
import { writeClient } from "@/sanity/write-client"

import {
  hasFinishedLabel,
  needsCarrier,
  processLabel,
  type LabelSource,
} from "./shipment"
import { getOrder, patchOrder, retryOnConflict, type Order } from "./store"

// How long a failing email is tried before the shop is told.
const EMAIL_RETRY_MS = 7 * 24 * 60 * 60 * 1000

// An order that was refunded or cancelled gets no email and no label.
const STILL_SOLD = ["pago", "enviado", "entregue"]

function record(orderId: string, fields: Record<string, unknown>) {
  return retryOnConflict(`[orders] recording ${orderId}`, async () => {
    await patchOrder(writeClient.transaction(), orderId, (patch) =>
      patch.set(fields)
    ).commit()
  })
}

// Each step stands alone: a failure is logged and the next one still runs.
async function step(number: string, what: string, run: () => Promise<unknown>) {
  try {
    await run()
  } catch (err) {
    console.error(`[orders] ${number}: ${what} failed (${(err as Error).name})`)
  }
}

async function sendConfirmation(order: Order) {
  if (order.confirmationEmailSentAt || !order.customer?.email) return
  if (!(await sendOrderConfirmationEmail(order, getSiteUrl()))) {
    console.error("[orders] customer confirmation email was not sent")
    return
  }
  await record(order._id, {
    confirmationEmailSentAt: new Date().toISOString(),
  })
}

async function notifyStore(order: Order) {
  if (order.storeNotifiedAt) return
  if (!(await sendStoreSaleNotificationEmail(order))) {
    console.error("[orders] store sale notification was not sent")
    return
  }
  await record(order._id, { storeNotifiedAt: new Date().toISOString() })
}

// Tells the shop once that a label needs a person.
async function alertLabel(orderId: string) {
  const order = await getOrder(orderId)
  const shipping = order?.shipping
  const status = shipping?.labelStatus
  if (status !== "falhou" && status !== "aguardando_saldo") return
  if (shipping?.labelAlertSentAt) return
  const reason = status === "falhou" ? "label_failed" : "label_unpaid"
  const sent = await sendOwnerAlertEmail(
    { reason, order, detail: shipping?.labelError },
    `${reason}/${orderId}`
  )
  if (!sent) return
  await record(orderId, {
    "shipping.labelAlertSentAt": new Date().toISOString(),
  })
}

const emailsDone = (order: Order) =>
  !!order.storeNotifiedAt &&
  (!!order.confirmationEmailSentAt || !order.customer?.email)

function labelDone(order: Order) {
  if (order.status !== "pago" || !needsCarrier(order)) return true
  const { labelStatus, labelAlertSentAt } = order.shipping ?? {}
  return labelStatus === "falhou" || labelStatus === "aguardando_saldo"
    ? !!labelAlertSentAt
    : hasFinishedLabel(order)
}

async function finish(orderId: string) {
  const order = await getOrder(orderId)
  if (order?.afterPayment !== "pendente") return
  if (STILL_SOLD.includes(order.status ?? "")) {
    if (!labelDone(order)) return
    if (!emailsDone(order)) {
      const age = Date.now() - new Date(order.payment?.paidAt ?? 0).getTime()
      if (age <= EMAIL_RETRY_MS) return
      const sent = await sendOwnerAlertEmail(
        { reason: "email_failed", order },
        `email-failed/${orderId}`
      )
      if (!sent) return
    }
  }
  await record(orderId, { afterPayment: "concluido" })
}

// Does what is still missing after a payment: the two emails, then the label.
// Safe to run again, or twice at once. Never throws.
export async function finishPaidOrder(
  orderId: string,
  source: Extract<LabelSource, "auto" | "job"> = "auto"
) {
  let number = orderId
  await step(number, "after payment", async () => {
    const order = await getOrder(orderId)
    // Only orders marked by the paid transition are ever resumed.
    if (order?.afterPayment !== "pendente") return
    number = order.number ?? orderId

    if (STILL_SOLD.includes(order.status ?? "")) {
      await step(number, "confirmation email", () => sendConfirmation(order))
      await step(number, "sale notification", () => notifyStore(order))
      await step(number, "label", () => processLabel(orderId, source))
      await step(number, "label alert", () => alertLabel(orderId))
    }
    await finish(orderId)
  })
}
