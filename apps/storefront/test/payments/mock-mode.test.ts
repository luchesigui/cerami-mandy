import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import {
  FAKE_ADDRESS,
  FAKE_CUSTOMER,
  orderDoc,
  productDoc,
} from "../support/fixtures"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const input = {
  customer: FAKE_CUSTOMER,
  address: FAKE_ADDRESS,
  productIds: ["piece-1"],
  shippingServiceId: 0,
}

const MOCK_HINT = { transactionNsu: "mock-transaction", slug: "mock-2500" }

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>

beforeEach(() => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("INFINITEPAY_MOCK", "true")
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  fake = createFakeSanity([productDoc()])
  sanity.client = fake.client
  net = createFakeFetch()
})

// The dataset is read when the modules load, so it is stubbed before importing.
async function load(dataset?: string) {
  if (dataset !== undefined) {
    vi.stubEnv("NEXT_PUBLIC_SANITY_DATASET", dataset)
  }
  return {
    orders: await import("@lib/orders"),
    payments: await import("@lib/payments/infinitepay"),
    checkoutPage: await import("@/app/api/dev/infinitepay-checkout/route"),
  }
}

const mockCheckoutRequest = () =>
  new NextRequest(
    "https://shop.example.test/api/dev/infinitepay-checkout?amount=2500&redirect=https://shop.example.test/pedido/x"
  )

describe.each([
  ["unset", undefined],
  ["production", "production"],
  ["production between spaces", " production "],
])("test payments with the dataset %s", (_label, dataset) => {
  it("refuse the checkout before anything is written or sent", async () => {
    const { orders } = await load(dataset)
    const writes = vi.fn()
    fake.beforeCommit = writes

    const attempt = orders.createOrder(input)

    await expect(attempt).rejects.toBeInstanceOf(orders.OrderError)
    await expect(attempt).rejects.toMatchObject({
      status: 503,
      message:
        "O pagamento está indisponível no momento. Tente novamente mais tarde.",
    })
    expect(writes).not.toHaveBeenCalled()
    expect(net.calls).toHaveLength(0)
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("set NEXT_PUBLIC_SANITY_DATASET")
    )
  })

  it("do not pay an order that is waiting for payment", async () => {
    const { orders } = await load(dataset)
    const { _id } = fake.docs.set(orderDoc())
    const order = await orders.getOrder(_id)
    if (!order) throw new Error("order fixture is missing")
    const writes = vi.fn()
    fake.beforeCommit = writes

    await orders.confirmPayment(order, MOCK_HINT)

    expect(fake.docs.get(_id)?.status).toBe("aguardando_pagamento")
    expect(fake.docs.get("piece-1")?.inventory).toBe(1)
    expect(writes).not.toHaveBeenCalled()
    expect(net.calls).toHaveLength(0)
  })

  it("have no mock checkout page and no payment link", async () => {
    const { payments, checkoutPage } = await load(dataset)

    expect((await checkoutPage.GET(mockCheckoutRequest())).status).toBe(404)
    await expect(
      payments.createCheckoutLink({
        orderNsu: "x",
        items: [{ description: "Copo", priceCents: 2500 }],
        customer: FAKE_CUSTOMER,
        address: FAKE_ADDRESS,
        redirectUrl: "https://shop.example.test/pedido/x",
      })
    ).rejects.toBeInstanceOf(payments.PaymentProviderError)
    expect(net.calls).toHaveLength(0)
  })
})

describe("test payments with a development dataset", () => {
  it("create an order with the mock checkout link and pay it", async () => {
    const { orders, checkoutPage } = await load("development")

    const { orderId } = await orders.createOrder(input)
    await vi.waitFor(() => expect(fake.docs.all("customer")).toHaveLength(1))
    const order = await orders.getOrder(orderId)
    if (!order) throw new Error("order was not created")
    expect(order.payment?.checkoutUrl).toContain("/api/dev/infinitepay-checkout")
    expect((await checkoutPage.GET(mockCheckoutRequest())).status).toBe(303)

    await orders.confirmPayment(order, MOCK_HINT)

    expect(fake.docs.get(orderId)?.status).toBe("pago")
    expect(net.calls).toHaveLength(0)
  })
})

describe("INFINITEPAY_MOCK on the production deploy", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "production")
  })

  it("is ignored: the checkout uses InfinitePay", async () => {
    const { orders, checkoutPage } = await load("production")
    net.on("https://api.checkout.infinitepay.io/links", () => ({
      url: "https://checkout.example.test/link",
    }))

    const { orderId } = await orders.createOrder(input)
    await vi.waitFor(() => expect(fake.docs.all("customer")).toHaveLength(1))

    expect(fake.docs.get(orderId)).toMatchObject({
      payment: { checkoutUrl: "https://checkout.example.test/link" },
    })
    expect((await checkoutPage.GET(mockCheckoutRequest())).status).toBe(404)
  })

  it("does not accept or forward a mock transaction", async () => {
    const { payments } = await load("production")

    await expect(
      payments.checkPayment({ orderNsu: "x", ...MOCK_HINT })
    ).resolves.toMatchObject({ paid: false })
    expect(net.calls).toHaveLength(0)
  })
})
