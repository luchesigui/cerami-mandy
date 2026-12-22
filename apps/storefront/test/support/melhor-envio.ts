// A fake Melhor Envio (sandbox host) on the fake fetch, for tests that buy labels.
import { vi } from "vitest"

import type { createFakeFetch } from "./fake-fetch"

const API = "https://sandbox.melhorenvio.com.br/api/v2/me"

export const CART_ID = "cart-1"
export const LABEL_URL = "https://labels.example.test/cart-1"
export const TRACKING = "BR000TEST"

export const MELHOR_ENVIO = {
  cart: `${API}/cart`,
  cartItem: `${API}/cart/*`,
  calculate: `${API}/shipment/calculate`,
  checkout: `${API}/shipment/checkout`,
  generate: `${API}/shipment/generate`,
  print: `${API}/shipment/print`,
  order: `${API}/orders/*`,
}

// An order's "shipping" for a parcel sent by a carrier, unlike local pickup.
export const carrierShipping = {
  serviceId: 1,
  company: "Correios",
  name: "PAC",
  price: 20,
  deliveryDays: 5,
}

export function stubMelhorEnvioEnv() {
  vi.stubEnv("MELHOR_ENVIO_TOKEN", "fake-token")
  vi.stubEnv("MELHOR_ENVIO_USER_AGENT", "Test (test@example.test)")
  vi.stubEnv("SHIPPING_ORIGIN_CEP", "01001000")
  vi.stubEnv("SHIPPING_SENDER_NAME", "Loja de Teste")
  vi.stubEnv("SHIPPING_SENDER_EMAIL", "envio@example.test")
  vi.stubEnv("SHIPPING_SENDER_DOCUMENT", "123.456.789-09")
  vi.stubEnv("SHIPPING_SENDER_PHONE", "11900000000")
  vi.stubEnv("SHIPPING_SENDER_ADDRESS", "Rua de Teste")
  vi.stubEnv("SHIPPING_SENDER_NUMBER", "1")
  vi.stubEnv("SHIPPING_SENDER_CITY", "São Paulo")
  vi.stubEnv("SHIPPING_SENDER_STATE", "SP")
}

const lastSegment = (url: string) => new URL(url).pathname.split("/").pop() ?? ""

const bodyId = (body: unknown) => (body as { orders: string[] }).orders[0]

// Every step succeeds; register a pattern again to change its answer. The state
// says what Melhor Envio did, whether or not the answer arrived.
export function onMelhorEnvio(net: ReturnType<typeof createFakeFetch>) {
  const state = {
    carts: [] as string[],
    paid: new Set<string>(),
    generated: new Set<string>(),
    canceled: new Set<string>(),
    // Payments taken, counting a second one for the same item if it happened.
    payments: 0,
    addToCart() {
      const id = `cart-${state.carts.length + 1}`
      state.carts.push(id)
      return { id }
    },
    pay(id: string) {
      if (state.paid.has(id)) {
        return Response.json(
          { message: "This order was already paid" },
          { status: 422 }
        )
      }
      state.paid.add(id)
      state.payments++
      return { purchase: { status: "paid" } }
    },
  }
  const unknown = () => new Response("{}", { status: 404 })

  net.on(MELHOR_ENVIO.cart, () => state.addToCart())
  net.on(MELHOR_ENVIO.cartItem, ({ url }) => {
    const id = lastSegment(url)
    return state.carts.includes(id) && !state.paid.has(id)
      ? { id, canceled_at: state.canceled.has(id) ? "2026-01-01" : null }
      : unknown()
  })
  net.on(MELHOR_ENVIO.order, ({ url }) => {
    const id = lastSegment(url)
    if (!state.paid.has(id)) return unknown()
    return {
      id,
      paid_at: "2026-01-01 00:00:00",
      generated_at: state.generated.has(id) ? "2026-01-01 00:00:00" : null,
      canceled_at: state.canceled.has(id) ? "2026-01-01 00:00:00" : null,
      tracking: TRACKING,
    }
  })
  net.on(MELHOR_ENVIO.checkout, ({ body }) => state.pay(bodyId(body)))
  net.on(MELHOR_ENVIO.generate, ({ body }) => {
    state.generated.add(bodyId(body))
    return {}
  })
  net.on(MELHOR_ENVIO.print, () => ({ url: LABEL_URL }))
  return state
}
