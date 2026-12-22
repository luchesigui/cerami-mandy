import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch, type FetchHandler } from "../support/fake-fetch"
import { stubShopEnv } from "../support/mocks"
import {
  endlessBody,
  fakeTimeouts,
  never,
  outcomeAfter,
} from "../support/timeouts"

const CHECK = "https://api.checkout.infinitepay.io/payment_check"
const RESEND = "https://api.resend.com/emails"

let net: ReturnType<typeof createFakeFetch>

beforeEach(() => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.spyOn(console, "error").mockImplementation(() => {})
  net = createFakeFetch()
})

afterEach(() => {
  vi.useRealTimers()
})

const load = () => import("@lib/payments/infinitepay")

const check = async () =>
  (await load()).checkPayment({
    orderNsu: "order",
    transactionNsu: "txn",
    slug: "slug",
  })

const failure = async () => {
  const { PaymentProviderError } = await load()
  const error = await check().then(
    () => expect.fail("the check succeeded"),
    (err: Error) => err
  )
  expect(error).toBeInstanceOf(PaymentProviderError)
  return error.message
}

describe("an InfinitePay call", () => {
  it.each<[string, FetchHandler]>([
    ["no answer", () => never()],
    ["a body that never ends", ({ signal }) => endlessBody(signal)],
  ])("gives up after 8 s with %s", async (_, handler) => {
    fakeTimeouts()
    net.on(CHECK, handler)
    const { PaymentProviderError } = await load()

    const error = await outcomeAfter(check(), () => net.calls.length === 1)

    expect(error).toBeInstanceOf(PaymentProviderError)
    expect((error as Error).message).toBe(
      "InfinitePay /payment_check did not answer (TimeoutError)"
    )
  })

  it("turns a network error into a provider error", async () => {
    net.on(CHECK, () => {
      throw new TypeError("fetch failed")
    })

    expect(await failure()).toBe(
      "InfinitePay /payment_check did not answer (TypeError)"
    )
  })

  it.each([
    [200, "<html>cliente@example.test</html>"],
    [422, JSON.stringify({ message: "cliente@example.test is invalid" })],
  ])(
    "keeps only path and status of a %i answer it cannot use",
    async (status, body) => {
      net.on(CHECK, () => new Response(body, { status }))

      expect(await failure()).toBe(
        `InfinitePay /payment_check responded ${status}`
      )
    }
  )

  it("keeps the body out of the error for a link without a URL", async () => {
    net.on("https://api.checkout.infinitepay.io/links", () => ({
      message: "cliente@example.test",
    }))
    const { createCheckoutLink } = await load()

    await expect(
      createCheckoutLink({
        orderNsu: "order",
        items: [{ description: "Copo", priceCents: 2500 }],
        customer: { name: "A B", email: "cliente@example.test", phone: "1" },
        address: { cep: "1", street: "a", neighborhood: "b", number: "1" },
        redirectUrl: "https://shop.example.test/pedido/x",
      })
    ).rejects.toThrow(/^InfinitePay \/links returned no URL$/)
  })
})

describe("a login code email", () => {
  it("gives up after 8 s", async () => {
    fakeTimeouts()
    net.on(RESEND, never)
    const { sendAuthCodeEmail } = await import("@lib/email")

    const sent = await outcomeAfter(
      sendAuthCodeEmail("cliente@example.test", "123456"),
      () => net.calls.length === 1
    )

    expect(sent).toBe(false)
  })
})
