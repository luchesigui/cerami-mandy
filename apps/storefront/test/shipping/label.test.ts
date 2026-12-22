import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { orderDoc, productDoc } from "../support/fixtures"
import {
  CART_ID,
  LABEL_URL,
  MELHOR_ENVIO,
  TRACKING,
  carrierShipping,
  onMelhorEnvio,
  stubMelhorEnvioEnv,
} from "../support/melhor-envio"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const order = (status = "pago") =>
  orderDoc({ status, shipping: carrierShipping })
const ORDER_ID = order()._id

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let orders: typeof import("@lib/orders")

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  stubMelhorEnvioEnv()
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  fake = createFakeSanity([productDoc({ inventory: 0 }), order()])
  sanity.client = fake.client
  net = createFakeFetch()
  onMelhorEnvio(net)
  orders = await import("@lib/orders")
})

const storedOrder = async () => {
  const stored = await orders.getOrder(ORDER_ID)
  if (!stored) throw new Error("order fixture is missing")
  return stored
}

describe("shipping labels for unpaid orders", () => {
  it("are not bought by generateShipmentForOrder", async () => {
    fake.docs.set(order("aguardando_pagamento"))

    const result = await orders.generateShipmentForOrder(await storedOrder())

    expect(result).toBeNull()
    expect(net.calls).toHaveLength(0)
  })
})

describe("shipping labels for paid orders", () => {
  it("are bought once and saved on the order", async () => {
    const before = await storedOrder()

    const first = await orders.generateShipmentForOrder(before)

    expect(first).toMatchObject({ cartId: CART_ID, status: "paid" })
    expect(fake.docs.get(ORDER_ID)).toMatchObject({
      trackingCode: TRACKING,
      shipping: { melhorEnvioOrderId: CART_ID, labelUrl: LABEL_URL },
    })

    // The copy read before the purchase has no label id.
    const second = await orders.generateShipmentForOrder(before)

    expect(second).toBeNull()
    expect(net.callsTo(MELHOR_ENVIO.cart)).toHaveLength(1)
    expect(net.callsTo(MELHOR_ENVIO.checkout)).toHaveLength(1)
  })
})
