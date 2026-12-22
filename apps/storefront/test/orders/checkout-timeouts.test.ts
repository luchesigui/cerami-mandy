import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { LOCAL_PICKUP_OPTION } from "@lib/shipping/types"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { FAKE_ADDRESS, FAKE_CUSTOMER, productDoc } from "../support/fixtures"
import { stubShopEnv } from "../support/mocks"
import { sets, stopper } from "../support/shop"
import {
  endlessBody,
  fakeTimeouts,
  never,
  outcomeAfter,
} from "../support/timeouts"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const LINKS = "https://api.checkout.infinitepay.io/links"
const QUOTE =
  "https://sandbox.melhorenvio.com.br/api/v2/me/shipment/calculate"
const CHECKOUT_URL = "https://checkout.example.test/link"
const THIRTY_MINUTES = 30 * 60_000

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let orders: typeof import("@lib/orders")

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("MELHOR_ENVIO_TOKEN", "fake-token")
  vi.stubEnv("MELHOR_ENVIO_USER_AGENT", "Test shop")
  vi.stubEnv("SHIPPING_ORIGIN_CEP", "01001000")
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  fake = createFakeSanity([productDoc()])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(LINKS, () => ({ url: CHECKOUT_URL }))
  orders = await import("@lib/orders")
})

afterEach(() => {
  vi.useRealTimers()
})

const input = (shippingServiceId = LOCAL_PICKUP_OPTION.id) => ({
  customer: FAKE_CUSTOMER,
  address: FAKE_ADDRESS,
  productIds: ["piece-1"],
  shippingServiceId,
})

const theOrder = () => {
  const [order, ...others] = fake.docs.all("order")
  expect(others).toEqual([])
  return order
}

const expiryOf = (order: { [key: string]: unknown }) =>
  (order.payment as { expiresAt?: string } | undefined)?.expiresAt

const expectFreePiece = () => {
  expect(fake.docs.get("piece-1")).not.toHaveProperty("reservedBy")
  expect(fake.docs.get("piece-1")).not.toHaveProperty("reservedUntil")
}

const linkAsked = () => net.callsTo(LINKS).length === 1

describe("the expiry of a new order", () => {
  it("is written with the reservation, before the payment link", async () => {
    let atLink: unknown
    net.on(LINKS, () => {
      atLink = theOrder().payment
      return { url: CHECKOUT_URL }
    })

    const { expiresAt } = await orders.createOrder(input())

    const order = theOrder()
    expect(atLink).toEqual({ provider: "infinitepay", expiresAt })
    expect(order.payment).toEqual({
      provider: "infinitepay",
      checkoutUrl: CHECKOUT_URL,
      expiresAt,
    })
    expect(fake.docs.get("piece-1")?.reservedUntil).toBe(expiresAt)
    expect(Date.parse(expiresAt) - Date.parse(String(order.createdAt))).toBe(
      THIRTY_MINUTES
    )
  })

  it("is part of the checkout answer", async () => {
    const route = await import("@/app/api/checkout/route")
    const res = await route.POST(
      new NextRequest("https://shop.example.test/api/checkout", {
        method: "POST",
        body: JSON.stringify(input()),
      })
    )

    const order = theOrder()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      orderId: order._id.replace(/^order\./, ""),
      accessToken: order.accessToken,
      expiresAt: expiryOf(order),
    })
    expect(expiryOf(order)).toBeDefined()
    // A slow quote and then a slow link, 8 s each.
    expect(route.maxDuration).toBeGreaterThan(16)
  })

  it("cancels the order when the link cannot be saved", async () => {
    fake.beforeCommit = (mutations) => {
      if (sets(mutations, "payment.checkoutUrl")) {
        throw new Error("write failed")
      }
    }

    await expect(orders.createOrder(input())).rejects.toThrow("write failed")

    expect(theOrder().status).toBe("cancelado")
    expectFreePiece()
  })
})

describe("a provider that never answers", () => {
  it.each([
    ["no answer", () => never()],
    [
      "a body that never ends",
      ({ signal }: { signal: AbortSignal | null }) => endlessBody(signal),
    ],
  ])("cancels the order for %s from InfinitePay", async (_, handler) => {
    fakeTimeouts()
    net.on(LINKS, handler)

    const error = await outcomeAfter(orders.createOrder(input()), linkAsked)

    expect(error).toMatchObject({ status: 502 })
    const order = theOrder()
    expect(order.status).toBe("cancelado")
    expect(expiryOf(order)).toBeDefined()
    expectFreePiece()
  })

  it("leaves no order when the shipping quote hangs", async () => {
    fakeTimeouts()
    net.on(QUOTE, never)

    const error = await outcomeAfter(
      orders.createOrder(input(1)),
      () => net.callsTo(QUOTE).length === 1
    )

    expect(error).toMatchObject({ status: 502 })
    expect(fake.docs.all("order")).toEqual([])
    expectFreePiece()
  })
})

describe("a checkout that stops before the link", () => {
  it("leaves an order that the daily job closes", async () => {
    fakeTimeouts()
    const link = stopper()
    net.on(LINKS, link.stop)

    void orders.createOrder(input())
    await link.reached()

    expect(theOrder().status).toBe("aguardando_pagamento")
    expect(fake.docs.get("piece-1")?.reservedBy).toBe(theOrder()._id)

    vi.setSystemTime(Date.now() + THIRTY_MINUTES + 6 * 60_000)
    const { runExpiredOrdersJob } = await import("@lib/jobs/expired-orders")

    expect(await runExpiredOrdersJob()).toEqual({ closed: 1, failed: 0 })
    expect(theOrder().status).toBe("expirado")
    expectFreePiece()
  })
})
