import { beforeEach, describe, expect, it, vi } from "vitest"

import { orderDoc, productDoc } from "../support/fixtures"
import {
  idempotencyKey,
  openShop,
  ORDER_A,
  PAYMENT_CHECK,
  RESEND,
  sets,
  stopper,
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

let shop: Shop

beforeEach(async () => {
  shop = await openShop(sanity)
})

// Each test leaves one request hanging where the process stopped, then lets the
// next one arrive.
describe("a process that stops", () => {
  it("after storing the event leaves it for the next webhook", async () => {
    const { stop, reached } = stopper()
    shop.net.on(PAYMENT_CHECK, stop)
    void shop.webhook()
    await reached()
    expect(shop.fake.docs.all("paymentEvent")).toMatchObject([
      { status: "pendente", transactionNsu: "txn-1", slug: "slug-1" },
    ])
    expect(shop.doc(ORDER_A).status).toBe("aguardando_pagamento")

    shop.net.on(PAYMENT_CHECK, () => ({
      success: true,
      paid: true,
      amount: 2500,
    }))
    expect((await shop.webhook()).status).toBe(200)

    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.events()).toMatchObject([{ status: "resolvido" }])
  })

  it("after saving the payment has saved the event with it", async () => {
    const { stop, reached } = stopper()
    shop.fake.beforeFetch = () =>
      shop.doc(ORDER_A).status === "pago" ? stop() : undefined
    void shop.webhook()
    await reached()
    expect(shop.doc("piece-1").inventory).toBe(0)
    expect(shop.events()).toMatchObject([
      { status: "resolvido", outcome: "paid" },
    ])

    shop.fake.beforeFetch = undefined
    expect((await shop.webhook()).status).toBe(200)

    // The emails of this payment are left to the job that finishes paid orders.
    expect(shop.emails()).toHaveLength(0)
  })

  it("between the alert and its record sends the same alert again", async () => {
    shop = await openShop(sanity, [
      productDoc(),
      orderDoc({ status: "cancelado" }),
    ])
    const { stop, reached } = stopper()
    shop.fake.beforeCommit = (mutations) =>
      sets(mutations, "alertSentAt") ? stop() : undefined
    void shop.webhook()
    await reached()
    expect(shop.events()[0]).not.toHaveProperty("alertSentAt")

    shop.fake.beforeCommit = undefined
    expect((await shop.webhook()).status).toBe(200)
    expect((await shop.webhook()).status).toBe(200)

    const [first, second] = shop.alerts()
    expect(shop.alerts()).toHaveLength(2)
    expect(idempotencyKey(second)).toBe(idempotencyKey(first))
    expect(second.body).toEqual(first.body)
    expect(shop.events()[0].alertSentAt).toBeDefined()
    expect(shop.net.callsTo(RESEND)).toHaveLength(2)
  })

  it("between a conflict and its alert is completed by the webhook", async () => {
    shop.fake.docs.update("piece-1", { inventory: 0 })
    const { stop, reached } = stopper()
    shop.fake.beforeFetch = () =>
      shop.doc(ORDER_A).status === "pago_conflito" ? stop() : undefined
    void shop.returnPage()
    await reached()
    expect(shop.alerts()).toHaveLength(0)

    shop.fake.beforeFetch = undefined
    expect((await shop.webhook()).status).toBe(200)

    expect(shop.alerts()).toHaveLength(1)
  })
})
