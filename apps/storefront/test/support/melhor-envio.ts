// A fake Melhor Envio (sandbox host) on the fake fetch, for tests that buy labels.
import { vi } from "vitest"

import type { createFakeFetch } from "./fake-fetch"

const API = "https://sandbox.melhorenvio.com.br/api/v2/me"

export const CART_ID = "cart-1"
export const LABEL_URL = "https://labels.example.test/cart-1"
export const TRACKING = "BR000TEST"

export const MELHOR_ENVIO = {
  cart: `${API}/cart`,
  checkout: `${API}/shipment/checkout`,
  generate: `${API}/shipment/generate`,
  print: `${API}/shipment/print`,
  order: `${API}/orders/${CART_ID}`,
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
  vi.stubEnv("SHIPPING_SENDER_DOCUMENT", "123.456.789-09")
  vi.stubEnv("SHIPPING_SENDER_PHONE", "11900000000")
  vi.stubEnv("SHIPPING_SENDER_ADDRESS", "Rua de Teste")
  vi.stubEnv("SHIPPING_SENDER_NUMBER", "1")
  vi.stubEnv("SHIPPING_SENDER_CITY", "São Paulo")
  vi.stubEnv("SHIPPING_SENDER_STATE", "SP")
}

// Every step succeeds; register a pattern again to change its answer.
export function onMelhorEnvio(net: ReturnType<typeof createFakeFetch>) {
  net.on(MELHOR_ENVIO.cart, () => ({ id: CART_ID }))
  net.on(MELHOR_ENVIO.checkout, () => ({ purchase: { status: "paid" } }))
  net.on(MELHOR_ENVIO.generate, () => ({}))
  net.on(MELHOR_ENVIO.print, () => ({ url: LABEL_URL }))
  net.on(MELHOR_ENVIO.order, () => ({ tracking: TRACKING }))
}
