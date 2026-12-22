import { beforeEach, describe, expect, it, vi } from "vitest"

import { orderDoc, productDoc } from "../support/fixtures"
import {
  justBefore,
  minutesFromNow,
  openShop,
  ORDER_A,
  ORDER_B,
  patchesAnOrder,
  secondOrder,
  type Shop,
} from "../support/shop"
import type { FakeDocInput } from "../support/fake-sanity"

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

const held = () =>
  productDoc({ reservedBy: ORDER_A, reservedUntil: minutesFromNow(-10) })

const expiring = (inMinutes: number): FakeDocInput =>
  orderDoc({
    payment: {
      provider: "infinitepay",
      expiresAt: minutesFromNow(inMinutes),
    },
  })

// An order from before every order had an expiry.
const withoutExpiry = (minutesAgo: number): FakeDocInput => {
  const { payment: _payment, ...order } = orderDoc({
    createdAt: minutesFromNow(-minutesAgo),
  })
  return order as FakeDocInput
}

const open = async (...docs: FakeDocInput[]) => {
  shop = await openShop(sanity, docs)
}

const run = async () =>
  (await import("@lib/jobs/expired-orders")).runExpiredOrdersJob()

const status = (id = ORDER_A) => shop.doc(id).status

describe("the expired orders job", () => {
  it("closes an order expired for more than 5 minutes, silently", async () => {
    await open(held(), expiring(-6))

    expect(await run()).toEqual({ closed: 1, failed: 0 })

    expect(status()).toBe("expirado")
    expect(shop.doc("piece-1")).not.toHaveProperty("reservedBy")
    expect(shop.net.calls).toEqual([])
    expect(await run()).toEqual({ closed: 0, failed: 0 })
  })

  it("waits out the first 5 minutes", async () => {
    await open(held(), expiring(-4))

    expect(await run()).toEqual({ closed: 0, failed: 0 })
    expect(status()).toBe("aguardando_pagamento")
  })

  it("closes an old order without an expiry after an hour", async () => {
    await open(held(), withoutExpiry(61))

    expect(await run()).toEqual({ closed: 1, failed: 0 })
    expect(status()).toBe("expirado")
    expect(shop.doc("piece-1")).not.toHaveProperty("reservedBy")
  })

  it("leaves a recent order without an expiry", async () => {
    await open(held(), withoutExpiry(59))

    expect(await run()).toEqual({ closed: 0, failed: 0 })
  })

  it("ignores drafts and orders that no longer wait", async () => {
    await open(
      { ...expiring(-60), _id: `drafts.${ORDER_A}` },
      secondOrder({ status: "pago", payment: undefined, createdAt: "2020" })
    )

    expect(await run()).toEqual({ closed: 0, failed: 0 })
    expect(status(`drafts.${ORDER_A}`)).toBe("aguardando_pagamento")
    expect(status(ORDER_B)).toBe("pago")
  })

  it("closes 100 per run, the oldest first", async () => {
    const id = (n: number) =>
      `order.00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
    await open(
      ...Array.from({ length: 101 }, (_, n) =>
        orderDoc({
          _id: id(n),
          items: [],
          // The last one in the store is the oldest.
          createdAt: minutesFromNow(-200 - n),
          payment: { expiresAt: minutesFromNow(-100) },
        })
      )
    )

    expect(await run()).toEqual({ closed: 100, failed: 0 })
    expect(status(id(0))).toBe("aguardando_pagamento")
    expect(status(id(100))).toBe("expirado")
  })

  it("goes on after an order that cannot be closed", async () => {
    await open(
      expiring(-20),
      secondOrder({
        items: [],
        payment: { expiresAt: minutesFromNow(-10) },
      })
    )
    let writes = 0
    shop.fake.beforeCommit = () => {
      if (++writes === 1) throw new Error("write failed")
    }

    expect(await run()).toEqual({ closed: 1, failed: 1 })
    expect([status(ORDER_A), status(ORDER_B)].sort()).toEqual([
      "aguardando_pagamento",
      "expirado",
    ])
  })

  it("gives way to a payment confirmed while it closes", async () => {
    await open(held(), expiring(-6))
    justBefore(shop, patchesAnOrder, () => shop.webhook())

    expect(await run()).toEqual({ closed: 0, failed: 0 })
    expect(status()).toBe("pago")
    expect(shop.doc("piece-1").inventory).toBe(0)
  })

  it("lets a payment through that it closed under", async () => {
    await open(held(), expiring(-6))
    let closed: unknown
    justBefore(shop, patchesAnOrder, async () => {
      closed = await run()
    })

    await shop.webhook()

    expect(closed).toEqual({ closed: 1, failed: 0 })
    expect(status()).toBe("pago")
    expect(shop.doc("piece-1").inventory).toBe(0)
  })
})
