import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { orderDoc, productDoc } from "../support/fixtures"
import {
  decides,
  idempotencyKey,
  items,
  minutesFromNow,
  openShop,
  ORDER_A,
  ORDER_B,
  PAYMENT_CHECK,
  RESEND,
  secondOrder,
  STORE_EMAIL,
  together,
  type Shop,
} from "../support/shop"
import type { FakeDocInput } from "../support/fake-sanity"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

const DAYS = 24 * 60
const DIGEST = "Pagamentos a verificar"

let shop: Shop

// The id the storefront gives to the document of a transaction.
const idOf = (name: string) =>
  `paymentEvent.${createHash("sha256")
    .update(`txn-${name}`)
    .digest("hex")
    .slice(0, 32)}`

const report = (
  name: string,
  minutesAgo: number,
  overrides: Partial<FakeDocInput> = {}
): FakeDocInput => ({
  _id: idOf(name),
  _type: "paymentEvent",
  orderId: ORDER_A,
  orderNumber: "CM-1001",
  transactionNsu: `txn-${name}`,
  slug: `slug-${name}`,
  source: "webhook",
  status: "pendente",
  attempts: 1,
  receivedAt: minutesFromNow(-minutesAgo),
  ...overrides,
})

const open = async (...docs: FakeDocInput[]) => {
  shop = await openShop(sanity, [productDoc(), orderDoc(), ...docs])
}

const run = async () => (await import("@lib/jobs/payments")).runPaymentsJob()

const notPaid = () =>
  shop.net.on(PAYMENT_CHECK, () => ({ success: true, paid: false }))

const digests = () => shop.emails().filter((email) => email.subject === DIGEST)

const keys = (subject: (subject: string) => boolean) =>
  shop.net
    .callsTo(RESEND)
    .filter((call) => subject((call.body as { subject: string }).subject))
    .map(idempotencyKey)

const event = (name: string) => shop.doc(idOf(name))

beforeEach(() => open())

describe("confirming pending reports", () => {
  it("pays the order as the webhook would", async () => {
    await open(report("one", 6))

    expect(await run()).toMatchObject({ confirmed: 1, failed: 0 })

    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.doc("piece-1").inventory).toBe(0)
    expect(event("one").status).toBe("resolvido")
    expect(shop.confirmations()).toHaveLength(1)
    expect(shop.sales()).toHaveLength(1)
  })

  it("leaves a report younger than five minutes alone", async () => {
    await open(report("one", 4))

    expect(await run()).toMatchObject({ confirmed: 0, waiting: 0 })

    expect(shop.net.calls).toHaveLength(0)
    expect(shop.doc(ORDER_A).status).toBe("aguardando_pagamento")
  })

  it("counts the attempt when the payment is still not confirmed", async () => {
    await open(report("one", 6))
    notPaid()

    expect(await run()).toMatchObject({ waiting: 1, failed: 0 })

    expect(event("one")).toMatchObject({
      status: "pendente",
      attempts: 2,
      lastError: "payment_check: not paid",
    })
    expect(shop.emails()).toHaveLength(0)
  })

  it("goes on after a report that fails", async () => {
    await open(
      report("broken", 30, { orderId: "order.broken" }),
      report("one", 6)
    )
    shop.fake.beforeFetch = (_query, params) => {
      if (params.id === "order.broken") throw new Error("read failed")
    }

    expect(await run()).toMatchObject({ confirmed: 1, failed: 1 })

    expect(shop.doc(ORDER_A).status).toBe("pago")
  })

  it("takes at most fifty reports, the oldest first", async () => {
    await open(
      ...Array.from({ length: 51 }, (_, index) =>
        report(`r${index}`, 100 - index)
      )
    )
    notPaid()

    expect(await run()).toMatchObject({ waiting: 50 })

    expect(event("r0").attempts).toBe(2)
    expect(event("r50").attempts).toBe(1)
  })

  it("ignores the unpublished draft of a report", async () => {
    await open(report("one", 6, { _id: `drafts.${idOf("one")}` }))

    expect(await run()).toMatchObject({ confirmed: 0, digested: 0 })

    expect(shop.net.calls).toHaveLength(0)
  })

  it("hands over a report whose order is gone", async () => {
    await open(report("one", 6, { orderId: "order.gone" }))

    expect(await run()).toMatchObject({ expired: 1, failed: 0 })

    expect(event("one")).toMatchObject({
      status: "atencao",
      outcome: "unknown_order",
    })
    expect(shop.alerts()).toHaveLength(1)
  })
})

describe("missing alerts", () => {
  const attention = (overrides: Partial<FakeDocInput> = {}) =>
    report("one", 1, {
      status: "atencao",
      outcome: "underpaid",
      ...overrides,
    })

  it("are sent once", async () => {
    await open(attention())

    expect(await run()).toMatchObject({ alerted: 1 })
    expect(await run()).toMatchObject({ alerted: 0 })

    expect(shop.alerts()).toHaveLength(1)
    expect(event("one").alertSentAt).toBeTruthy()
  })

  it("count as failed while they cannot be sent", async () => {
    await open(attention())
    shop.net.on(RESEND, () => new Response("{}", { status: 500 }))

    expect(await run()).toMatchObject({ alerted: 0, failed: 1 })

    expect(event("one").alertSentAt).toBeUndefined()
  })

  it("are not sent for an outcome without an alert", async () => {
    await open(attention({ outcome: "paid" }))

    expect(await run()).toMatchObject({ alerted: 0, failed: 0 })

    expect(shop.emails()).toHaveLength(0)
  })
})

describe("a report pending for more than seven days", () => {
  it("goes to the owner with one alert", async () => {
    await open(report("one", 7 * DAYS + 1))
    notPaid()

    expect(await run()).toMatchObject({ expired: 1, digested: 0 })
    expect(await run()).toMatchObject({ expired: 0 })

    expect(event("one")).toMatchObject({
      status: "atencao",
      outcome: "inconclusive",
    })
    expect(shop.alerts()).toHaveLength(1)
    expect(shop.doc(ORDER_A).status).toBe("aguardando_pagamento")
  })

  it("is tried one last time first", async () => {
    await open(report("one", 8 * DAYS))

    expect(await run()).toMatchObject({ confirmed: 1, expired: 0 })

    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.alerts()).toHaveLength(0)
  })

  it("keeps waiting until then", async () => {
    await open(report("one", 7 * DAYS - 5))
    notPaid()

    expect(await run()).toMatchObject({ waiting: 1, expired: 0 })

    expect(event("one").status).toBe("pendente")
  })
})

describe("the digest", () => {
  it("lists the reports pending for more than an hour", async () => {
    await open(report("old", 61), report("new", 30))
    notPaid()

    expect(await run()).toMatchObject({ digested: 1 })

    const [digest] = digests()
    expect(digest.to).toEqual([STORE_EMAIL])
    expect(digest.html).toContain("CM-1001")
    expect(digest.html).toContain("txn-old")
    expect(digest.html).not.toContain("txn-new")
    expect(digest.html).toContain("app da InfinitePay")
  })

  it("is not sent when there is nothing to list", async () => {
    expect(await run()).toMatchObject({ digested: 0 })

    expect(shop.emails()).toHaveLength(0)
    expect(shop.fake.docs.all("jobState")).toHaveLength(0)
  })

  it("is sent at most once a day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2030-01-10T12:00:00Z"))
    await open(report("one", 120))
    notPaid()

    await run()
    vi.setSystemTime(new Date("2030-01-10T23:00:00Z"))
    expect(await run()).toMatchObject({ digested: 0 })
    expect(digests()).toHaveLength(1)

    vi.setSystemTime(new Date("2030-01-11T07:00:00Z"))
    expect(await run()).toMatchObject({ digested: 1 })
    expect(digests()).toHaveLength(2)
    vi.useRealTimers()
  })

  it("may be sent later the same day when sending failed", async () => {
    await open(report("one", 120))
    notPaid()
    shop.net.on(RESEND, () => new Response("{}", { status: 500 }))

    expect(await run()).toMatchObject({ digested: 0, failed: 1 })
    shop.net.on(RESEND, () => ({ id: "fake" }))

    expect(await run()).toMatchObject({ digested: 1, failed: 0 })
  })
})

describe("two runs at the same time", () => {
  it.each([
    ["on the first day", []],
    [
      "on a later day",
      [{ _id: "jobState.paymentDigest", _type: "jobState", day: "2000-01-01" }],
    ],
  ])("send one digest %s", async (_label, state) => {
    await open(report("one", 120), ...state)
    notPaid()
    together(shop, (mutations) =>
      JSON.stringify(mutations).includes("jobState.paymentDigest")
    )

    await Promise.all([run(), run()])

    expect(digests()).toHaveLength(1)
  })

  // Resend sends one email for requests that share a key.
  it("send one alert", async () => {
    await open(report("one", 7 * DAYS + 1))
    notPaid()
    together(shop, decides)

    await Promise.all([run(), run()])

    const sent = keys((subject) => subject.startsWith("⚠️"))
    expect(sent.length).toBeGreaterThan(0)
    expect(new Set(sent)).toEqual(
      new Set([`payment-alert/${idOf("one")}/inconclusive`])
    )
  })
})

describe("a run at the same moment as a webhook", () => {
  it("gives one paid order and one set of emails", async () => {
    expect((await shopWithPendingWebhook()).status).toBe(400)
    shop.net.on(PAYMENT_CHECK, () => ({
      success: true,
      paid: true,
      amount: 2500,
      paid_amount: 2500,
    }))
    together(shop, decides)

    const [counts, answer] = await Promise.all([run(), shop.webhook()])

    expect(answer.status).toBe(200)
    expect(counts).toMatchObject({ confirmed: 1, failed: 0 })
    expect(shop.doc(ORDER_A).status).toBe("pago")
    expect(shop.doc(ORDER_A).processedEvents).toEqual(["txn-1"])
    expect(shop.events()).toHaveLength(1)
    expect(shop.confirmations()).toHaveLength(1)
    expect(shop.sales()).toHaveLength(1)
    expect(shop.alerts()).toHaveLength(0)
  })

  // A report stored by a webhook that could not confirm it, six minutes ago.
  async function shopWithPendingWebhook() {
    notPaid()
    const answer = await shop.webhook()
    const [stored] = shop.events()
    shop.fake.docs.update(stored._id, { receivedAt: minutesFromNow(-6) })
    return answer
  }
})

describe("orders without payment events", () => {
  it("are not touched and nobody is emailed about them", async () => {
    const old = minutesFromNow(-30 * DAYS)
    await open(
      secondOrder({
        status: "aguardando_pagamento",
        createdAt: old,
        items: items("piece-1"),
      })
    )
    const before = [shop.doc(ORDER_A), shop.doc(ORDER_B)]

    await run()

    expect([shop.doc(ORDER_A), shop.doc(ORDER_B)]).toEqual(before)
    expect(shop.events()).toHaveLength(0)
    expect(shop.net.calls).toHaveLength(0)
  })
})
