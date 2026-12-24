import { beforeEach, describe, expect, it, vi } from "vitest"

import { LOCAL_PICKUP_OPTION } from "@lib/shipping/types"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { FAKE_ADDRESS, FAKE_CUSTOMER, productDoc } from "../support/fixtures"
import {
  MELHOR_ENVIO,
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

const INFINITEPAY = "https://api.checkout.infinitepay.io"
const RESEND = "https://api.resend.com/emails"
const CHECKOUT_URL = "https://checkout.example.test/link"
const STORE_EMAIL = "loja@example.test"

type Email = { to: string[]; subject: string; html: string }

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let orders: typeof import("@lib/orders")

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.stubEnv("STORE_NOTIFICATION_EMAIL", STORE_EMAIL)
  vi.spyOn(console, "info").mockImplementation(() => {})
  vi.spyOn(console, "error")
  fake = createFakeSanity([productDoc()])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(`${INFINITEPAY}/links`, () => ({ url: CHECKOUT_URL }))
  net.on(`${INFINITEPAY}/payment_check`, () => ({
    success: true,
    paid: true,
    amount: 2500,
    paid_amount: 2500,
    capture_method: "pix",
  }))
  net.on(RESEND, () => ({ id: "fake" }))
  orders = await import("@lib/orders")
})

const sentEmails = () => net.callsTo(RESEND).map((call) => call.body as Email)

async function confirmationText(shippingServiceId: number) {
  const { orderId } = await orders.createOrder({
    customer: FAKE_CUSTOMER,
    address: FAKE_ADDRESS,
    productIds: ["piece-1"],
    shippingServiceId,
  })
  const order = await orders.getOrder(orderId)
  if (!order) throw new Error("order was not created")
  const { order: paid } = await orders.confirmPayment(order, {
    transactionNsu: "txn-test",
    slug: "slug-test",
  })
  expect(paid.status).toBe("pago")
  const emails = sentEmails().filter((e) => e.to.join() === FAKE_CUSTOMER.email)
  expect(emails).toHaveLength(1)
  return emails[0].html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
}

describe("payment confirmation for local pickup", () => {
  let text: string
  beforeEach(async () => {
    stubMelhorEnvioEnv()
    onMelhorEnvio(net)
    text = await confirmationText(LOCAL_PICKUP_OPTION.id)
  })

  it("confirms the piece price without buying a shipping label", () => {
    expect(text).toContain("Copo de teste")
    expect(text).toContain("Total R$ 25,00")
    expect(net.callsTo(MELHOR_ENVIO.calculate)).toHaveLength(0)
    expect(net.callsTo(MELHOR_ENVIO.cart)).toHaveLength(0)
    expect(console.error).not.toHaveBeenCalled()
  })

  it("explains pickup without a delivery address or tracking", () => {
    expect.soft(text).toMatch(/retirada no local/i)
    expect.soft(text).toMatch(/combinar/i)
    expect.soft(text).toMatch(/WhatsApp ou e-mail/i)
    expect.soft(text).not.toContain(FAKE_ADDRESS.street)
    expect.soft(text).not.toContain(FAKE_ADDRESS.cep)
    expect.soft(text).not.toMatch(/entrega|rastre|frete|envio|chegue/i)
  })
})

it("confirms a carrier checkout with the destination, quoted shipping and total", async () => {
  stubMelhorEnvioEnv()
  const carrier = onMelhorEnvio(net)
  net.on(MELHOR_ENVIO.calculate, () => [
    { id: 1, name: "PAC", company: { name: "Correios" }, price: "20.40" },
  ])
  net.on(`${INFINITEPAY}/payment_check`, () => ({
    success: true,
    paid: true,
    amount: 4540,
    paid_amount: 4540,
  }))

  const text = await confirmationText(1)

  expect(text).toContain("Destino da Entrega")
  expect(text).toMatch(/rastreamento/i)
  expect(text).toContain(`${FAKE_ADDRESS.street}, ${FAKE_ADDRESS.number}`)
  expect(text).toContain(FAKE_ADDRESS.cep)
  expect(text).toContain("Frete (Correios) R$ 20,40")
  expect(text).toContain("Total R$ 45,40")
  expect(text).not.toMatch(/retirada/i)
  expect(carrier.payments).toBe(1)
})

describe("a pickup checkout, from the bag to the paid order", () => {
  it("sells the piece once and emails the customer and the shop once", async () => {
    const { orderId, accessToken } = await orders.createOrder({
      customer: FAKE_CUSTOMER,
      address: FAKE_ADDRESS,
      productIds: ["piece-1"],
      shippingServiceId: LOCAL_PICKUP_OPTION.id,
    })
    // createOrder does not wait for the customer record.
    await vi.waitFor(() => expect(fake.docs.all("customer")).toHaveLength(1))

    expect(fake.docs.get(orderId)).toMatchObject({
      number: "CM-1001",
      status: "aguardando_pagamento",
      payment: { checkoutUrl: CHECKOUT_URL },
    })
    expect(fake.docs.get("piece-1")?.reservedBy).toBe(orderId)
    const order = await orders.getOrder(orderId)
    if (!order) throw new Error("order was not created")

    const hint = { transactionNsu: "txn-test", slug: "slug-test" }
    const { order: paid } = await orders.confirmPayment(order, hint)
    // The customer's email is sent without being awaited.
    await vi.waitFor(() => expect(sentEmails()).toHaveLength(2))

    expect(paid.status).toBe("pago")
    expect(fake.docs.get(orderId)?.status).toBe("pago")
    const piece = fake.docs.get("piece-1")
    expect(piece?.inventory).toBe(0)
    expect(piece).not.toHaveProperty("reservedBy")
    expect(piece).not.toHaveProperty("reservedUntil")

    const to = (recipient: string) =>
      sentEmails().filter((email) => email.to.join() === recipient)
    const [confirmation] = to(FAKE_CUSTOMER.email)
    expect(confirmation.subject).toBe(
      "Pedido CM-1001 confirmado! · Cerami Mandy"
    )
    expect(confirmation.html).toContain("Copo de teste")
    expect(confirmation.html).toContain("25,00")
    expect(confirmation.html).toContain(
      `https://shop.example.test/pedido/${orderId.replace(
        /^order\./,
        ""
      )}?t=${accessToken}`
    )
    const [sale] = to(STORE_EMAIL)
    expect(sale.subject).toContain("Nova venda! Pedido CM-1001")
    expect(sale.html).toContain("Copo de teste")
    expect(sale.html).toContain(FAKE_CUSTOMER.name)
    expect(sale.html).toContain(encodeURIComponent(orderId))

    // Once with the stale copy, as a webhook would, and once with the fresh one.
    await orders.confirmPayment(order, hint)
    await orders.confirmPayment(paid, hint)

    expect(sentEmails()).toHaveLength(2)
    expect(console.error).not.toHaveBeenCalled()
  })
})
