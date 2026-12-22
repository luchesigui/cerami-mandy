import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { orderDoc, productDoc } from "../support/fixtures"
import {
  CART_ID,
  LABEL_URL,
  MELHOR_ENVIO,
  TRACKING,
  carrierShipping,
  onMelhorEnvio,
  stubMelhorEnvioEnv,
} from "../support/melhor-envio"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const SECRET = "fake-label-admin-secret"
const WEBHOOK_SECRET = "fake-webhook-secret"
const UUID = "00000000-0000-4000-8000-000000000001"

const order = (status = "pago") =>
  orderDoc({ status, shipping: carrierShipping })

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let route: typeof import("@/app/api/pedidos/[id]/etiqueta/route")

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("LABEL_ADMIN_SECRET", SECRET)
  vi.stubEnv("INFINITEPAY_WEBHOOK_SECRET", WEBHOOK_SECRET)
  stubMelhorEnvioEnv()
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  fake = createFakeSanity([productDoc({ inventory: 0 }), order()])
  sanity.client = fake.client
  net = createFakeFetch()
  onMelhorEnvio(net)
  route = await import("@/app/api/pedidos/[id]/etiqueta/route")
})

async function post(
  id: string,
  { authorization = `Bearer ${SECRET}`, query = "" } = {}
) {
  const request = new NextRequest(
    `https://shop.example.test/api/pedidos/${id}/etiqueta${query}`,
    {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }
  )
  const response = await route.POST(request, {
    params: Promise.resolve({ id }),
  })
  return { status: response.status, body: await response.json() }
}

describe("shipping labels through the route", () => {
  it("are refused by the route with 409", async () => {
    fake.docs.set(order("aguardando_pagamento"))

    expect((await post(UUID)).status).toBe(409)
    expect(net.calls).toHaveLength(0)
  })

  it("are bought through the route by order number, then refused", async () => {
    const first = await post("CM-1001")

    expect(first).toEqual({
      status: 200,
      body: {
        ok: true,
        result: {
          cartId: CART_ID,
          status: "paid",
          labelUrl: LABEL_URL,
          trackingCode: TRACKING,
        },
      },
    })
    expect((await post(UUID)).status).toBe(409)
    expect(net.callsTo(MELHOR_ENVIO.cart)).toHaveLength(1)
  })
})

describe("label route authentication", () => {
  let reads: number

  beforeEach(() => {
    reads = 0
    fake.beforeFetch = () => {
      reads++
    }
  })

  const expectUntouched = () => {
    expect(reads).toBe(0)
    expect(net.calls).toHaveLength(0)
  }

  it("answers 503 while the secret is not set", async () => {
    for (const value of [undefined, "  "]) {
      vi.stubEnv("LABEL_ADMIN_SECRET", value)

      expect((await post(UUID)).status).toBe(503)
    }
    expectUntouched()
  })

  it("answers 401 without the header or with a wrong secret", async () => {
    for (const authorization of ["", "Bearer wrong-secret"]) {
      expect((await post(UUID, { authorization })).status).toBe(401)
    }
    expectUntouched()
  })

  it("does not accept the customer's token", async () => {
    const token = String(order().accessToken)

    for (const authorization of ["", `Bearer ${token}`]) {
      const response = await post(UUID, {
        authorization,
        query: `?t=${token}`,
      })

      expect(response.status).toBe(401)
    }
    expectUntouched()
  })

  it("does not accept the payment webhook secret", async () => {
    const response = await post(UUID, {
      authorization: "",
      query: `?secret=${WEBHOOK_SECRET}`,
    })

    expect(response.status).toBe(401)
    expectUntouched()
  })
})

describe("label route errors", () => {
  it("answers 404 to an unknown order", async () => {
    for (const id of [
      "00000000-0000-4000-8000-000000000009",
      "CM-9999",
      "nonsense",
    ]) {
      expect((await post(id)).status).toBe(404)
    }
    expect(net.calls).toHaveLength(0)
  })

  it("answers 502 when Melhor Envio refuses the shipment", async () => {
    net.on(
      MELHOR_ENVIO.cart,
      () => new Response("internal detail", { status: 500 })
    )

    expect(await post(UUID)).toEqual({
      status: 502,
      body: { error: "Não foi possível gerar a etiqueta." },
    })
  })

  it("answers 500 without the internal text on an unexpected failure", async () => {
    fake.beforeFetch = () => {
      throw new Error("internal detail")
    }

    expect(await post(UUID)).toEqual({
      status: 500,
      body: { error: "Falha ao gerar etiqueta." },
    })
  })
})
