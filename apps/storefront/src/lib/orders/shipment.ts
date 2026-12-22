import "server-only"

// The shipping label of a paid order, one saved step at a time:
// pendente -> no_carrinho -> paga -> gerada, or falhou / aguardando_saldo.
// Anything may stop between two steps; the next run reads what was saved and
// asks Melhor Envio before it pays.
import {
  createShipmentCart,
  generateLabel,
  getTracking,
  isDefiniteFailure,
  payShipment,
  printLabel,
  readShipment,
  ShippingDataError,
  type ShipmentResult,
  type ShipmentState,
  type ShippingPackage,
} from "@lib/shipping/melhor-envio"
import { writeClient } from "@/sanity/write-client"

import { getOrder, patchOrder, retryOnConflict, type Order } from "./store"

// "auto" follows a payment, "job" is the daily run, "manual" is the owner asking.
export type LabelSource = "auto" | "job" | "manual"

const MINUTE = 60_000
const LOCK_MS = 5 * MINUTE
// The job never starts a purchase: after this, it hands the label to the owner.
const NOT_STARTED_MS = 60 * MINUTE
// A label that keeps failing without a clear answer goes to the owner too.
const STUCK_MS = 48 * 60 * MINUTE

export const needsCarrier = (order: Order) =>
  (order.shipping?.serviceId ?? 0) > 0

// Without a status, a Melhor Envio id is from before the statuses: never redo it.
export const hasFinishedLabel = ({ shipping }: Order) =>
  shipping?.labelStatus
    ? shipping.labelStatus === "gerada"
    : !!shipping?.melhorEnvioOrderId

const isStopped = (status?: string | null) =>
  status === "falhou" || status === "aguardando_saldo"

const paidFor = ({ payment }: Order) =>
  Date.now() - new Date(payment?.paidAt ?? 0).getTime()

class LockLost extends Error {
  name = "LockLost"
}

// Takes the label for one run. Null when there is nothing this run may do.
function claim(orderId: string, source: LabelSource) {
  return retryOnConflict(`[shipping] claiming ${orderId}`, async () => {
    const order = await getOrder(orderId)
    if (
      order?.status !== "pago" ||
      !needsCarrier(order) ||
      hasFinishedLabel(order)
    ) {
      return null
    }
    const { labelStatus, labelLockedUntil, melhorEnvioOrderId } =
      order.shipping ?? {}
    if (source !== "manual" && isStopped(labelStatus)) return null
    if (
      source === "job" &&
      !melhorEnvioOrderId &&
      paidFor(order) <= NOT_STARTED_MS
    ) {
      return null
    }
    if (labelLockedUntil && new Date(labelLockedUntil) > new Date()) {
      return null
    }

    const lock = new Date(Date.now() + LOCK_MS).toISOString()
    const restart = !labelStatus || isStopped(labelStatus)
    const resumed = order.shipping?.labelPaidAt
      ? "paga"
      : melhorEnvioOrderId
        ? "no_carrinho"
        : "pendente"
    await patchOrder(writeClient.transaction(), orderId, (patch) => {
      const next = patch.ifRevisionId(order._rev).set({
        "shipping.labelLockedUntil": lock,
        ...(restart ? { "shipping.labelStatus": resumed } : {}),
      })
      return restart
        ? next.unset(["shipping.labelError", "shipping.labelAlertSentAt"])
        : next
    }).commit()
    return { order, lock }
  })
}

async function readParcel(order: Order) {
  const { customer, address } = order
  if (!customer || !address) {
    throw new ShippingDataError("The order has no customer or address")
  }
  const items = order.items ?? []
  const products = await writeClient.fetch<
    Array<{
      _id: string
      shipping?: {
        weightGrams?: number
        heightCm?: number
        widthCm?: number
        lengthCm?: number
      }
    }>
  >(`*[_id in $ids]{ _id, shipping }`, {
    ids: items.flatMap((i) => (i.productId ? [i.productId] : [])),
  })

  const packages: ShippingPackage[] = items.map((item) => {
    const s = products.find((p) => p._id === item.productId)?.shipping
    if (!s?.weightGrams || !s.heightCm || !s.widthCm || !s.lengthCm) {
      throw new ShippingDataError(
        `Package weight or size missing for "${item.title}"`
      )
    }
    return {
      id: item.productId || order._id,
      price: item.price ?? 0,
      weightGrams: s.weightGrams,
      heightCm: s.heightCm,
      widthCm: s.widthCm,
      lengthCm: s.lengthCm,
    }
  })

  return {
    serviceId: order.shipping?.serviceId ?? 0,
    recipient: {
      name: customer.name || "",
      phone: customer.phone || "",
      email: customer.email || "",
      document: customer.cpf || "",
      address: address.street || "",
      number: address.number || "",
      complement: address.complement || "",
      district: address.neighborhood || "",
      city: address.city || "",
      state: address.state || "",
      postalCode: address.cep || "",
    },
    packages,
    items: items.map((i) => ({
      title: i.title || "Peça de cerâmica",
      price: i.price ?? 0,
    })),
    insuranceValue: order.subtotal ?? undefined,
  }
}

// Moves the label of an order as far as it can go. Returns what is known to have
// happened, or null when nothing was bought or left to be paid by hand.
export async function processLabel(
  orderId: string,
  source: LabelSource
): Promise<ShipmentResult | null> {
  const claimed = await claim(orderId, source)
  if (!claimed) return null

  const { order } = claimed
  const number = order.number
  let { lock } = claimed
  let cartId = order.shipping?.melhorEnvioOrderId ?? undefined
  // A label once known as paid is never paid again, whatever is read later.
  let paid =
    !!order.shipping?.labelPaidAt || order.shipping?.labelStatus === "paga"
  let paying = false

  // Every write checks that this run still holds the label.
  const save = (fields: Record<string, unknown>, unset: string[] = []) =>
    retryOnConflict(`[shipping] ${number}`, async () => {
      const current = await getOrder(orderId)
      if (!current || current.shipping?.labelLockedUntil !== lock) {
        throw new LockLost()
      }
      await patchOrder(writeClient.transaction(), orderId, (patch) =>
        patch.ifRevisionId(current._rev).set(fields).unset(unset)
      ).commit()
      return current
    })

  const release = ["shipping.labelLockedUntil"]
  const stop = (status: "falhou" | "aguardando_saldo", reason: string) =>
    save(
      {
        "shipping.labelStatus": status,
        "shipping.labelError": reason.slice(0, 300),
      },
      release
    )

  try {
    let state: ShipmentState | null = null
    if (cartId) {
      state = await readShipment(cartId)
      if (state?.canceled) {
        // A cancelled label is refunded: it no longer counts as paid.
        await save({}, ["shipping.labelPaidAt"])
        await stop("falhou", "A etiqueta foi cancelada no Melhor Envio")
        return null
      }
      if (!state) {
        await stop("falhou", "O Melhor Envio não informa a situação da etiqueta")
        return null
      }
    } else {
      // The job reaches here only to give up on a purchase that never started.
      if (source === "job") {
        await stop(
          "falhou",
          order.shipping?.labelError || "A compra da etiqueta não foi iniciada"
        )
        return null
      }
      const cart = await createShipmentCart(await readParcel(order))
      cartId = cart.id
      // Saved before paying: a later run continues with this item.
      await save({
        "shipping.melhorEnvioOrderId": cartId,
        "shipping.labelStatus": "no_carrinho",
      })
    }

    if (!paid) {
      if (!state?.paid) {
        // Renews the lock, and reads the status again before money is spent.
        const renewed = new Date(Date.now() + LOCK_MS).toISOString()
        const current = await save({ "shipping.labelLockedUntil": renewed })
        lock = renewed
        if (current.status !== "pago") {
          await save({}, release)
          return null
        }
        paying = true
        const id = cartId
        const answer = await payShipment(id).catch(async (err) => {
          if (isDefiniteFailure(err)) throw err
          // No clear answer: ask once now, as the next run may be a day away.
          const after = await readShipment(id).catch(() => null)
          if (!after?.paid) throw err
          return { paid: true as const }
        })
        if (!answer.paid) {
          // The refusal may be for a label that another attempt paid.
          const after = await readShipment(cartId).catch(() => null)
          if (!after?.paid) {
            await stop("aguardando_saldo", answer.reason)
            return { cartId, status: "pending" }
          }
        }
        paying = false
      }
      paid = true
      await save({
        "shipping.labelStatus": "paga",
        "shipping.labelPaidAt": new Date().toISOString(),
      })
    }

    if (!state?.generated) await generateLabel(cartId)
    const labelUrl = await printLabel(cartId)
    const trackingCode = await getTracking(cartId).catch(() => undefined)

    // A code the owner typed stays.
    const current = await getOrder(orderId)
    await save(
      {
        "shipping.labelStatus": "gerada",
        "shipping.labelUrl": labelUrl,
        ...(trackingCode && !current?.trackingCode ? { trackingCode } : {}),
      },
      [...release, "shipping.labelError"]
    )
    console.info(`[shipping] ${number}: label generated`)
    return { cartId, status: "paid", labelUrl, trackingCode }
  } catch (err) {
    const { name, message } = err as Error
    console.error(`[shipping] ${number}: ${name}: ${message.slice(0, 300)}`)
    if (err instanceof LockLost) return null

    try {
      const definite = isDefiniteFailure(err)
      if (definite || (source === "job" && paidFor(order) > STUCK_MS)) {
        await stop("falhou", message)
      } else if (!paying) {
        await save({ "shipping.labelError": message.slice(0, 300) }, release)
      }
      // Otherwise the payment may still be going through: the lock stays.
    } catch (saveError) {
      console.error(
        `[shipping] ${number}: not saved (${(saveError as Error).name})`
      )
    }
    return paid && cartId ? { cartId, status: "paid" } : null
  }
}

// For the label route and the script: the owner asks, so stopped labels run again.
export function generateShipmentForOrder({ _id }: Order) {
  return processLabel(_id, "manual")
}
