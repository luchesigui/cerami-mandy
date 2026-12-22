import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { MELHOR_ENVIO, stubMelhorEnvioEnv } from "../support/melhor-envio"

let net: ReturnType<typeof createFakeFetch>
let api: typeof import("@lib/shipping/melhor-envio")

beforeEach(async () => {
  vi.resetModules()
  stubMelhorEnvioEnv()
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  net = createFakeFetch()
  api = await import("@lib/shipping/melhor-envio")
})

const cart = () =>
  api.createShipmentCart({
    serviceId: 1,
    recipient: {
      name: "Pessoa de Teste",
      phone: "11900000000",
      email: "cliente@example.test",
      document: "123.456.789-09",
      address: "Rua de Teste",
      number: "1",
      district: "Centro",
      city: "São Paulo",
      state: "SP",
      postalCode: "01001000",
    },
    packages: [],
    items: [],
  })

describe("a call to Melhor Envio", () => {
  it("has a time limit and is reported without an answer", async () => {
    net.on(MELHOR_ENVIO.cart, () => {
      throw new TypeError("network failure")
    })

    const error = await cart().catch((err) => err)

    expect(error).toBeInstanceOf(api.ShippingQuoteError)
    expect(error.status).toBeUndefined()
    expect(api.isDefiniteFailure(error)).toBe(false)
    expect(net.calls[0].signal).toBeInstanceOf(AbortSignal)
  })

  it("keeps the short reason without customer data", async () => {
    net.on(
      MELHOR_ENVIO.cart,
      () =>
        new Response(
          JSON.stringify({
            message:
              "Pessoa de Teste (cliente@example.test, 12345678909) is invalid",
            errors: { document: ["12345678909"] },
          }),
          { status: 422 }
        )
    )

    const error = await cart().catch((err) => err)

    expect(error.status).toBe(422)
    expect(error.message).toContain("is invalid")
    for (const value of ["Pessoa", "cliente@", "12345678909"]) {
      expect(error.message).not.toContain(value)
    }
  })
})
