import { beforeEach, describe, expect, it, vi } from "vitest"

import { orderDoc, productDoc } from "../support/fixtures"
import {
  decides,
  items,
  openShop,
  ORDER_A,
  ORDER_B,
  PAYMENT_CHECK,
  secondOrder,
  together,
  type Shop,
} from "../support/shop"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

// payment_check answers "paid" for both orders in every test here.
let shop: Shop

const twoOrders = (first = {}) => [
  productDoc(),
  productDoc({ _id: "piece-2" }),
  orderDoc(first),
  secondOrder({ items: items("piece-2") }),
]

beforeEach(async () => {
  shop = await openShop(sanity, twoOrders())
})

const A = { order: ORDER_A, nsu: "txn-1", slug: "slug-1" }
const B = { order: ORDER_B, nsu: "txn-1", slug: "slug-1" }

const otherOrderEvents = () =>
  shop.events().filter((event) => event.outcome === "other_order")

const expectUntouched = (orderId: string, pieceId: string) => {
  expect(shop.doc(orderId)).toMatchObject({
    status: "aguardando_pagamento",
    processedEvents: [],
  })
  expect(shop.doc(pieceId).inventory).toBe(1)
}

describe("one transaction reported for a second order", () => {
  it.each(["webhook", "returnPage"] as const)(
    "leaves it unpaid and alerts once (%s)",
    async (route) => {
      await shop.webhook(A)
      const [first] = shop.events()

      await shop[route](B)
      await shop[route](B)

      expectUntouched(ORDER_B, "piece-2")
      expect(shop.doc(first._id)).toEqual(first)
      expect(otherOrderEvents()).toMatchObject([
        { orderId: ORDER_B, status: "atencao" },
      ])
      expect(shop.alerts()).toHaveLength(1)
      expect(shop.confirmations()).toHaveLength(1)
    }
  )

  it("is recognised whatever the case and the spaces", async () => {
    await shop.webhook(A)

    await shop.webhook({ ...B, nsu: " TXN-1 " })

    expectUntouched(ORDER_B, "piece-2")
    expect(otherOrderEvents()).toHaveLength(1)
  })

  it.each([
    ["processed events", { processedEvents: ["TXN-1"] }],
    ["payment", { processedEvents: [], payment: { transactionNsu: "txn-1" } }],
  ])(
    "is recognised on an older order by its %s",
    async (_label, recorded) => {
      shop = await openShop(sanity, twoOrders({ status: "pago", ...recorded }))
      const older = shop.doc(ORDER_A)

      expect((await shop.returnPage(B)).status).toBe(200)
      expect((await shop.webhook(B)).status).toBe(200)

      expectUntouched(ORDER_B, "piece-2")
      expect(shop.alerts()).toHaveLength(1)
      expect(shop.doc(ORDER_A)).toEqual(older)

      // The older order's own repeated webhook is still just a repeat.
      expect((await shop.webhook(A)).status).toBe(200)
      expect(shop.alerts()).toHaveLength(1)
      expect(shop.events().map((e) => e.outcome).sort()).toEqual([
        "other_order",
        "recorded",
      ])
    }
  )

  it("ignores the drafts of orders", async () => {
    shop.fake.docs.set(
      orderDoc({ _id: `drafts.${ORDER_A}`, processedEvents: ["txn-1"] })
    )

    await shop.webhook(B)

    expect(shop.doc(ORDER_B).status).toBe("pago")
  })

  it("waits for nothing: a pending event of another order is enough", async () => {
    shop.net.on(PAYMENT_CHECK, () => ({ success: true, paid: false }))
    await shop.webhook(A)
    shop.net.on(PAYMENT_CHECK, () => ({
      success: true,
      paid: true,
      amount: 2500,
    }))

    await shop.webhook(B)

    expectUntouched(ORDER_B, "piece-2")
    expect(otherOrderEvents()).toHaveLength(1)
  })

  it("says nothing when the payment check refuses it", async () => {
    await shop.webhook(A)
    shop.net.on(PAYMENT_CHECK, () => ({ success: true, paid: false }))

    await shop.returnPage(B)

    expect(shop.events()).toHaveLength(1)
    expect(shop.alerts()).toHaveLength(0)
  })

  it.each([
    ["return page", "returnPage", "returnPage"],
    ["webhook", "webhook", "webhook"],
    ["both routes", "webhook", "returnPage"],
  ] as const)(
    "pays only one order when both come at once (%s)",
    async (_label, first, second) => {
      together(shop, decides)

      const responses = await Promise.all([shop[first](A), shop[second](B)])

      expect(responses.map((res) => res.status)).toEqual([200, 200])
      expect(
        [shop.doc(ORDER_A).status, shop.doc(ORDER_B).status].sort()
      ).toEqual(["aguardando_pagamento", "pago"])
      expect(
        [shop.doc("piece-1").inventory, shop.doc("piece-2").inventory].sort()
      ).toEqual([0, 1])
      expect(otherOrderEvents()).toHaveLength(1)
      expect(shop.alerts()).toHaveLength(1)
      expect(shop.confirmations()).toHaveLength(1)
    }
  )
})
