import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { FAKE_ADDRESS, FAKE_CUSTOMER, productDoc } from "../support/fixtures"
import { stubShopEnv } from "../support/mocks"
import { minutesFromNow, PAYMENT_CHECK } from "../support/shop"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const SECRET = "fake-fair-mode-secret"
const LINKS = "https://api.checkout.infinitepay.io/links"
const RESEND = "https://api.resend.com/emails"

const piece = (id: string, title: string, inventory = 1) =>
  productDoc({
    _id: id,
    title,
    slug: { _type: "slug", current: id },
    inventory,
  })

const interest = (n: number, email: string, productId: string) => ({
  _id: `fair-interest.${n}`,
  _type: "fairInterest",
  email,
  product: { _type: "reference", _ref: productId },
  createdAt: new Date().toISOString(),
})

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>

beforeEach(() => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("FAIR_MODE_SECRET", SECRET)
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  fake = createFakeSanity([
    piece("piece-sold", "Caneca vendida na feira"),
    piece("piece-free", "Copo ainda disponível"),
    productDoc({
      ...piece("drafts.piece-sold", "Caneca vendida na feira"),
    }),
    interest(1, "vendida@example.test", "piece-sold"),
    interest(2, "livre@example.test", "piece-free"),
  ])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(LINKS, () => ({ url: "https://checkout.example.test/link" }))
  net.on(RESEND, () => ({ id: "fake" }))
})

const admin = async (body: unknown, authorization?: string) => {
  const { POST } = await import("@/app/api/admin/modo-feirinha/route")
  const res = await POST(
    new Request("https://shop.example.test/api/admin/modo-feirinha", {
      method: "POST",
      headers: authorization ? { authorization } : {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  )
  return { status: res.status, body: await res.json() }
}

const checkoutPiece = async (productId: string) => {
  const { POST } = await import("@/app/api/checkout/route")
  const res = await POST(
    new NextRequest("https://shop.example.test/api/checkout", {
      method: "POST",
      headers: { "x-real-ip": "192.0.2.20" },
      body: JSON.stringify({
        customer: FAKE_CUSTOMER,
        address: FAKE_ADDRESS,
        productIds: [productId],
        shippingServiceId: 0,
      }),
    })
  )
  return { status: res.status, body: await res.json() }
}

async function payOnline(id: string) {
  net.on(PAYMENT_CHECK, () => ({
    success: true,
    paid: true,
    amount: 2500,
    paid_amount: 2500,
  }))
  const { confirmPayment, getOrder } = await import("@lib/orders")
  const paid = await confirmPayment((await getOrder(id))!, {
    transactionNsu: "txn-1",
    slug: "pay",
  })
  expect(paid.outcome).toBe("paid")
}

const sentTo = () =>
  net.callsTo(RESEND).map((call) => (call.body as { to: string[] }).to.join())

describe("fair mode admin route authentication", () => {
  it.each([
    ["no Authorization header", undefined],
    ["a wrong secret", "Bearer wrong-secret"],
    ["the secret without Bearer", "another-secret"],
  ])("answers 401 to %s and changes nothing", async (_label, header) => {
    const res = await admin({ action: "on" }, header)

    expect(res.status).toBe(401)
    expect(fake.docs.get("fairMode")).toBeUndefined()
  })

  it("answers 503 while the secret is not set", async () => {
    vi.stubEnv("FAIR_MODE_SECRET", "")

    const res = await admin({ action: "on" }, "Bearer ")

    expect(res.status).toBe(503)
    expect(fake.docs.get("fairMode")).toBeUndefined()
  })
})

describe("fair mode through the admin route", () => {
  it("reports the state and the listed pieces", async () => {
    const res = await admin({ action: "status" }, `Bearer ${SECRET}`)

    expect(res.status).toBe(200)
    expect(res.body.active).toBe(false)
    expect(
      res.body.products.map((p: { id: string; available: boolean }) => [
        p.id,
        p.available,
      ])
    ).toEqual(
      expect.arrayContaining([
        ["piece-sold", true],
        ["piece-free", true],
      ])
    )
  })

  it("refuses an unknown action", async () => {
    const res = await admin({ action: "toggle" }, `Bearer ${SECRET}`)

    expect(res.status).toBe(400)
  })

  it("turns on and blocks the checkout, with no order and no reservation", async () => {
    const on = await admin({ action: "on" }, `Bearer ${SECRET}`)

    expect(on).toMatchObject({
      status: 200,
      body: { active: true, reservations: [], fairId: expect.any(String) },
    })
    expect(fake.docs.get("fairMode")).toMatchObject({ active: true })
    expect(
      (await admin({ action: "status" }, `Bearer ${SECRET}`)).body.active
    ).toBe(true)

    const res = await checkoutPiece("piece-free")

    expect(res.status).toBe(409)
    expect(res.body.error).toContain("feirinha")
    expect(fake.docs.all("order")).toHaveLength(0)
    expect(fake.docs.get("piece-free")).not.toHaveProperty("reservedBy")
    expect(net.callsTo(LINKS)).toHaveLength(0)
  })

  it("turns off, marks the sold pieces and emails only interests in pieces still available", async () => {
    await admin({ action: "on" }, `Bearer ${SECRET}`)

    const off = await admin(
      { action: "off", soldProductIds: ["piece-sold"] },
      `Bearer ${SECRET}`
    )

    expect(off.status).toBe(200)
    expect(off.body).toEqual({
      soldMarked: 1,
      emailed: 1,
      failed: 0,
      skipped: 1,
    })
    expect(fake.docs.get("fairMode")).toMatchObject({ active: false })
    expect(fake.docs.get("piece-sold")).toMatchObject({
      inventory: 0,
      soldAt: expect.any(String),
    })
    expect(fake.docs.get("drafts.piece-sold")).toMatchObject({ inventory: 0 })
    expect(fake.docs.get("piece-free")).toMatchObject({ inventory: 1 })

    expect(sentTo()).toEqual(["livre@example.test"])
    const [email] = net.callsTo(RESEND)
    expect(JSON.stringify(email.body)).toContain("Copo ainda disponível")
    expect(JSON.stringify(email.body)).toContain("adicionar=piece-free")
    expect(fake.docs.get("fair-interest.2")).toMatchObject({
      outcome: "notified",
      notifiedAt: expect.any(String),
    })
    expect(fake.docs.get("fair-interest.1")).toMatchObject({ outcome: "sold" })
    expect(fake.docs.get("fair-interest.1")).not.toHaveProperty("notifiedAt")

    // The fair is over: the site sells again.
    const res = await checkoutPiece("piece-free")
    expect(res.status).toBe(200)
  })

  it("does not email the same interest twice when the fair ends again", async () => {
    await admin({ action: "on" }, `Bearer ${SECRET}`)
    await admin(
      { action: "off", soldProductIds: ["piece-sold"] },
      `Bearer ${SECRET}`
    )
    const again = await admin({ action: "off" }, `Bearer ${SECRET}`)

    expect(again.body).toEqual({
      alreadyClosed: true,
      soldMarked: 0,
      emailed: 0,
      failed: 0,
      skipped: 0,
    })
    expect(sentTo()).toEqual(["livre@example.test"])
  })

  it("retries only the failed availability email when ending the fair again", async () => {
    await admin({ action: "on" }, `Bearer ${SECRET}`)
    const retry = "segunda@example.test"
    fake.docs.set(interest(3, retry, "piece-free"))
    net.on(RESEND, ({ body }) =>
      (body as { to: string[] }).to.includes(retry)
        ? new Response(null, { status: 503 })
        : { id: "fake" }
    )
    const end = () =>
      admin(
        { action: "off", soldProductIds: ["piece-sold"] },
        `Bearer ${SECRET}`
      )

    const first = await end()
    expect(first.body).toMatchObject({ emailed: 1, failed: 1, skipped: 1 })
    expect(fake.docs.get("fair-interest.3")).not.toHaveProperty("notifiedAt")

    net.on(RESEND, () => ({ id: "fake" }))
    const again = await end()
    expect(again.body).toMatchObject({ emailed: 1, failed: 0, skipped: 0 })
    expect(sentTo().sort()).toEqual(["livre@example.test", retry, retry])
    expect(fake.docs.get("fair-interest.3")).toMatchObject({
      outcome: "notified",
    })
  })

  it("refuses a sold list that is not a list of ids", async () => {
    const res = await admin(
      { action: "off", soldProductIds: "piece-sold" },
      `Bearer ${SECRET}`
    )

    expect(res.status).toBe(400)
    expect(fake.docs.get("piece-sold")).toMatchObject({ inventory: 1 })
  })
})

const fair = (action: string, details = {}) =>
  admin({ action, ...details }, `Bearer ${SECRET}`)
const sale = (quantity: number) => ({ productId: "piece-sold", quantity })

describe("fair stock and online reservations", () => {
  it("keeps one blind box for an online order and mirrors the remaining units to the draft", async () => {
    fake.docs.update("piece-sold", { inventory: 5 })
    expect((await checkoutPiece("piece-sold")).status).toBe(200)
    const order = fake.docs.all("order")[0]
    const reservation = {
      id: "piece-sold",
      orderNumber: order.number,
      fairStock: 4,
      reservedUntil: expect.any(String),
    }
    const on = await fair("on")
    expect(on.body.reservations).toMatchObject([reservation])
    expect((await fair("status")).body.reservations).toMatchObject([
      reservation,
    ])
    expect((await fair("on")).body.fairId).toBe(on.body.fairId)
    expect(JSON.stringify(on.body)).not.toContain(order._id)
    expect(JSON.stringify(on.body)).not.toContain(FAKE_CUSTOMER.email)

    const soldItems = [sale(5), { productId: "piece-free", quantity: 1 }]
    expect(
      await fair("off", { fairId: on.body.fairId, soldItems })
    ).toMatchObject({
      status: 409,
      body: {
        conflicts: [
          {
            productId: "piece-sold",
            quantity: 5,
            fairStock: 4,
            orderNumbers: [order.number],
          },
        ],
      },
    })
    expect(fake.docs.get("fairMode")?.active).toBe(true)
    expect(fake.docs.get("piece-free")?.inventory).toBe(1)
    expect(sentTo()).toEqual([])
    const off = await fair("off", {
      soldItems: [sale(4)],
      fairId: on.body.fairId,
    })
    expect(off).toMatchObject({
      status: 200,
      body: { soldMarked: 4, pending: 1 },
    })
    for (const id of ["piece-sold", "drafts.piece-sold"]) {
      expect(fake.docs.get(id)).toMatchObject({
        inventory: 1,
        reservedBy: order._id,
      })
    }
    expect(fake.docs.get("fair-interest.1")).not.toHaveProperty("outcome")
    expect(sentTo()).toEqual(["livre@example.test"])
    fake.docs.update("piece-sold", { reservedUntil: minutesFromNow(-1) })
    expect((await fair("off")).body).toMatchObject({
      soldMarked: 0,
      emailed: 1,
    })
    expect(sentTo()).toEqual(["livre@example.test", "vendida@example.test"])
  })

  it("deduplicates legacy ids and refuses a delayed close from an earlier fair", async () => {
    fake.docs.update("piece-sold", { inventory: 5 })
    const { fairId } = (await fair("on")).body
    const close = () =>
      fair("off", { fairId, soldProductIds: ["piece-sold", "piece-sold"] })
    expect((await close()).body.soldMarked).toBe(1)
    expect((await close()).body).toMatchObject({
      alreadyClosed: true,
      soldMarked: 0,
    })
    expect(fake.docs.get("piece-sold")?.inventory).toBe(4)
    expect(fake.docs.get("drafts.piece-sold")?.inventory).toBe(4)
    await fair("on")
    expect((await close()).status).toBe(409)
    expect(fake.docs.get("fairMode")?.active).toBe(true)
    expect(fake.docs.get("piece-sold")?.inventory).toBe(4)
  })

  it.each([0, -1, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid quantity %o",
    async (quantity) => {
      const { fairId } = (await fair("on")).body
      expect(
        (await fair("off", { fairId, soldItems: [{ ...sale(1), quantity }] }))
          .status
      ).toBe(400)
      expect(fake.docs.get("fairMode")?.active).toBe(true)
    }
  )

  it.each([
    { soldItems: [sale(1), sale(2)] },
    { soldItems: [null] },
    { soldItems: [sale(1)], soldProductIds: ["piece-free"] },
    { soldProductIds: ["drafts.piece-sold"] },
  ])("rejects ambiguous or malformed sales %o", async (details) => {
    const { fairId } = (await fair("on")).body
    expect((await fair("off", { fairId, ...details })).status).toBe(400)
    expect(fake.docs.get("fairMode")?.active).toBe(true)
  })

  it("reports a real payment through an already issued link without decrementing twice", async () => {
    await checkoutPiece("piece-sold")
    const order = fake.docs.all("order")[0]
    await fair("on")
    await payOnline(order._id)
    const result = await fair("off", { soldProductIds: ["piece-sold"] })
    expect(result).toMatchObject({
      status: 409,
      body: {
        conflicts: [
          {
            productId: "piece-sold",
            fairStock: 0,
            orderNumbers: [order.number],
          },
        ],
      },
    })
    expect(fake.docs.get("fairMode")?.active).toBe(true)
    expect(fake.docs.get("piece-sold")?.inventory).toBe(0)
    expect(fake.docs.get("fair-interest.1")).not.toHaveProperty("outcome")
    expect((await fair("off")).status).toBe(200)
    expect(fake.docs.get("fair-interest.1")?.outcome).toBe("sold")
  })

  it("does not commit a checkout if the fair begins during reservation", async () => {
    fake.beforeCommit = async (mutations) => {
      if (!mutations.some((m) => "create" in m && m.create._type === "order"))
        return
      fake.beforeCommit = undefined
      await fair("on")
    }
    expect(await checkoutPiece("piece-sold")).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("feirinha") },
    })
    expect(fake.docs.get("piece-sold")).not.toHaveProperty("reservedBy")
    expect(fake.docs.get("drafts.piece-sold")).not.toHaveProperty("reservedBy")
    expect(net.callsTo(LINKS)).toHaveLength(0)
  })

  it.each(["piece-sold", "drafts.piece-sold", "fairMode"])(
    "rolls the whole close back if %s changed",
    async (id) => {
      const { fairId } = (await fair("on")).body
      fake.beforeCommit = () => {
        fake.beforeCommit = undefined
        fake.docs.update(id, { title: "changed" })
      }
      expect((await fair("off", { fairId, soldItems: [sale(1)] })).status).toBe(
        409
      )
      expect(fake.docs.get("fairMode")?.active).toBe(true)
      expect(fake.docs.get("piece-sold")?.inventory).toBe(1)
      expect(fake.docs.get("drafts.piece-sold")?.inventory).toBe(1)
      expect(sentTo()).toEqual([])
    }
  )

  it("reports a completed close even if the notification queue cannot be read", async () => {
    fake.docs.update("piece-sold", { inventory: 5 })
    const { fairId } = (await fair("on")).body
    fake.beforeFetch = (query) => {
      if (query.includes("fairInterest")) throw new Error("private email")
    }
    const details = { fairId, soldItems: [sale(2)] }
    expect(await fair("off", details)).toMatchObject({
      status: 200,
      body: { soldMarked: 2, notificationsFailed: true },
    })
    expect(fake.docs.get("fairMode")?.active).toBe(false)
    fake.beforeFetch = undefined
    expect((await fair("off", details)).body).toMatchObject({
      soldMarked: 0,
      emailed: 2,
    })
    expect(fake.docs.get("piece-sold")?.inventory).toBe(3)
    expect(console.error).toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      "private email"
    )
  })

  it("refuses missing quantities, unknown ids and unversioned or stale quantity changes", async () => {
    const { fairId } = (await fair("on")).body
    expect((await fair("off", { soldItems: [sale(1)] })).status).toBe(400)
    expect(
      (await fair("off", { fairId, soldItems: [{ productId: "piece-sold" }] }))
        .status
    ).toBe(400)
    expect(
      await fair("off", { soldProductIds: ["piece-sold", "piece-unknown"] })
    ).toMatchObject({
      status: 409,
      body: { conflicts: [{ productId: "piece-unknown" }] },
    })
    expect(fake.docs.get("fairMode")?.active).toBe(true)
    expect(fake.docs.get("piece-sold")?.inventory).toBe(1)
    await fair("off")
    await fair("on")
    expect((await fair("off", { fairId, soldItems: [sale(1)] })).status).toBe(
      409
    )
    expect(fake.docs.get("fairMode")?.active).toBe(true)
    expect(fake.docs.get("piece-sold")?.inventory).toBe(1)
  })

  it("does not offer a new payment if a fair starts while InfinitePay prepares the link", async () => {
    net.on(LINKS, async () => {
      await fair("on")
      return { url: "https://checkout.example.test/link" }
    })
    expect((await checkoutPiece("piece-free")).status).toBe(409)
    expect(fake.docs.get("piece-free")).not.toHaveProperty("reservedBy")
    expect(fake.docs.all("order")[0]).toMatchObject({ status: "cancelado" })
    expect(fake.docs.all("order")[0].payment).not.toHaveProperty("checkoutUrl")
  })

  it("accepts only one of two simultaneous closes", async () => {
    fake.docs.update("piece-sold", { inventory: 5 })
    const { fairId } = (await fair("on")).body
    const close = () => fair("off", { fairId, soldItems: [sale(2)] })
    const results = await Promise.all([close(), close()])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(fake.docs.get("piece-sold")?.inventory).toBe(3)
    expect(fake.docs.get("drafts.piece-sold")?.inventory).toBe(3)
    expect(sentTo().sort()).toEqual([
      "livre@example.test",
      "vendida@example.test",
    ])
  })

  it("uses one delivery key per interest across a failed write after Resend accepts the email", async () => {
    await fair("on")
    fake.beforeCommit = (mutations) => {
      if (
        mutations.some(
          (m) =>
            "patch" in m && "id" in m.patch && m.patch.id === "fair-interest.2"
        )
      ) {
        throw new Error("failed to save the receipt")
      }
    }
    expect((await fair("off")).body.failed).toBe(1)
    fake.beforeCommit = undefined
    expect((await fair("off")).body.emailed).toBe(1)
    expect(
      net.callsTo(RESEND).map((c) => c.headers["idempotency-key"])
    ).toEqual([
      "fair/fair-interest.1",
      "fair/fair-interest.2",
      "fair/fair-interest.2",
    ])
  })
})

it("records both online and physical sales when the blind box had enough units", async () => {
  fake.docs.update("piece-sold", { inventory: 5 })
  await checkoutPiece("piece-sold")
  const order = fake.docs.all("order")[0]
  const { fairId } = (await fair("on")).body
  await payOnline(order._id)
  expect(await fair("off", { fairId, soldItems: [sale(3)] })).toMatchObject({
    status: 200,
    body: { soldMarked: 3, emailed: 2 },
  })
  expect(fake.docs.get("piece-sold")?.inventory).toBe(1)
  expect(fake.docs.get("drafts.piece-sold")?.inventory).toBe(1)
})

it("logs failed fair operations without passing customer data into the log or response", async () => {
  const { GET } = await import("@/app/api/modo-feirinha/route")
  const { POST } = await import("@/app/api/modo-feirinha/interesse/route")
  fake.beforeFetch = () => {
    throw new Error(FAKE_CUSTOMER.email)
  }
  expect((await fair("status")).status).toBe(500)
  expect((await GET()).status).toBe(500)
  const signup = await POST(
    new Request("https://shop.example.test/api/modo-feirinha/interesse", {
      method: "POST",
      body: JSON.stringify({
        email: FAKE_CUSTOMER.email,
        productId: "piece-free",
      }),
    })
  )
  expect(signup.status).toBe(500)
  expect(await signup.text()).not.toContain(FAKE_CUSTOMER.email)
  expect(console.error).toHaveBeenCalledWith(
    "[fair-mode] admin operation failed"
  )
  expect(console.error).toHaveBeenCalledWith("[fair-mode] status lookup failed")
  expect(console.error).toHaveBeenCalledWith(
    "[fair-mode] interest signup failed"
  )
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
    FAKE_CUSTOMER.email
  )
})
