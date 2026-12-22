import { createHmac } from "node:crypto"
import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { FAKE_ADDRESS, FAKE_CUSTOMER, orderDoc } from "../support/fixtures"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const SECRET = "fake-webhook-secret"
const RESEND = "https://api.resend.com/emails"

const shipped = orderDoc({ status: "enviado", trackingCode: "BR000TEST" })

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let route: typeof import("@/app/api/webhooks/sanity-order/route")

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("SANITY_WEBHOOK_SECRET", SECRET)
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "info").mockImplementation(() => {})
  fake = createFakeSanity([shipped])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(RESEND, () => ({ id: "email-1" }))
  route = await import("@/app/api/webhooks/sanity-order/route")
  // parseBody waits for Sanity to catch up before it returns.
  vi.useFakeTimers({ toFake: ["setTimeout"] })
  return () => vi.useRealTimers()
})

// The signature Sanity sends: HMAC-SHA256 over "<timestamp>.<body>".
function sign(payload: string, secret = SECRET) {
  const timestamp = Date.now()
  const hash = createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("base64url")
  return `t=${timestamp},v1=${hash}`
}

async function send(payload: string, signature?: string) {
  const request = new NextRequest(
    "https://shop.example.test/api/webhooks/sanity-order",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(signature ? { "sanity-webhook-signature": signature } : {}),
      },
      body: payload,
    }
  )
  let done = false
  const pending = route.POST(request).finally(() => {
    done = true
  })
  while (!done) await vi.advanceTimersByTimeAsync(1000)
  const response = await pending
  return { status: response.status, text: await response.text() }
}

const sendSigned = (body: unknown) => {
  const payload = JSON.stringify(body)
  return send(payload, sign(payload))
}

const emails = () => net.callsTo(RESEND)

describe("sanity-order webhook authentication", () => {
  it("answers 401 without order data when there is no signature", async () => {
    const response = await send(
      JSON.stringify({ _id: shipped._id, number: shipped.number })
    )

    expect(response).toEqual({ status: 401, text: '{"ok":false}' })
    expect(emails()).toHaveLength(0)
    for (const value of [
      FAKE_CUSTOMER.email,
      FAKE_CUSTOMER.cpf,
      FAKE_ADDRESS.street,
      String(shipped.accessToken),
    ]) {
      expect(response.text).not.toContain(value)
    }
  })

  it("answers 401 to a wrong or malformed signature", async () => {
    const payload = JSON.stringify({ _id: shipped._id })

    for (const signature of [sign(payload, "another-secret"), "nonsense"]) {
      expect(await send(payload, signature)).toEqual({
        status: 401,
        text: '{"ok":false}',
      })
    }
    expect(emails()).toHaveLength(0)
  })

  it("answers 401 to a body that is not JSON", async () => {
    for (const signature of [
      undefined,
      sign("not json", "another-secret"),
      "nonsense",
      sign("not json"),
    ]) {
      expect((await send("not json", signature)).status).toBe(401)
    }
  })

  it("answers 503 while the secret is not set", async () => {
    vi.stubEnv("SANITY_WEBHOOK_SECRET", "  ")

    const response = await sendSigned({ _id: shipped._id })

    expect(response).toEqual({ status: 503, text: '{"ok":false}' })
    expect(emails()).toHaveLength(0)
  })
})

describe("sanity-order webhook events", () => {
  it("emails the customer of a shipped order once", async () => {
    const first = await sendSigned({ _id: shipped._id })

    expect(first).toEqual({ status: 200, text: '{"ok":true}' })
    expect(emails()).toHaveLength(1)
    expect(emails()[0].body).toMatchObject({ to: [FAKE_CUSTOMER.email] })
    expect(fake.docs.get(shipped._id)?.shippedEmailSentAt).toBeTruthy()

    const again = await sendSigned({ _id: shipped._id })

    expect(again).toEqual({ status: 200, text: '{"ok":false}' })
    expect(emails()).toHaveLength(1)
  })

  it("ignores a recipient, a force flag and an order number", async () => {
    const extra = {
      toEmail: "other@example.test",
      force: true,
      number: shipped.number,
    }
    await sendSigned({ _id: shipped._id, ...extra })
    await sendSigned({ _id: shipped._id, ...extra })

    expect(emails()).toHaveLength(1)
    expect(emails()[0].body).toMatchObject({ to: [FAKE_CUSTOMER.email] })
  })

  it("answers 400 to a signed body without a usable _id", async () => {
    for (const body of [
      { number: shipped.number },
      { orderId: shipped._id },
      { _id: shipped.number },
      { _id: "piece-1" },
      { _id: 1 },
      null,
    ]) {
      expect(await sendSigned(body)).toEqual({
        status: 400,
        text: '{"ok":false}',
      })
    }
    expect(emails()).toHaveLength(0)
  })

  it("acknowledges a draft without sending", async () => {
    const response = await sendSigned({ _id: `drafts.${shipped._id}` })

    expect(response).toEqual({ status: 200, text: '{"ok":true}' })
    expect(emails()).toHaveLength(0)
  })

  it("sends nothing for an order that is not shipped", async () => {
    fake.docs.update(shipped._id, { status: "pago" })

    const response = await sendSigned({ _id: shipped._id })

    expect(response).toEqual({ status: 200, text: '{"ok":false}' })
    expect(emails()).toHaveLength(0)
  })

  it("answers 500 when the order cannot be read, so Sanity retries", async () => {
    fake.beforeFetch = () => {
      throw new Error("Sanity is down")
    }

    const response = await sendSigned({ _id: shipped._id })

    expect(response).toEqual({ status: 500, text: '{"ok":false}' })
  })
})
