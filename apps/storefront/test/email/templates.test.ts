import { beforeEach, describe, expect, it, vi } from "vitest"

import type { Order } from "@lib/orders"

import { createFakeFetch } from "../support/fake-fetch"

const RESEND = "https://api.resend.com/emails"
const BASE_URL = "https://shop.example.test"
const LINK = `<a href="https://example.test">x</a>`

// Starts with a tag without spaces, so a template that keeps only the first
// word of a value is still caught.
const marker = (field: string) => `<x-${field}>${LINK} "q" 'a' &`
const escaped = (field: string) => `&lt;x-${field}&gt;`

type Sent = { subject: string; html: string }

let net: ReturnType<typeof createFakeFetch>
let email: typeof import("@lib/email")

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.stubEnv("STORE_NOTIFICATION_EMAIL", "loja@example.test")
  vi.spyOn(console, "info").mockImplementation(() => {})
  net = createFakeFetch()
  net.on(RESEND, () => ({ id: "fake" }))
  email = await import("@lib/email")
})

function sent(): Sent {
  expect(net.calls).toHaveLength(1)
  return net.calls[0].body as Sent
}

// Typed as Order so that a new field in the query has to be added here too.
const markedOrder: Order = {
  _id: `order.${marker("id")}`,
  _rev: marker("rev"),
  number: marker("number"),
  status: "pago",
  trackingCode: marker("tracking"),
  shippedEmailSentAt: marker("shippedAt"),
  afterPayment: "pendente",
  confirmationEmailSentAt: marker("confirmedAt"),
  storeNotifiedAt: marker("notifiedAt"),
  conflictNote: marker("conflictNote"),
  accessToken: marker("token"),
  customer: {
    name: marker("customerName"),
    email: marker("customerEmail"),
    phone: marker("phone"),
    cpf: marker("cpf"),
  },
  address: {
    cep: marker("cep"),
    street: marker("street"),
    number: marker("houseNumber"),
    complement: marker("complement"),
    neighborhood: marker("neighborhood"),
    city: marker("city"),
    state: marker("state"),
  },
  items: [
    { productId: marker("productId"), title: marker("title1"), price: 25 },
    { productId: marker("productId2"), title: marker("title2"), price: 30 },
  ],
  shipping: {
    serviceId: 1,
    company: marker("company"),
    name: marker("service"),
    price: 10,
    deliveryDays: 3,
    melhorEnvioOrderId: marker("melhorEnvioId"),
    labelUrl: marker("labelUrl"),
  },
  subtotal: 55,
  shippingTotal: 10,
  total: 65,
  payment: {
    provider: marker("provider"),
    checkoutUrl: marker("checkoutUrl"),
    captureMethod: marker("captureMethod"),
    receiptUrl: marker("receiptUrl"),
  },
  processedEvents: [marker("event")],
  createdAt: marker("createdAt"),
}

const ordinaryOrder: Order = {
  ...markedOrder,
  _id: "order.00000000-0000-4000-8000-000000000001",
  number: "CM-1001",
  trackingCode: "BR123456789",
  conflictNote: null,
  accessToken: "fake-access-token",
  customer: {
    name: "Maria de Teste",
    email: "cliente@example.test",
    phone: "(11) 90000-0000",
    cpf: "123.456.789-09",
  },
  address: {
    cep: "01001000",
    street: "Rua de Teste",
    number: "12",
    complement: "Apto 3",
    neighborhood: "Centro",
    city: "São Paulo",
    state: "SP",
  },
  items: [
    { productId: "piece-1", title: "Copo de teste", price: 25 },
    { productId: "piece-2", title: "Prato de teste", price: 30 },
  ],
  shipping: { serviceId: 1, company: "Transportadora", name: "Expresso" },
}

const ADDRESS_FIELDS = [
  "street",
  "houseNumber",
  "complement",
  "neighborhood",
  "city",
  "state",
  "cep",
]

const alert = (order: Order) =>
  email.sendOwnerAlertEmail({
    reason: "conflict",
    order,
    transactionNsu:
      order === markedOrder ? marker("transaction") : "txn-test",
  })

const digest = (orderNumber: string, transactionNsu: string) =>
  email.sendPaymentDigestEmail(
    [{ orderNumber, transactionNsu, receivedAt: "2030-01-10T12:00:00Z" }],
    "payment-digest/test"
  )

type Case = {
  run: () => Promise<unknown>
  // Fields of the marked data that the email shows.
  shows: string[]
}

const marked: Record<string, Case> = {
  sendFairPieceAvailableEmail: {
    run: () =>
      email.sendFairPieceAvailableEmail(
        "cliente@example.test",
        { id: marker("id"), title: marker("title"), slug: marker("slug") },
        BASE_URL
      ),
    shows: ["title"],
  },
  sendAuthCodeEmail: {
    run: () =>
      email.sendAuthCodeEmail("cliente@example.test", marker("code")),
    // The code is split after three characters.
    shows: [],
  },
  sendSignupVerificationEmail: {
    run: () =>
      email.sendSignupVerificationEmail(
        "cliente@example.test",
        "123456",
        marker("name")
      ),
    shows: [],
  },
  sendOrderConfirmationEmail: {
    run: () => email.sendOrderConfirmationEmail(markedOrder, BASE_URL),
    shows: [
      "number",
      "customerName",
      "title1",
      "title2",
      "company",
      ...ADDRESS_FIELDS,
    ],
  },
  sendOrderShippedEmail: {
    run: () => email.sendOrderShippedEmail(markedOrder, BASE_URL),
    shows: [
      "number",
      "customerName",
      "tracking",
      "company",
      "service",
      "title1",
      "title2",
      ...ADDRESS_FIELDS,
    ],
  },
  sendStoreSaleNotificationEmail: {
    run: () => email.sendStoreSaleNotificationEmail(markedOrder),
    shows: [
      "number",
      "customerName",
      "customerEmail",
      "phone",
      "cpf",
      "company",
      "service",
      "title1",
      "title2",
      ...ADDRESS_FIELDS,
    ],
  },
  sendOwnerAlertEmail: {
    run: () => alert(markedOrder),
    shows: [
      "number",
      "transaction",
      "conflictNote",
      "customerName",
      "customerEmail",
      "phone",
    ],
  },
  sendPaymentDigestEmail: {
    run: () => digest(marker("number"), marker("transaction")),
    shows: ["number", "transaction"],
  },
}

describe("email templates with markup in the data", () => {
  it("cover every exported send function", () => {
    const exported = Object.keys(email).filter((key) => key.startsWith("send"))
    expect(Object.keys(marked).sort()).toEqual(exported.sort())
  })

  it.each(Object.keys(marked))("%s shows it as text", async (name) => {
    await marked[name].run()
    const { html } = sent()

    expect(html).not.toContain("<x-")
    expect(html).not.toContain(`<a href="https://example.test`)
    for (const field of marked[name].shows) {
      expect(html).toContain(escaped(field))
    }
  })

  it("escapes the code and quotes and ampersands", async () => {
    await email.sendAuthCodeEmail("cliente@example.test", marker("code"))
    expect(sent().html).toContain("&lt;x-")

    net.calls.length = 0
    await alert(markedOrder)
    expect(sent().html).toContain("&quot;q&quot; &#39;a&#39; &amp;")
  })

  it("encodes values placed in link addresses", async () => {
    await email.sendOrderShippedEmail(markedOrder, BASE_URL)
    const { html } = sent()

    expect(html).toContain(
      `href="https://melhorrastreio.com.br/rastreio/${encodeURIComponent(
        marker("tracking")
      ).replace(/'/g, "&#39;")}"`
    )
    expect(html).toContain(
      `?t=${encodeURIComponent(marker("token")).replace(/'/g, "&#39;")}"`
    )
  })

  it("shows an alert about an unknown order as text", async () => {
    await email.sendOwnerAlertEmail({
      reason: "unknown_order",
      order: null,
      orderNumber: marker("number"),
      transactionNsu: marker("transaction"),
    })
    const { html } = sent()

    expect(html).not.toContain("<x-")
    expect(html).toContain(escaped("number"))
    expect(html).toContain(escaped("transaction"))
  })

  it("keeps a subject on one line, without escaping it", async () => {
    await email.sendFairPieceAvailableEmail(
      "cliente@example.test",
      { id: "piece-1", title: "Copo\r\n\tazul & <branco>", slug: "copo" },
      BASE_URL
    )
    expect(sent().subject).toBe(
      `A peça "Copo azul & <branco>" ainda está disponível · Cerami Mandy`
    )
  })
})

const ordinary: Record<string, { run: () => Promise<unknown>; has: string[] }> =
  {
    sendFairPieceAvailableEmail: {
      run: () =>
        email.sendFairPieceAvailableEmail(
          "cliente@example.test",
          { id: "product.a b", title: "Copo de teste", slug: "copo" },
          `${BASE_URL}/`
        ),
      has: [
        "<strong>Copo de teste</strong>",
        `href="${BASE_URL}/sacola?adicionar=product.a%20b"`,
      ],
    },
    sendAuthCodeEmail: {
      run: () => email.sendAuthCodeEmail("cliente@example.test", "123456"),
      has: ["123 456", "Seu código de acesso"],
    },
    sendSignupVerificationEmail: {
      run: () =>
        email.sendSignupVerificationEmail(
          "cliente@example.test",
          "123456",
          "Maria de Teste"
        ),
      has: ["123 456", "Olá, <strong>Maria</strong>! Use o código"],
    },
    sendOrderConfirmationEmail: {
      run: () => email.sendOrderConfirmationEmail(ordinaryOrder, BASE_URL),
      has: [
        "Pedido CM-1001",
        "Olá, <strong>Maria</strong>!",
        "Copo de teste",
        "Prato de teste",
        "Frete (Transportadora)",
        "Rua de Teste, 12 - Apto 3<br>",
        "Centro · São Paulo/SP",
        `href="${BASE_URL}/pedido/00000000-0000-4000-8000-000000000001?t=fake-access-token"`,
      ],
    },
    sendOrderShippedEmail: {
      run: () => email.sendOrderShippedEmail(ordinaryOrder, BASE_URL),
      has: [
        "Sua cerâmica foi enviada!",
        "Transportadora - Expresso",
        "BR123456789",
        `href="https://melhorrastreio.com.br/rastreio/BR123456789"`,
        "Prato de teste",
        "Destino da Entrega",
      ],
    },
    sendStoreSaleNotificationEmail: {
      run: () => email.sendStoreSaleNotificationEmail(ordinaryOrder),
      has: [
        "Nova venda realizada!",
        "• Copo de teste",
        "<br>• Prato de teste",
        "cliente@example.test",
        "structure/order;order.00000000-0000-4000-8000-000000000001",
      ],
    },
    sendOwnerAlertEmail: {
      run: () => alert(ordinaryOrder),
      has: ["CM-1001", "Peça não estava mais disponível.", "Maria de Teste"],
    },
    sendPaymentDigestEmail: {
      run: () => digest("CM-1001", "txn-test"),
      has: ["Pedido CM-1001", "txn-test", "10/01/2030"],
    },
  }

describe("email templates with ordinary data", () => {
  it.each(Object.keys(ordinary))("%s keeps its key texts", async (name) => {
    await ordinary[name].run()
    const { html } = sent()

    for (const text of ordinary[name].has) expect(html).toContain(text)
    expect(html).not.toContain("&lt;")
  })

  it.each([undefined, "   ", "example.test/oferta", "a".repeat(41)])(
    "greets without a name for %j",
    async (name) => {
      await email.sendSignupVerificationEmail(
        "cliente@example.test",
        "123456",
        name
      )
      expect(sent().html).toMatch(/Olá! Use o código/)
    }
  )

  it.each(["João", "D'Ávila", "Ana-Clara", "Jose\u0301", "Νίκος"])(
    "greets %s by name",
    async (name) => {
      await email.sendSignupVerificationEmail(
        "cliente@example.test",
        "123456",
        name
      )
      expect(sent().html).toContain(
        `Olá, <strong>${name.replace("'", "&#39;")}</strong>!`
      )
    }
  )
})
