import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Mutation } from "@sanity/client"

import type { FakeDocInput } from "../support/fake-sanity"
import { FAKE_CUSTOMER, orderDoc, productDoc } from "../support/fixtures"
import {
  carrierShipping,
  MELHOR_ENVIO,
  onMelhorEnvio,
  stubMelhorEnvioEnv,
} from "../support/melhor-envio"
import {
  idempotencyKey,
  openShop,
  ORDER_A,
  RESEND,
  sets,
  stopper,
  STORE_EMAIL,
  together,
  type Shop,
} from "../support/shop"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

type Email = { to: string[]; subject: string; html: string }

let shop: Shop
let me: ReturnType<typeof onMelhorEnvio>
// Resend sends one email for requests that share a key.
let delivered: Map<string, Email>

const order = (overrides: Partial<FakeDocInput> = {}) =>
  orderDoc({ shipping: carrierShipping, ...overrides })

// An order the paid transition has already written.
const paidOrder = (overrides: Partial<FakeDocInput> = {}) =>
  order({
    status: "pago",
    afterPayment: "pendente",
    shipping: { ...carrierShipping, labelStatus: "pendente" },
    payment: { provider: "infinitepay", paidAt: new Date().toISOString() },
    ...overrides,
  })

const inCart = (labelStatus = "no_carrinho") => ({
  ...carrierShipping,
  labelStatus,
  melhorEnvioOrderId: "cart-1",
})

async function open(...docs: FakeDocInput[]) {
  shop = await openShop(sanity, docs.length ? docs : [productDoc(), order()])
  stubMelhorEnvioEnv()
  me = onMelhorEnvio(shop.net)
  delivered = new Map()
  onResend()
}

function onResend(answer: (email: Email) => unknown = () => undefined) {
  shop.net.on(RESEND, (call) => {
    const email = call.body as Email
    const result = answer(email)
    if (result !== undefined) return result
    delivered.set(idempotencyKey(call) ?? `no-key-${delivered.size}`, email)
    return { id: "fake" }
  })
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  await open()
  return () => vi.useRealTimers()
})

const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

const finish = async () =>
  (await import("@lib/orders/after-payment")).finishPaidOrder(ORDER_A)
const job = async () =>
  (await import("@lib/jobs/after-payment")).runAfterPaymentJob()
const manual = async () => {
  const stored = await shop.orders.getOrder(ORDER_A)
  if (!stored) throw new Error("order is missing")
  return shop.orders.generateShipmentForOrder(stored)
}

const stored = () => shop.doc(ORDER_A)
const shipping = () => stored().shipping as Record<string, unknown>

const to = (address: string) =>
  Array.from(delivered.values()).filter((email) => email.to.join() === address)
const confirmations = () => to(FAKE_CUSTOMER.email)
const sales = () =>
  to(STORE_EMAIL).filter((email) => email.subject.includes("Nova venda"))
const alerts = () =>
  to(STORE_EMAIL).filter((email) => email.subject.startsWith("⚠️"))

const count = (pattern: string) => shop.net.callsTo(pattern).length

const patchSets = (mutations: Mutation[], field: string, value: unknown) =>
  mutations.some(
    (m) =>
      "patch" in m &&
      (m.patch as { set?: Record<string, unknown> }).set?.[field] === value
  )

const expectDone = () => {
  expect(stored()).toMatchObject({
    status: "pago",
    afterPayment: "concluido",
    shipping: { labelStatus: "gerada", melhorEnvioOrderId: expect.any(String) },
  })
  expect(shipping().labelLockedUntil).toBeUndefined()
  expect(confirmations()).toHaveLength(1)
  expect(sales()).toHaveLength(1)
  expect(me.payments).toBe(1)
}

describe("the work after a payment", () => {
  it("is marked in the write that takes the payment", async () => {
    let paidWrite: Mutation[] = []
    shop.fake.beforeCommit = (mutations) => {
      if (patchSets(mutations, "status", "pago")) paidWrite = mutations
    }

    await shop.webhook()

    expect(patchSets(paidWrite, "afterPayment", "pendente")).toBe(true)
    expect(patchSets(paidWrite, "shipping.labelStatus", "pendente")).toBe(true)
  })

  it("sends both emails and buys one label", async () => {
    await shop.webhook()
    await shop.webhook()

    expectDone()
    expect(me.carts).toHaveLength(1)
    expect(stored()).toMatchObject({
      confirmationEmailSentAt: expect.any(String),
      storeNotifiedAt: expect.any(String),
      trackingCode: "BR000TEST",
    })
  })

  it("buys no label for a pickup order", async () => {
    await open(productDoc(), orderDoc())

    await shop.webhook()

    expect(stored().afterPayment).toBe("concluido")
    expect(count(MELHOR_ENVIO.cart)).toBe(0)
    expect(shipping().labelStatus).toBeUndefined()
  })
})

type Stop = () => Promise<never>

const atWrite = (matches: (m: Mutation[]) => boolean, stop: Stop, nth = 1) => {
  let seen = 0
  shop.fake.beforeCommit = (mutations) => {
    if (matches(mutations) && ++seen === nth) return stop()
  }
}
const atEmail = (address: string, stop: Stop) =>
  onResend((email) => (email.to.join() === address ? stop() : undefined))

const STEPS: [string, (stop: Stop) => void, number?][] = [
  ["sending the confirmation", (s) => atEmail(FAKE_CUSTOMER.email, s)],
  [
    "saving the confirmation",
    (s) => atWrite((m) => sets(m, "confirmationEmailSentAt"), s),
  ],
  ["sending the sale notice", (s) => atEmail(STORE_EMAIL, s)],
  ["saving the sale notice", (s) => atWrite((m) => sets(m, "storeNotifiedAt"), s)],
  [
    "claiming the label",
    (s) => atWrite((m) => sets(m, "shipping.labelLockedUntil"), s),
  ],
  [
    "adding to the cart",
    (s) =>
      shop.net.on(MELHOR_ENVIO.cart, () => {
        me.addToCart()
        return s()
      }),
    2,
  ],
  [
    "saving the cart id",
    (s) => atWrite((m) => sets(m, "shipping.melhorEnvioOrderId"), s),
    2,
  ],
  [
    "renewing the lock",
    (s) => atWrite((m) => sets(m, "shipping.labelLockedUntil"), s, 2),
  ],
  [
    "paying",
    (s) =>
      shop.net.on(MELHOR_ENVIO.checkout, () => {
        me.pay("cart-1")
        return s()
      }),
  ],
  [
    "saving that it was paid",
    (s) => atWrite((m) => patchSets(m, "shipping.labelStatus", "paga"), s),
  ],
  [
    "generating",
    (s) =>
      shop.net.on(MELHOR_ENVIO.generate, () => {
        me.generated.add("cart-1")
        return s()
      }),
  ],
  ["printing", (s) => shop.net.on(MELHOR_ENVIO.print, () => s())],
  ["saving the label", (s) => atWrite((m) => sets(m, "shipping.labelUrl"), s)],
  [
    "closing",
    (s) => atWrite((m) => patchSets(m, "afterPayment", "concluido"), s),
  ],
]

describe("a run that stops", () => {
  it.each(STEPS)(
    "at %s is finished by the next one, which pays once",
    async (_step, arm, carts = 1) => {
      const { stop, reached } = stopper()
      arm(stop)
      void shop.webhook()
      await reached()

      shop.fake.beforeCommit = undefined
      onResend()
      const lost = me
      shop.net.on(MELHOR_ENVIO.cart, () => lost.addToCart())
      shop.net.on(MELHOR_ENVIO.checkout, ({ body }) =>
        lost.pay((body as { orders: string[] }).orders[0])
      )
      shop.net.on(MELHOR_ENVIO.generate, ({ body }) => {
        lost.generated.add((body as { orders: string[] }).orders[0])
        return {}
      })
      shop.net.on(MELHOR_ENVIO.print, () => ({
        url: "https://labels.example.test/cart",
      }))
      later(6 * MINUTE)
      await finish()

      expectDone()
      expect(me.carts).toHaveLength(carts)
    }
  )

  it("before the label started is handed to the shop by the job after an hour", async () => {
    await open(productDoc(), paidOrder())
    later(10 * MINUTE)

    await job()

    expect(count(MELHOR_ENVIO.cart)).toBe(0)
    expect(shipping().labelStatus).toBe("pendente")
    expect(stored().afterPayment).toBe("pendente")

    later(60 * MINUTE)
    await job()
    later(2 * DAY)
    await job()

    expect(count(MELHOR_ENVIO.cart)).toBe(0)
    expect(shipping().labelStatus).toBe("falhou")
    expect(stored().afterPayment).toBe("concluido")
    expect(alerts()).toHaveLength(1)
    expect(alerts()[0].html).toContain("npm run shipment")
  })
})

describe("paying for the label", () => {
  const loseTheAnswer = () =>
    shop.net.on(MELHOR_ENVIO.checkout, () => {
      me.pay("cart-1")
      throw new TypeError("timed out")
    })

  it.each([
    [
      "times out",
      () => {
        throw new TypeError("timed out")
      },
    ],
    ["fails with a server error", () => new Response("{}", { status: 502 })],
    ["answers something else", () => new Response("<html>")],
  ])("asks at once when checkout %s", async (_case, answer) => {
    shop.net.on(MELHOR_ENVIO.checkout, () => {
      me.pay("cart-1")
      return answer()
    })

    await shop.webhook()

    expectDone()
    expect(count(MELHOR_ENVIO.checkout)).toBe(1)
  })

  it.each([
    ["does not show the payment yet", 404],
    ["cannot be asked", 500],
  ])("asks before paying again when Melhor Envio %s", async (_case, status) => {
    loseTheAnswer()
    let catchingUp = true
    shop.net.on(MELHOR_ENVIO.order, () =>
      catchingUp
        ? new Response("{}", { status })
        : { id: "cart-1", paid_at: "2026-01-01", generated_at: null }
    )

    await shop.webhook()
    catchingUp = false

    expect(shipping().labelStatus).toBe("no_carrinho")
    expect(shipping().labelLockedUntil).toEqual(expect.any(String))
    expect(alerts()).toHaveLength(0)

    later(10 * MINUTE)
    await job()

    expectDone()
    expect(count(MELHOR_ENVIO.checkout)).toBe(1)
  })

  it("takes 'already paid' as paid", async () => {
    await open(productDoc(), paidOrder({ shipping: inCart() }))
    me.addToCart()
    me.paid.add("cart-1")
    // Melhor Envio has not caught up with its own payment yet.
    shop.net.on(MELHOR_ENVIO.order, () => new Response("{}", { status: 404 }))
    shop.net.on(MELHOR_ENVIO.cartItem, () => ({ id: "cart-1" }))

    await finish()

    expect(shipping().labelStatus).toBe("gerada")
    expect(count(MELHOR_ENVIO.checkout)).toBe(1)
    expect(me.payments).toBe(0)
  })

  it.each([
    ["was cancelled", () => me.canceled.add("cart-1")],
    ["is unknown", () => me.carts.splice(0)],
  ])("does not happen when the item %s", async (_case, arrange) => {
    await open(productDoc(), paidOrder({ shipping: inCart() }))
    me.addToCart()
    arrange()
    later(10 * MINUTE)

    await job()
    later(2 * DAY)
    await job()

    expect(count(MELHOR_ENVIO.checkout)).toBe(0)
    expect(count(MELHOR_ENVIO.cart)).toBe(0)
    expect(shipping().labelStatus).toBe("falhou")
    expect(alerts()).toHaveLength(1)
  })

  it("never repeats for a label saved as paid", async () => {
    await open(productDoc(), paidOrder({ shipping: inCart("paga") }))
    me.addToCart()
    shop.net.on(MELHOR_ENVIO.order, () => new Response("{}", { status: 404 }))
    shop.net.on(MELHOR_ENVIO.cartItem, () => ({ id: "cart-1" }))

    await finish()

    expect(count(MELHOR_ENVIO.checkout)).toBe(0)
  })

  it("is never repeated once known, even if Melhor Envio stops showing it", async () => {
    shop.net.on(MELHOR_ENVIO.print, () => new Response("{}", { status: 422 }))

    await shop.webhook()

    expect(shipping()).toMatchObject({
      labelStatus: "falhou",
      labelPaidAt: expect.any(String),
    })
    expect(alerts()).toHaveLength(1)
    expect(alerts()[0].html).toContain("já está paga")
    expect(alerts()[0].html).not.toContain("compre manualmente")

    shop.net.on(MELHOR_ENVIO.order, () => new Response("{}", { status: 404 }))
    shop.net.on(MELHOR_ENVIO.cartItem, () => ({ id: "cart-1" }))
    shop.net.on(MELHOR_ENVIO.print, () => ({ url: "https://labels.example.test/1" }))
    await manual()

    expect(count(MELHOR_ENVIO.checkout)).toBe(1)
    expect(shipping().labelStatus).toBe("gerada")
  })

  it("is saved as paid when only the state read says so", async () => {
    await open(productDoc(), paidOrder({ shipping: inCart() }))
    me.addToCart()
    me.paid.add("cart-1")

    await finish()

    expect(shipping().labelPaidAt).toEqual(expect.any(String))
    expect(count(MELHOR_ENVIO.checkout)).toBe(0)
  })

  it("waits for the owner when the balance is short", async () => {
    shop.net.on(
      MELHOR_ENVIO.checkout,
      () =>
        new Response(JSON.stringify({ message: "Saldo insuficiente" }), {
          status: 422,
        })
    )

    await shop.webhook()
    later(2 * DAY)
    await job()

    expect(shipping()).toMatchObject({ labelStatus: "aguardando_saldo" })
    expect(shipping().labelError).toContain("Saldo insuficiente")
    expect(count(MELHOR_ENVIO.checkout)).toBe(1)
    expect(alerts()).toHaveLength(1)
    expect(stored().afterPayment).toBe("concluido")

    // Topped up: the script or the route finishes the same item.
    shop.net.on(MELHOR_ENVIO.checkout, () => me.pay("cart-1"))

    expect(await manual()).toMatchObject({ status: "paid" })
    expect(shipping().labelStatus).toBe("gerada")
    expect(shipping().labelError).toBeUndefined()
    expect(me.carts).toHaveLength(1)
    expect(me.payments).toBe(1)
    expect(await manual()).toBeNull()
  })

  it("is not retried by the job after a refusal, only on request", async () => {
    shop.net.on(MELHOR_ENVIO.cart, () => new Response("{}", { status: 422 }))
    const many = order({
      items: [1, 2].map((n) => ({
        _key: `item000${n}`,
        _type: "orderItem",
        product: { _type: "reference", _ref: "piece-1", _weak: true },
        title: "Copo de teste",
        price: 12.5,
      })),
    })
    shop.fake.docs.set(many)

    await shop.webhook()
    later(2 * DAY)
    await job()

    expect(shipping().labelStatus).toBe("falhou")
    expect(count(MELHOR_ENVIO.cart)).toBe(1)
    expect(alerts()).toHaveLength(1)
    expect(alerts()[0].html).toContain("um volume")

    shop.net.on(MELHOR_ENVIO.cart, () => me.addToCart())
    await manual()

    expect(shipping().labelStatus).toBe("gerada")
    expect(me.payments).toBe(1)
  })

  it.each(["falhou", "aguardando_saldo"])(
    "is left to the owner by the job while the label is %s",
    async (labelStatus) => {
      // Still marked: the alert did not go out when the label stopped.
      await open(productDoc(), paidOrder({ shipping: inCart(labelStatus) }))
      me.addToCart()
      later(10 * MINUTE)

      await job()

      expect(count(MELHOR_ENVIO.checkout)).toBe(0)
      expect(count(MELHOR_ENVIO.cart)).toBe(0)
      expect(shipping().labelStatus).toBe(labelStatus)
      expect(alerts()).toHaveLength(1)

      await manual()

      expect(count(MELHOR_ENVIO.checkout)).toBe(1)
      expect(me.payments).toBe(1)
      expect(me.carts).toHaveLength(1)
    }
  )

  it("does not happen once the order stopped being paid", async () => {
    shop.net.on(MELHOR_ENVIO.cart, () => {
      shop.fake.docs.update(ORDER_A, { status: "cancelado" })
      return me.addToCart()
    })

    await shop.webhook()

    expect(count(MELHOR_ENVIO.checkout)).toBe(0)
  })
})

describe("two runs", () => {
  it("at the same moment make one cart, one payment and one email each", async () => {
    await open(productDoc(), paidOrder())
    together(shop, (m) => sets(m, "shipping.labelLockedUntil"))
    // The winner is still at work when the other looks again.
    shop.net.on(MELHOR_ENVIO.cart, async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      return me.addToCart()
    })

    await Promise.all([finish(), finish()])

    expect(me.carts).toHaveLength(1)
    expect(count(MELHOR_ENVIO.checkout)).toBe(1)
    expectDone()
  })

  it("leave a locked label alone", async () => {
    await open(
      productDoc(),
      paidOrder({
        shipping: {
          ...inCart(),
          labelLockedUntil: new Date(Date.now() + MINUTE).toISOString(),
        },
      })
    )

    me.addToCart()

    expect(await manual()).toBeNull()
    expect(shop.net.calls).toHaveLength(0)
  })

  it("let the second take over an expired lock, and the first then stops", async () => {
    await open(productDoc(), paidOrder())
    let release = () => {}
    const stalled = new Promise<void>((resolve) => (release = resolve))
    let asked = false
    shop.net.on(MELHOR_ENVIO.cart, async () => {
      if (asked) return me.addToCart()
      asked = true
      const cart = me.addToCart()
      await stalled
      return cart
    })

    const first = finish()
    await vi.waitFor(() => expect(asked).toBe(true))
    later(6 * MINUTE)
    await finish()
    release()
    await first

    expect(me.carts).toHaveLength(2)
    expect(count(MELHOR_ENVIO.checkout)).toBe(1)
    expect(shipping()).toMatchObject({
      labelStatus: "gerada",
      melhorEnvioOrderId: "cart-2",
    })
    expect(me.payments).toBe(1)
  })
})

describe("orders from before this change", () => {
  it("get no email and no label from the job", async () => {
    await open(
      productDoc(),
      order({
        status: "pago",
        payment: { paidAt: new Date(Date.now() - 30 * DAY).toISOString() },
      })
    )

    await job()
    await finish()

    expect(shop.net.calls).toHaveLength(0)
    expect(stored().afterPayment).toBeUndefined()
  })

  it("with a Melhor Envio id are never paid again", async () => {
    await open(
      productDoc(),
      order({
        status: "pago",
        shipping: { ...carrierShipping, melhorEnvioOrderId: "cart-1" },
      })
    )

    expect(await manual()).toBeNull()
    expect(shop.net.calls).toHaveLength(0)
  })
})

describe("missing data", () => {
  const expectNoPurchase = (reason: string) => {
    expect(count(MELHOR_ENVIO.cart)).toBe(0)
    expect(shipping().labelStatus).toBe("falhou")
    expect(shipping().labelError).toContain(reason)
    expect(alerts()).toHaveLength(1)
  }

  it.each([
    ["SHIPPING_SENDER_PHONE", "( ) -"],
    ["SHIPPING_SENDER_DOCUMENT", "...-"],
    ["SHIPPING_SENDER_EMAIL", ""],
  ])("stops the label and alerts the shop about %s", async (field, value) => {
    vi.stubEnv(field, value)
    const missingEmail = field === "SHIPPING_SENDER_EMAIL"
    if (missingEmail) vi.stubEnv("STORE_NOTIFICATION_EMAIL", "")

    await shop.webhook()

    if (missingEmail) {
      // The store address is both the fallback sender and the alert recipient.
      expect(shipping().labelAlertSentAt).toBeUndefined()
      expect(stored().afterPayment).toBe("pendente")
      vi.stubEnv("STORE_NOTIFICATION_EMAIL", STORE_EMAIL)
      await finish()
    }

    expectNoPurchase(field)
    expect(count(MELHOR_ENVIO.checkout)).toBe(0)
    expect(alerts()[0].html).toContain(field)
  })

  it("names the sender phone instead of inventing one", async () => {
    vi.stubEnv("SHIPPING_SENDER_PHONE", "")
    shop.net.on("https://sandbox.melhorenvio.com.br/api/v2/me", () => ({
      firstname: "Loja",
      document: "12345678909",
      email: "envio@example.test",
    }))
    shop.net.on(
      "https://sandbox.melhorenvio.com.br/api/v2/me/addresses",
      () => ({
        data: [
          {
            address: "Rua de Teste",
            number: "1",
            city: { city: "São Paulo", state: { state_abbr: "SP" } },
          },
        ],
      })
    )

    await shop.webhook()

    expectNoPurchase("phone")
    expect(shipping().labelError).toContain("SHIPPING_SENDER_PHONE")
  })

  it("names the piece without a package size", async () => {
    shop.fake.docs.update("piece-1", { shipping: { weightGrams: 300 } })

    await shop.webhook()

    expectNoPurchase("Copo de teste")
  })
})

describe("an email that fails", () => {
  const refuseCustomer = () =>
    onResend((email) =>
      email.to.join() === FAKE_CUSTOMER.email
        ? new Response("{}", { status: 500 })
        : undefined
    )

  it("is sent once by the job", async () => {
    refuseCustomer()
    await shop.webhook()

    expect(stored().confirmationEmailSentAt).toBeUndefined()
    expect(stored().afterPayment).toBe("pendente")

    onResend()
    later(10 * MINUTE)
    await job()
    await job()

    expectDone()
  })

  it("is given up after 7 days, with one alert", async () => {
    refuseCustomer()
    await shop.webhook()
    later(6 * DAY)
    await job()

    expect(alerts()).toHaveLength(0)

    later(2 * DAY)
    await job()
    await job()

    expect(alerts()).toHaveLength(1)
    expect(alerts()[0].html).toContain("Fale com o cliente")
    expect(stored().afterPayment).toBe("concluido")
  })

  it("that was the shop's notice does not ask to contact the customer", async () => {
    onResend((email) =>
      email.subject.includes("Nova venda")
        ? new Response("{}", { status: 500 })
        : undefined
    )
    await shop.webhook()
    later(8 * DAY)
    await job()

    expect(alerts()).toHaveLength(1)
    expect(alerts()[0].html).toContain("aviso de venda")
    expect(alerts()[0].html).not.toContain("Fale com o cliente")
  })
})

describe("a refused token", () => {
  const quote = async () => {
    const route = await import("@/app/api/frete/route")
    const res = await route.POST(
      new NextRequest("https://shop.example.test/api/frete", {
        method: "POST",
        body: JSON.stringify({ cep: "01001000", productIds: ["piece-1"] }),
      })
    )
    return res.json()
  }

  it.each([401, 403])(
    "answering %i still offers pickup and alerts once in 12 hours",
    async (status) => {
      shop.net.on(MELHOR_ENVIO.calculate, () => new Response("{}", { status }))

      for (let i = 0; i < 10; i++) {
        later(MINUTE)
        const answer = await quote()
        expect(answer.options).toMatchObject([{ id: 0 }])
      }

      expect(alerts()).toHaveLength(1)

      later(13 * 60 * MINUTE)
      await quote()

      expect(alerts()).toHaveLength(2)
    }
  )

  it("alerts again soon when the alert could not be sent", async () => {
    shop.net.on(MELHOR_ENVIO.calculate, () => new Response("{}", { status: 401 }))
    onResend(() => new Response("{}", { status: 500 }))
    await quote()
    onResend()

    await quote()

    expect(alerts()).toHaveLength(1)
  })

  it("stops a label and tells the shop both things", async () => {
    shop.net.on(MELHOR_ENVIO.cart, () => new Response("{}", { status: 401 }))

    await shop.webhook()

    expect(shipping().labelStatus).toBe("falhou")
    expect(alerts()).toHaveLength(2)
  })
})
