import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { FAKE_ADDRESS, FAKE_CUSTOMER, productDoc } from "../support/fixtures"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const LINKS = "https://api.checkout.infinitepay.io/links"
const CHECKOUT_URL = "https://checkout.example.test/link"

const input = {
  customer: FAKE_CUSTOMER,
  address: FAKE_ADDRESS,
  productIds: ["piece-1"],
  shippingServiceId: 0,
}

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let orders: typeof import("@lib/orders")

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.spyOn(console, "error")
  fake = createFakeSanity([productDoc()])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(LINKS, () => ({ url: CHECKOUT_URL }))
  orders = await import("@lib/orders")
})

// createOrder does not wait for the customer record.
const customerSaved = () =>
  vi.waitFor(() => expect(fake.docs.all("customer")).toHaveLength(1))

describe("createOrder with pickup", () => {
  it("creates a pending order that holds the piece", async () => {
    const { orderId } = await orders.createOrder(input)
    await customerSaved()

    const order = fake.docs.get(orderId)
    expect(order).toMatchObject({
      status: "aguardando_pagamento",
      number: "CM-1001",
      total: 25,
      payment: { checkoutUrl: CHECKOUT_URL },
    })
    const piece = fake.docs.get("piece-1")
    expect(piece?.reservedBy).toBe(orderId)
    expect(new Date(String(piece?.reservedUntil)).getTime()).toBeGreaterThan(
      Date.now()
    )
    expect(net.calls).toHaveLength(1)
    expect(console.error).not.toHaveBeenCalled()
  })

  it("is refused during a fair, without reserving anything", async () => {
    fake.docs.set({ _id: "fairMode", _type: "fairMode", active: true })

    await expect(orders.createOrder(input)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("feirinha"),
    })

    expect(fake.docs.all("order")).toHaveLength(0)
    expect(fake.docs.get("order.counter")).toBeUndefined()
    expect(fake.docs.get("piece-1")).not.toHaveProperty("reservedBy")
    expect(net.calls).toHaveLength(0)
  })

  it("gives one order when two checkouts race for the same piece", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})

    const results = await Promise.allSettled([
      orders.createOrder(input),
      orders.createOrder(input),
    ])
    await customerSaved()

    const failures = results.flatMap((r) =>
      r.status === "rejected" ? [r.reason] : []
    )
    expect(failures).toHaveLength(1)
    expect(failures[0]).toBeInstanceOf(orders.OrderError)
    expect(failures[0]).toMatchObject({ status: 409 })
    expect(fake.docs.all("order")).toHaveLength(1)
    expect(fake.docs.get("piece-1")?.reservedBy).toBe(
      fake.docs.all("order")[0]._id
    )
  })
})

describe("parseCheckoutInput", () => {
  it("keeps at most 100 characters of the name", () => {
    const { customer } = orders.parseCheckoutInput({
      ...input,
      customer: { ...FAKE_CUSTOMER, name: `Pessoa ${"a".repeat(200)}` },
    })

    expect(customer.name).toHaveLength(100)
  })
})
