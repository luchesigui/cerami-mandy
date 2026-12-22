import { beforeEach, describe, expect, it, vi } from "vitest"

import { orderDoc, productDoc } from "../support/fixtures"
import {
  idempotencyKey,
  minutesFromNow,
  openShop,
  ORDER_A,
  ORDER_B,
  PAYMENT_CHECK,
  RESEND,
  secondOrder,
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

const event = () => {
  expect(shop.events()).toHaveLength(1)
  return shop.events()[0]
}

const withStatus = async (status: string) => {
  shop = await openShop(sanity, [productDoc(), orderDoc({ status })])
}

const expectUnsold = () => {
  expect(shop.doc("piece-1").inventory).toBe(1)
  expect(shop.confirmations()).toHaveLength(0)
  expect(shop.sales()).toHaveLength(0)
}

describe("a webhook whose payment is not confirmed yet", () => {
  beforeEach(() => {
    shop.net.on(PAYMENT_CHECK, () => ({ success: true, paid: false }))
  })

  it("is stored and answered so that it is sent again", async () => {
    expect((await shop.webhook()).status).toBe(400)
    expect((await shop.webhook()).status).toBe(400)

    expect(event()).toMatchObject({
      orderId: ORDER_A,
      orderNumber: "CM-1001",
      transactionNsu: "txn-1",
      slug: "slug-1",
      source: "webhook",
      status: "pendente",
      attempts: 2,
      lastError: "payment_check: not paid",
    })
    expect(shop.doc(ORDER_A).status).toBe("aguardando_pagamento")
    expect(shop.emails()).toHaveLength(0)
  })

  it.each([
    [
      "InfinitePay answers with an error",
      () => new Response("{}", { status: 500 }),
      "responded 500",
    ],
    [
      "the request fails",
      () => {
        throw new TypeError("network failure")
      },
      "TypeError",
    ],
  ])("is sent again when %s", async (_label, answer, name) => {
    shop.net.on(PAYMENT_CHECK, answer)

    expect((await shop.webhook()).status).toBe(400)

    expect(event()).toMatchObject({ status: "pendente", attempts: 1 })
    expect(event().lastError).toContain(name)
    expectUnsold()
  })

  it("writes nothing and alerts nobody from the return page", async () => {
    const page = await shop.returnPage()

    expect(page.status).toBe(200)
    expect(page.body.status).toBe("aguardando_pagamento")
    expect(shop.events()).toHaveLength(0)
    expect(shop.emails()).toHaveLength(0)
  })

  it("tries again the alert of an event already flagged", async () => {
    await shop.webhook()
    shop.fake.docs.update(String(event()._id), {
      status: "atencao",
      outcome: "inconclusive",
    })

    expect((await shop.webhook()).status).toBe(400)
    expect((await shop.webhook()).status).toBe(400)

    expect(shop.alerts()).toHaveLength(1)
    expect(event().alertSentAt).toBeDefined()
  })
})

describe("a confirmed payment", () => {
  it("pays the order once, however often the webhook comes", async () => {
    for (let time = 0; time < 3; time++) {
      expect((await shop.webhook()).status).toBe(200)
    }

    expect(shop.doc(ORDER_A)).toMatchObject({
      status: "pago",
      processedEvents: ["txn-1"],
      payment: { transactionNsu: "txn-1", paidAmount: 25 },
    })
    expect(shop.doc("piece-1").inventory).toBe(0)
    expect(event()).toMatchObject({ status: "resolvido", outcome: "paid" })
    expect(shop.confirmations()).toHaveLength(1)
    expect(shop.sales()).toHaveLength(1)
    expect(shop.alerts()).toHaveLength(0)
    expect(shop.net.callsTo(PAYMENT_CHECK)).toHaveLength(1)
  })

  it("writes the payment of an order that has no payment data yet", async () => {
    const { payment: _none, ...withoutPayment } = orderDoc()
    shop = await openShop(sanity, [
      productDoc(),
      withoutPayment as ReturnType<typeof orderDoc>,
    ])

    expect((await shop.webhook()).status).toBe(200)

    expect(shop.doc(ORDER_A)).toMatchObject({
      status: "pago",
      payment: { transactionNsu: "txn-1", slug: "slug-1" },
    })
  })

  it("pays an expired order whose piece is still free", async () => {
    await withStatus("expirado")

    expect((await shop.webhook()).status).toBe(200)

    expect(shop.doc(ORDER_A).status).toBe("pago")
  })

  it("closes a pending event of a transaction the order already has", async () => {
    shop.net.on(PAYMENT_CHECK, () => ({ success: true, paid: false }))
    await shop.webhook()
    shop.fake.docs.update(ORDER_A, {
      status: "pago",
      processedEvents: ["txn-1"],
    })
    shop.net.calls.length = 0

    expect((await shop.webhook()).status).toBe(200)

    expect(event()).toMatchObject({ status: "resolvido", outcome: "recorded" })
    expect(shop.net.calls).toHaveLength(0)
  })
})

describe("money that cannot make the order paid", () => {
  const expectAlert = (outcome: string) => {
    expect(event()).toMatchObject({ status: "atencao", outcome })
    expect(event().alertSentAt).toBeDefined()
    expect(shop.alerts()).toHaveLength(1)
    const [alert] = shop.alerts()
    expect(idempotencyKey(alert)).toBe(
      `payment-alert/${event()._id}/${outcome}`
    )
    expect((alert.body as { html: string }).html).toContain("txn-1")
  }

  const twice = async () => {
    expect((await shop.webhook()).status).toBe(200)
    expect((await shop.webhook()).status).toBe(200)
  }

  it("flags a piece sold to someone else", async () => {
    shop.fake.docs.update("piece-1", { inventory: 0 })
    const piece = shop.doc("piece-1")

    await twice()

    expect(shop.doc(ORDER_A)).toMatchObject({
      status: "pago_conflito",
      conflictNote: expect.stringContaining("Copo de teste"),
    })
    expect(shop.doc("piece-1")).toEqual(piece)
    expectAlert("conflict")
    expect(shop.confirmations()).toHaveLength(0)
  })

  it("leaves a live reservation of another order alone", async () => {
    shop.fake.docs.update("piece-1", {
      reservedBy: ORDER_B,
      reservedUntil: minutesFromNow(10),
    })
    const piece = shop.doc("piece-1")

    await twice()

    expect(shop.doc(ORDER_A).status).toBe("pago_conflito")
    expect(shop.doc("piece-1")).toEqual(piece)
    expectAlert("conflict")
  })

  it.each(["cancelado", "enviado"])(
    "flags a payment for an order that is %s",
    async (status) => {
      await withStatus(status)

      await twice()

      expect(shop.doc(ORDER_A)).toMatchObject({
        status,
        processedEvents: ["txn-1"],
      })
      expectAlert("not_payable")
      expectUnsold()
    }
  )

  it("flags a second transaction on a paid order", async () => {
    await shop.webhook()
    const { payment } = shop.doc(ORDER_A)

    expect((await shop.webhook({ nsu: "txn-2" })).status).toBe(200)

    expect(shop.doc(ORDER_A)).toMatchObject({
      status: "pago",
      payment,
      processedEvents: ["txn-1", "txn-2"],
    })
    expect(shop.events().map((e) => e.outcome).sort()).toEqual([
      "not_payable",
      "paid",
    ])
    expect(shop.alerts()).toHaveLength(1)
    expect(shop.confirmations()).toHaveLength(1)
  })

  it("flags an amount below the total", async () => {
    shop.net.on(PAYMENT_CHECK, () => ({
      success: true,
      paid: true,
      amount: 100,
    }))

    await twice()

    expect(shop.doc(ORDER_A).status).toBe("aguardando_pagamento")
    expectAlert("underpaid")
    expectUnsold()
  })

  it("keeps the status the owner gave to the event", async () => {
    shop.net.on(PAYMENT_CHECK, () => ({
      success: true,
      paid: true,
      amount: 100,
    }))
    await shop.webhook()
    shop.fake.docs.update(String(event()._id), { status: "resolvido" })

    await shop.webhook()
    await shop.returnPage()

    expect(event().status).toBe("resolvido")
    expect(shop.alerts()).toHaveLength(1)
  })

  it("is alerted by the next webhook when the email failed", async () => {
    await withStatus("cancelado")
    shop.net.on(RESEND, () => new Response("{}", { status: 500 }))

    expect((await shop.webhook()).status).toBe(200)
    expect(event()).not.toHaveProperty("alertSentAt")

    shop.net.on(RESEND, () => ({ id: "fake" }))
    await shop.webhook()
    await shop.webhook()

    expect(shop.alerts()).toHaveLength(2)
    expect(event().alertSentAt).toBeDefined()
  })

  it("is answered normally when the email request throws", async () => {
    await withStatus("cancelado")
    shop.net.on(RESEND, () => {
      throw new TypeError("network failure")
    })

    expect((await shop.webhook()).status).toBe(200)
    expect((await shop.returnPage()).status).toBe(200)
  })
})

describe("a webhook that cannot be confirmed at all", () => {
  it.each([
    ["without a slug", { slug: "" }, "incomplete"],
    ["without a transaction", { nsu: "" }, "incomplete"],
    ["for an unknown order", { order: ORDER_B }, "unknown_order"],
  ])("goes to the owner once when it comes %s", async (_l, report, outcome) => {
    expect((await shop.webhook(report)).status).toBe(200)
    expect((await shop.webhook(report)).status).toBe(200)

    expect(event()).toMatchObject({ status: "atencao", outcome })
    expect(shop.alerts()).toHaveLength(1)
    expect(shop.net.callsTo(PAYMENT_CHECK)).toHaveLength(0)
    expectUnsold()
  })

  it("is resolved when the complete one arrives", async () => {
    await shop.webhook({ slug: "" })

    expect((await shop.webhook()).status).toBe(200)

    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(event()).toMatchObject({
      status: "resolvido",
      outcome: "paid",
      slug: "slug-1",
    })
  })

  it("asks again when it cannot even be stored", async () => {
    shop.fake.beforeCommit = () => {
      throw new Error("save failed")
    }

    await expect(shop.webhook()).rejects.toThrow("save failed")
  })

  it("keeps a second report for the same unknown order apart", async () => {
    shop = await openShop(sanity, [productDoc(), secondOrder()])

    await shop.webhook({ order: ORDER_A })
    await shop.webhook({ order: ORDER_B })

    expect(shop.doc(ORDER_B).status).toBe("aguardando_pagamento")
    expect(shop.events().map((e) => e.outcome).sort()).toEqual([
      "other_order",
      "unknown_order",
    ])
  })
})
