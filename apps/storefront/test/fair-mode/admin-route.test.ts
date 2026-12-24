import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { FAKE_ADDRESS, FAKE_CUSTOMER, productDoc } from "../support/fixtures"
import { stubShopEnv } from "../support/mocks"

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

    expect(on).toEqual({ status: 200, body: { active: true } })
    expect(fake.docs.get("fairMode")).toMatchObject({ active: true })
    expect((await admin({ action: "status" }, `Bearer ${SECRET}`)).body.active).toBe(true)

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
      { action: "off", soldProductIds: ["piece-sold", "piece-unknown"] },
      `Bearer ${SECRET}`
    )

    expect(off.status).toBe(200)
    expect(off.body).toEqual({ soldMarked: 1, emailed: 1, failed: 0, skipped: 1 })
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
    expect(JSON.stringify(email.body)).toContain(
      "adicionar=piece-free"
    )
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
    await admin({ action: "off", soldProductIds: ["piece-sold"] }, `Bearer ${SECRET}`)
    const again = await admin({ action: "off" }, `Bearer ${SECRET}`)

    expect(again.body).toEqual({ soldMarked: 0, emailed: 0, failed: 0, skipped: 0 })
    expect(sentTo()).toEqual(["livre@example.test"])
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
