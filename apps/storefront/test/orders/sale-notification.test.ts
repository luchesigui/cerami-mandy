import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { orderDoc, productDoc } from "../support/fixtures"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const PAYMENT_CHECK = "https://api.checkout.infinitepay.io/payment_check"
const RESEND = "https://api.resend.com/emails"
const STORE_EMAIL = "loja@example.test"
const ORDER_ID = orderDoc()._id

type Email = { to: string[] }

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let orders: typeof import("@lib/orders")

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.stubEnv("STORE_NOTIFICATION_EMAIL", STORE_EMAIL)
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  fake = createFakeSanity([productDoc(), orderDoc()])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(PAYMENT_CHECK, () => ({ success: true, paid: true, amount: 2500 }))
  net.on(RESEND, () => ({ id: "fake" }))
  orders = await import("@lib/orders")
})

async function pay() {
  const order = await orders.getOrder(ORDER_ID)
  if (!order) throw new Error("order fixture is missing")
  return orders.confirmPayment(order, {
    transactionNsu: "txn-test",
    slug: "slug-test",
  })
}

const recipients = () =>
  net.callsTo(RESEND).map((call) => (call.body as Email).to.join())

const expectPaid = () => {
  expect(fake.docs.get(ORDER_ID)?.status).toBe("pago")
  expect(fake.docs.get("piece-1")?.inventory).toBe(0)
}

describe("the shop's sale notification", () => {
  it("is sent only once the payment is saved", async () => {
    const statusWhenSent: unknown[] = []
    net.on(RESEND, (call) => {
      if ((call.body as Email).to.join() === STORE_EMAIL) {
        statusWhenSent.push(fake.docs.get(ORDER_ID)?.status)
      }
      return { id: "fake" }
    })

    await pay()

    await vi.waitFor(() => expect(statusWhenSent).toEqual(["pago"]))
  })

  it("is not sent when the payment cannot be saved", async () => {
    fake.beforeCommit = () => {
      throw new Error("save failed")
    }

    await expect(pay()).rejects.toThrow("save failed")

    expect(recipients()).toEqual([])
  })

  it.each([
    [
      "Resend answers with an error",
      () => new Response("{}", { status: 500 }),
    ],
    [
      "the request fails",
      () => {
        throw new TypeError("network failure")
      },
    ],
  ])("does not undo the payment when %s", async (_label, answer) => {
    net.on(RESEND, (call) =>
      (call.body as Email).to.join() === STORE_EMAIL ? answer() : { id: "fake" }
    )

    const { order: paid } = await pay()

    expect(paid.status).toBe("pago")
    expectPaid()
    await vi.waitFor(() => expect(recipients()).toHaveLength(2))
    await vi.waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(
        "[orders] store sale notification was not sent"
      )
    )
  })

  it("does not undo the payment when the shop address is not set", async () => {
    vi.stubEnv("STORE_NOTIFICATION_EMAIL", "")

    const { order: paid } = await pay()

    expect(paid.status).toBe("pago")
    expectPaid()
    await vi.waitFor(() =>
      expect(recipients()).toEqual(["cliente@example.test"])
    )
  })
})
