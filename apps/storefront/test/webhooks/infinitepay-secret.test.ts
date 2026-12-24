import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { orderDoc, productDoc } from "../support/fixtures"
import { openShop, ORDER_A, PAYMENT_CHECK, type Shop } from "../support/shop"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

const SECRET = "fake-webhook-secret"

let shop: Shop

beforeEach(async () => {
  shop = await openShop(sanity, [productDoc(), orderDoc()])
})

const send = async (query: string) => {
  const { POST } = await import("@/app/api/webhooks/infinitepay/route")
  return POST(
    new NextRequest(
      `https://shop.example.test/api/webhooks/infinitepay${query}`,
      {
        method: "POST",
        body: JSON.stringify({
          order_nsu: ORDER_A.replace(/^order\./, ""),
          transaction_nsu: "txn-1",
          invoice_slug: "slug-1",
        }),
      }
    )
  )
}

const expectUntouched = () => {
  expect(shop.doc(ORDER_A)).toMatchObject({ status: "aguardando_pagamento" })
  expect(shop.doc(ORDER_A).processedEvents ?? []).toEqual([])
  expect(shop.doc("piece-1").inventory).toBe(1)
  expect(shop.events()).toHaveLength(0)
  expect(shop.net.callsTo(PAYMENT_CHECK)).toHaveLength(0)
  expect(shop.emails()).toHaveLength(0)
}

describe("the InfinitePay webhook secret", () => {
  it.each([
    ["no secret", ""],
    ["an empty secret", "?secret="],
    ["a wrong secret", "?secret=wrong-secret"],
    ["a secret with the right start only", `?secret=${SECRET.slice(0, -1)}`],
    ["a secret with something added", `?secret=${SECRET}x`],
  ])("answers 401 to %s and changes nothing", async (_label, query) => {
    const res = await send(query)

    expect(res.status).toBe(401)
    expectUntouched()
  })

  it.each([undefined, "", "   "])(
    "answers 401 to the right-looking secret while the secret is %o on the server",
    async (configured) => {
      vi.stubEnv("INFINITEPAY_WEBHOOK_SECRET", configured)

      const res = await send(`?secret=${configured ?? SECRET}`)

      expect(res.status).toBe(401)
      expectUntouched()
    }
  )

  it("accepts the webhook with the right secret", async () => {
    const res = await send(`?secret=${SECRET}`)

    expect(res.status).toBe(200)
    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.events()).toHaveLength(1)
  })
})
