import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { FAKE_CUSTOMER, orderDoc } from "../support/fixtures"
import { cookieJar } from "../support/mocks"
import { minutesFromNow, openShop, ORDER_A, type Shop } from "../support/shop"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

const ID = ORDER_A.replace(/^order\./, "")
const TOKEN = "fake-access-token"
const CHECKOUT = "https://checkout.example.test/link"
const ORDER_PAGE = `https://shop.example.test/pedido/${ID}`

let shop: Shop

const open = async (expiresInMinutes = 30) => {
  shop = await openShop(sanity, [
    orderDoc({
      payment: {
        provider: "infinitepay",
        checkoutUrl: CHECKOUT,
        expiresAt: minutesFromNow(expiresInMinutes),
      },
    }),
  ])
}

beforeEach(() => {
  cookieJar.clear()
  vi.stubEnv("AUTH_SECRET", "fake-auth-secret-with-at-least-32-characters")
})

const signIn = async (email: string) => {
  const { signSession, SESSION_COOKIE_NAME } = await import("@lib/auth/session")
  cookieJar.set(SESSION_COOKIE_NAME, {
    name: SESSION_COOKIE_NAME,
    value: signSession({ customerId: "customer.test", email }),
  })
}

const pay = async (token?: string) => {
  const route = await import("@/app/api/pedidos/[id]/pagar/route")
  const url = new URL(`https://shop.example.test/api/pedidos/${ID}/pagar`)
  if (token) url.searchParams.set("t", token)
  const res = await route.GET(new NextRequest(url), {
    params: Promise.resolve({ id: ID }),
  })
  return { status: res.status, to: res.headers.get("location") }
}

const read = async (token?: string) => {
  const route = await import("@/app/api/pedidos/[id]/route")
  const url = new URL(`https://shop.example.test/api/pedidos/${ID}`)
  if (token) url.searchParams.set("t", token)
  const res = await route.GET(new NextRequest(url), {
    params: Promise.resolve({ id: ID }),
  })
  return res.status
}

describe("returning to the payment", () => {
  it.each([undefined, "wrong-token"])(
    "lets the signed in owner through with token %o",
    async (token) => {
      await open()
      await signIn(FAKE_CUSTOMER.email.toUpperCase())

      expect(await pay(token)).toEqual({ status: 303, to: CHECKOUT })
      expect(await read(token)).toBe(200)
    }
  )

  it.each([undefined, "wrong-token"])(
    "refuses another customer with token %o",
    async (token) => {
      await open()
      await signIn("outra@example.test")

      expect((await pay(token)).status).toBe(404)
      expect(await read(token)).toBe(404)
    }
  )

  it.each([undefined, "wrong-token"])(
    "refuses a visitor with no session and token %o",
    async (token) => {
      await open()

      expect((await pay(token)).status).toBe(404)
    }
  )

  it("pauses an existing payment during the fair and resumes it only before expiry", async () => {
    await open()
    shop.fake.docs.set({ _id: "fairMode", _type: "fairMode", active: true })
    expect(await pay(TOKEN)).toEqual({
      status: 303,
      to: `${ORDER_PAGE}?t=${TOKEN}`,
    })
    expect((await shop.returnPage({})).body).toMatchObject({ fairMode: true })
    shop.fake.docs.update("fairMode", { active: false })
    expect(await pay(TOKEN)).toEqual({ status: 303, to: CHECKOUT })
    expect((await shop.returnPage({})).body.fairMode).toBeFalsy()
  })

  it("never hands out a payment link if the fair document is malformed", async () => {
    await open()
    shop.fake.docs.set({ _id: "fairMode", _type: "fairMode", active: "false" })
    expect(await pay(TOKEN)).toEqual({ status: 503, to: null })
    expect(await shop.returnPage({})).toMatchObject({
      status: 200,
      body: { status: "aguardando_pagamento", number: "CM-1001", fairMode: null },
    })
  })

  it("lets the token through without a session", async () => {
    await open()

    expect(await pay(TOKEN)).toEqual({ status: 303, to: CHECKOUT })
  })

  it("goes back to the order page with a token that opens it", async () => {
    await open(-1)

    expect(await pay(TOKEN)).toEqual({
      status: 303,
      to: `${ORDER_PAGE}?t=${TOKEN}`,
    })
  })

  it.each([undefined, "wrong-token"])(
    "goes back to the order page without token %o",
    async (token) => {
      await open(-1)
      await signIn(FAKE_CUSTOMER.email)

      expect(await pay(token)).toEqual({ status: 303, to: ORDER_PAGE })
    }
  )
})
