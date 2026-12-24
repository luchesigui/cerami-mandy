import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { FAKE_ADDRESS, FAKE_CUSTOMER, productDoc } from "../support/fixtures"
import { MELHOR_ENVIO, stubMelhorEnvioEnv } from "../support/melhor-envio"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const LINKS = "https://api.checkout.infinitepay.io/links"
const CARRIER_SERVICE_ID = 1
const FREIGHT = 20

type LinkBody = { items: { price: number; quantity: number; description: string }[] }

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>

beforeEach(() => {
  vi.resetModules()
  stubShopEnv()
  stubMelhorEnvioEnv()
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  fake = createFakeSanity([
    productDoc(),
    productDoc({
      _id: "piece-sold",
      title: "Caneca vendida",
      slug: { _type: "slug", current: "caneca-vendida" },
      inventory: 0,
    }),
  ])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(LINKS, () => ({ url: "https://checkout.example.test/link" }))
  net.on(MELHOR_ENVIO.calculate, () => [
    {
      id: CARRIER_SERVICE_ID,
      name: "PAC",
      price: "20.00",
      custom_price: "20.00",
      delivery_time: 5,
      custom_delivery_time: 5,
      company: { name: "Correios" },
    },
  ])
})

const body = (overrides: Record<string, unknown> = {}) => ({
  customer: { ...FAKE_CUSTOMER },
  address: { ...FAKE_ADDRESS },
  productIds: ["piece-1"],
  shippingServiceId: CARRIER_SERVICE_ID,
  ...overrides,
})

const checkout = async (payload: unknown) => {
  const { POST } = await import("@/app/api/checkout/route")
  const res = await POST(
    new NextRequest("https://shop.example.test/api/checkout", {
      method: "POST",
      headers: { "x-real-ip": "192.0.2.10" },
      body: JSON.stringify(payload),
    })
  )
  return { status: res.status, body: await res.json() }
}

const orders = () => fake.docs.all("order")
const linkBodies = () => net.callsTo(LINKS).map((call) => call.body as LinkBody)
const linkTotalCents = (link: LinkBody) =>
  link.items.reduce((sum, item) => sum + item.price * item.quantity, 0)
const toCents = (value: unknown) => Math.round(Number(value) * 100)

describe("a checkout with a carrier", () => {
  it("records subtotal, freight and total that add up to the payment link", async () => {
    const res = await checkout(body())

    expect(res.status).toBe(200)
    expect(orders()).toHaveLength(1)
    const [order] = orders()
    expect(order).toMatchObject({
      status: "aguardando_pagamento",
      subtotal: 25,
      shippingTotal: FREIGHT,
      total: 25 + FREIGHT,
      shipping: { serviceId: CARRIER_SERVICE_ID, price: FREIGHT },
    })
    expect(toCents(order.subtotal) + toCents(order.shippingTotal)).toBe(
      toCents(order.total)
    )
    expect(net.callsTo(MELHOR_ENVIO.calculate)).toHaveLength(1)
    const links = linkBodies()
    expect(links).toHaveLength(1)
    expect(links[0].items.map((item) => item.price)).toEqual([2500, 2000])
    expect(linkTotalCents(links[0])).toBe(toCents(order.total))
  })

  it("offers the carrier and the pickup in the freight quote", async () => {
    const { POST } = await import("@/app/api/frete/route")
    const res = await POST(
      new NextRequest("https://shop.example.test/api/frete", {
        method: "POST",
        body: JSON.stringify({ cep: "01001-000", productIds: ["piece-1"] }),
      })
    )

    expect(res.status).toBe(200)
    const answer = (await res.json()) as {
      options: { id: number; price: number }[]
    }
    expect(answer.options.map(({ id, price }) => ({ id, price }))).toEqual([
      { id: 0, price: 0 },
      { id: CARRIER_SERVICE_ID, price: FREIGHT },
    ])
  })

  it("refuses a carrier that the quote no longer offers", async () => {
    const res = await checkout(body({ shippingServiceId: 99 }))

    expect(res.status).toBe(409)
    expect(orders()).toHaveLength(0)
    expect(fake.docs.get("piece-1")).not.toHaveProperty("reservedBy")
    expect(net.callsTo(LINKS)).toHaveLength(0)
  })
})

describe("a pickup checkout", () => {
  it("charges no freight and sends no freight line to the payment link", async () => {
    const res = await checkout(body({ shippingServiceId: 0 }))

    expect(res.status).toBe(200)
    const [order] = orders()
    expect(order).toMatchObject({ subtotal: 25, shippingTotal: 0, total: 25 })
    expect(net.callsTo(MELHOR_ENVIO.calculate)).toHaveLength(0)
    expect(linkTotalCents(linkBodies()[0])).toBe(2500)
  })
})

describe("the same piece repeated in the checkout list", () => {
  it("is charged once", async () => {
    const res = await checkout(
      body({ productIds: ["piece-1", "piece-1"], shippingServiceId: 0 })
    )

    expect(res.status).toBe(200)
    expect(orders()).toHaveLength(1)
    const [order] = orders()
    expect(order.items).toHaveLength(1)
    expect(order).toMatchObject({ subtotal: 25, total: 25 })
    expect(linkBodies()[0].items).toHaveLength(1)
    expect(linkTotalCents(linkBodies()[0])).toBe(2500)
  })
})

describe("a sold piece", () => {
  it("is refused by the checkout, with no order and no reservation", async () => {
    const before = fake.docs.get("piece-sold")

    const res = await checkout(
      body({ productIds: ["piece-sold"], shippingServiceId: 0 })
    )

    expect(res.status).toBe(409)
    expect(orders()).toHaveLength(0)
    expect(fake.docs.all("order")).toEqual([])
    expect(fake.docs.get("order.counter")).toBeUndefined()
    expect(fake.docs.get("piece-sold")).toEqual(before)
    expect(fake.docs.get("piece-sold")).not.toHaveProperty("reservedBy")
    expect(net.callsTo(LINKS)).toHaveLength(0)
  })

  it("stops the whole checkout when it is in the bag with a free piece", async () => {
    const res = await checkout(
      body({ productIds: ["piece-1", "piece-sold"], shippingServiceId: 0 })
    )

    expect(res.status).toBe(409)
    expect(orders()).toHaveLength(0)
    expect(fake.docs.get("piece-1")).not.toHaveProperty("reservedBy")
  })
})

describe("checkout data validation", () => {
  const invalid: [string, Record<string, unknown>, string][] = [
    ["CPF", { customer: { ...FAKE_CUSTOMER, cpf: "111.111.111-11" } }, "CPF"],
    ["CPF with wrong check digits", { customer: { ...FAKE_CUSTOMER, cpf: "123.456.789-00" } }, "CPF"],
    ["CEP", { address: { ...FAKE_ADDRESS, cep: "0100" } }, "CEP"],
    ["email", { customer: { ...FAKE_CUSTOMER, email: "cliente-sem-arroba" } }, "e-mail"],
    ["phone", { customer: { ...FAKE_CUSTOMER, phone: "1234" } }, "telefone"],
    ["name without surname", { customer: { ...FAKE_CUSTOMER, name: "Pessoa" } }, "nome completo"],
    ["street", { address: { ...FAKE_ADDRESS, street: "" } }, "rua"],
    ["number", { address: { ...FAKE_ADDRESS, number: " " } }, "número"],
    ["neighborhood", { address: { ...FAKE_ADDRESS, neighborhood: "" } }, "bairro"],
    ["city", { address: { ...FAKE_ADDRESS, city: "" } }, "cidade"],
    ["state", { address: { ...FAKE_ADDRESS, state: "XX" } }, "UF"],
    ["empty bag", { productIds: [] }, "peças"],
  ]

  it.each(invalid)(
    "refuses an invalid %s with 400, no order and no payment link",
    async (_label, change, problem) => {
      const res = await checkout(body(change))

      expect(res.status).toBe(400)
      expect(res.body.error).toContain(problem)
      expect(orders()).toHaveLength(0)
      expect(fake.docs.get("piece-1")).not.toHaveProperty("reservedBy")
      expect(net.calls).toHaveLength(0)
    }
  )

  it("accepts the same data when every field is valid", async () => {
    const res = await checkout(body())

    expect(res.status).toBe(200)
    expect(orders()).toHaveLength(1)
  })
})
