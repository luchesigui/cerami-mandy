import { beforeEach, describe, expect, it, vi } from "vitest"

import { LOCAL_PICKUP_OPTION } from "@lib/shipping/types"

import {
  FAKE_ADDRESS,
  FAKE_CUSTOMER,
  orderDoc,
  productDoc,
} from "../support/fixtures"
import {
  justBefore,
  minutesFromNow,
  openShop,
  ORDER_A,
  ORDER_B,
  patches,
  patchesAnOrder,
  PAYMENT_CHECK,
  secondOrder,
  sets,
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

let shop: Shop

beforeEach(async () => {
  shop = await openShop(sanity)
})

const INFINITEPAY_LINKS = "https://api.checkout.infinitepay.io/links"

const expired = () => ({
  provider: "infinitepay",
  checkoutUrl: "https://checkout.example.test/link",
  expiresAt: minutesFromNow(-1),
})

// Order A, whose reservation of the piece has just run out, and a draft of the piece.
const overdueA = async (draft = false) => {
  const held = { reservedBy: ORDER_A, reservedUntil: minutesFromNow(-1) }
  shop = await openShop(sanity, [
    productDoc(held),
    ...(draft ? [productDoc({ ...held, _id: "drafts.piece-1" })] : []),
    orderDoc({ payment: expired() }),
  ])
  shop.net.on(INFINITEPAY_LINKS, () => ({
    url: "https://checkout.example.test/b",
  }))
}

const checkoutB = async () => {
  const created = await shop.orders.createOrder({
    customer: FAKE_CUSTOMER,
    address: FAKE_ADDRESS,
    productIds: ["piece-1"],
    shippingServiceId: LOCAL_PICKUP_OPTION.id,
  })
  return created.orderId
}

const sellsPiece = (mutations: Parameters<typeof sets>[0]) =>
  sets(mutations, "soldAt")
const closes = (mutations: Parameters<typeof sets>[0]) =>
  patches(mutations, ORDER_A) && !sets(mutations, "soldAt")

describe("the webhook and the return page at the same moment", () => {
  it("both answer, and the order is paid once", async () => {
    together(shop, patchesAnOrder)

    const [hook, page] = await Promise.all([
      shop.webhook(),
      shop.returnPage(),
    ])

    expect(hook.status).toBe(200)
    expect(page.status).toBe(200)
    expect(page.body.status).toBe("pago")
    expect(shop.doc(ORDER_A)).toMatchObject({
      status: "pago",
      processedEvents: ["txn-1"],
    })
    expect(shop.events()).toHaveLength(1)
    expect(shop.events()[0]).toMatchObject({ status: "resolvido" })
    expect(shop.confirmations()).toHaveLength(1)
    expect(shop.sales()).toHaveLength(1)
    expect(shop.alerts()).toHaveLength(0)
  })
})

describe("two late payments for the same piece", () => {
  it("make one order paid and the other a conflict", async () => {
    shop = await openShop(sanity, [
      productDoc(),
      orderDoc({ status: "expirado" }),
      secondOrder({ status: "expirado" }),
    ])
    together(shop, patchesAnOrder)

    const responses = await Promise.all([
      shop.webhook({ order: ORDER_A, nsu: "txn-a" }),
      shop.webhook({ order: ORDER_B, nsu: "txn-b" }),
    ])

    expect(responses.map((res) => res.status)).toEqual([200, 200])
    expect(
      [shop.doc(ORDER_A).status, shop.doc(ORDER_B).status].sort()
    ).toEqual(["pago", "pago_conflito"])
    expect(shop.doc("piece-1").inventory).toBe(0)
    expect(shop.confirmations()).toHaveLength(1)
    expect(shop.sales()).toHaveLength(1)
    expect(shop.alerts()).toHaveLength(1)
  })
})

describe("another customer reserving while a late payment is confirmed", () => {
  it.each([false, true])(
    "keeps the new reservation and flags the payment (draft: %s)",
    async (draft) => {
      await overdueA(draft)
      let orderB = ""
      justBefore(shop, sellsPiece, async () => {
        orderB = await checkoutB()
      })

      expect((await shop.webhook()).status).toBe(200)

      expect(shop.doc(ORDER_A).status).toBe("pago_conflito")
      expect(shop.doc("piece-1")).toMatchObject({
        inventory: 1,
        reservedBy: orderB,
      })
      if (draft) {
        expect(shop.doc("drafts.piece-1").reservedBy).toBe(orderB)
      }
      expect(shop.alerts()).toHaveLength(1)
    }
  )

  it("refuses the checkout when the payment is saved first", async () => {
    await overdueA()
    justBefore(
      shop,
      (mutations) =>
        mutations.some(
          (m) =>
            "create" in m && (m.create as { _type: string })._type === "order"
        ),
      () => shop.webhook()
    )

    await expect(checkoutB()).rejects.toMatchObject({ status: 409 })

    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.doc("piece-1").inventory).toBe(0)
    expect(shop.fake.docs.all("order")).toHaveLength(1)
  })
})

describe("a piece draft deleted while the payment is saved", () => {
  it("does not keep the order from being paid", async () => {
    shop.fake.docs.set(productDoc({ _id: "drafts.piece-1" }))
    justBefore(shop, sellsPiece, async () =>
      shop.fake.docs.delete("drafts.piece-1")
    )

    expect((await shop.webhook()).status).toBe(200)

    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.doc("piece-1").inventory).toBe(0)
    expect(shop.fake.docs.get("drafts.piece-1")).toBeUndefined()
  })
})

describe("expiry racing with the payment of the same order", () => {
  it("lets a payment through that arrives while the order expires", async () => {
    await overdueA()
    justBefore(shop, sellsPiece, () => shop.returnPage({}))

    expect((await shop.webhook()).status).toBe(200)

    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.doc("piece-1").inventory).toBe(0)
    expect(shop.confirmations()).toHaveLength(1)
  })

  it("does not expire an order that was paid meanwhile", async () => {
    await overdueA(true)
    justBefore(shop, closes, () => shop.webhook())

    const page = await shop.returnPage({})

    expect(page.status).toBe(200)
    expect(page.body.status).toBe("pago")
    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.doc("piece-1")).toMatchObject({ inventory: 0 })
    expect(shop.doc("drafts.piece-1").inventory).toBe(0)
  })

  it.each([false, true])(
    "leaves alone a reservation made while the order expires (draft: %s)",
    async (draft) => {
      await overdueA(draft)
      let orderB = ""
      justBefore(shop, closes, async () => {
        orderB = await checkoutB()
      })

      await shop.orders.closeOrder(ORDER_A, "expirado")

      expect(shop.doc(ORDER_A).status).toBe("expirado")
      expect(shop.doc("piece-1").reservedBy).toBe(orderB)
      if (draft) {
        expect(shop.doc("drafts.piece-1").reservedBy).toBe(orderB)
      }
    }
  )

  it("checks a draft it releases without releasing its published piece", async () => {
    await overdueA(true)
    shop.fake.docs.update("piece-1", { reservedBy: undefined })
    let orderB = ""
    justBefore(shop, closes, async () => {
      orderB = await checkoutB()
    })

    await shop.orders.closeOrder(ORDER_A, "expirado")

    expect(shop.doc("drafts.piece-1").reservedBy).toBe(orderB)
    expect(shop.doc(ORDER_A).status).toBe("expirado")
  })
})

describe("a write that keeps losing", () => {
  const alwaysChanged = () => {
    const lost = vi.fn()
    shop.fake.beforeCommit = (mutations) => {
      if (!patchesAnOrder(mutations)) return
      lost()
      shop.fake.docs.update(ORDER_A, {})
    }
    return lost
  }

  it("asks for the webhook again and keeps the event pending", async () => {
    const lost = alwaysChanged()

    expect((await shop.webhook()).status).toBe(400)

    expect(lost).toHaveBeenCalledTimes(5)
    expect(shop.events()[0]).toMatchObject({ status: "pendente", attempts: 1 })
    expect(shop.events()[0].lastError).toContain("RevisionConflictError")
    expect(shop.doc(ORDER_A).status).toBe("aguardando_pagamento")
    expect(shop.emails()).toHaveLength(0)
  })

  it("still shows the order on the return page", async () => {
    alwaysChanged()

    const page = await shop.returnPage()

    expect(page.status).toBe(200)
    expect(page.body.status).toBe("aguardando_pagamento")
  })

  it("gets through when the conflict passes", async () => {
    let conflicts = 0
    shop.fake.beforeCommit = (mutations) => {
      if (patchesAnOrder(mutations) && conflicts++ < 4) {
        shop.fake.docs.update(ORDER_A, {})
      }
    }

    expect((await shop.webhook()).status).toBe(200)

    expect(shop.doc(ORDER_A).status).toBe("pago")
  })
})

describe("the return page when something fails", () => {
  it.each([
    [
      "InfinitePay answers with an error",
      () => new Response("{}", { status: 500 }),
    ],
    [
      "the request fails",
      () => {
        throw new TypeError("network failure")
      },
    ],
  ])("shows the order when %s", async (_label, answer) => {
    shop.net.on(PAYMENT_CHECK, answer)

    const page = await shop.returnPage()

    expect(page.status).toBe(200)
    expect(page.body.status).toBe("aguardando_pagamento")
  })

  it("shows the order when it cannot be expired", async () => {
    await overdueA()
    shop.fake.beforeCommit = () => {
      throw new Error("save failed")
    }

    const page = await shop.returnPage({})

    expect(page.status).toBe(200)
    expect(page.body.status).toBe("aguardando_pagamento")
  })
})
