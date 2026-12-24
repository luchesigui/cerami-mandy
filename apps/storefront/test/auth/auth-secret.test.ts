import crypto from "node:crypto"
import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { customerDoc, FAKE_CUSTOMER } from "../support/fixtures"
import { cookieJar, stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

const SECRET = "fake-auth-secret-for-tests-only-000000"

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let errors: unknown[][]

beforeEach(() => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("AUTH_SECRET", "")
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  errors = []
  vi.spyOn(console, "error").mockImplementation((...args) => {
    errors.push(args)
  })
  vi.spyOn(console, "info").mockImplementation(() => {})
  cookieJar.clear()
  fake = createFakeSanity([customerDoc()])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on("https://api.resend.com/emails", () => ({ id: "fake" }))
})

const load = () => import("@lib/auth/session")

const who = {
  customerId: customerDoc()._id,
  email: FAKE_CUSTOMER.email,
}

// A well formed cookie, signed with a value that is not AUTH_SECRET.
const cookieSignedWith = (key: string) => {
  const data = Buffer.from(
    JSON.stringify({ ...who, exp: Math.floor(Date.now() / 1000) + 60 })
  ).toString("base64url")
  const hmac = crypto.createHmac("sha256", key).update(data).digest("base64url")
  return `${data}.${hmac}`
}

describe("without AUTH_SECRET", () => {
  it("signs no session", async () => {
    const { signSession } = await load()

    expect(() => signSession(who)).toThrow("AUTH_SECRET")
  })

  it("accepts no session signed with another secret", async () => {
    const { getSession, verifySession, SESSION_COOKIE_NAME } = await load()
    const token = cookieSignedWith("fake-write-token")
    cookieJar.set(SESSION_COOKIE_NAME, {
      name: SESSION_COOKIE_NAME,
      value: token,
    })

    expect(verifySession(token)).toBeNull()
    expect(await getSession()).toBeNull()
  })

  it("logs one error per instance, however many pages load", async () => {
    const { GET } = await import("@/app/api/auth/sessao/route")

    for (let i = 0; i < 3; i++) {
      const res = await GET()
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        authenticated: false,
        customer: null,
      })
    }

    expect(errors).toEqual([[expect.stringContaining("AUTH_SECRET")]])
  })

  const email = FAKE_CUSTOMER.email
  const signUp = { name: "Pessoa de Teste", email, password: "fake-password" }

  it.each([
    ["solicitar-codigo", { email }],
    ["verificar-codigo", { email, code: "000000" }],
    ["cadastrar", signUp],
    ["cadastrar", { ...signUp, code: "000000" }],
    ["entrar-senha", { email, password: "fake-password" }],
    ["senha", { newPassword: "fake-password" }],
  ])(
    "answers a generic 500 from %s and does nothing: %j",
    async (route, body) => {
      const { POST } = (await import(`@/app/api/auth/${route}/route`)) as {
        POST: (req: NextRequest) => Promise<Response>
      }
      const before = JSON.stringify(fake.docs.all("customer"))

      const res = await POST(
        new NextRequest("https://shop.example.test/api/auth", {
          method: "POST",
          body: JSON.stringify(body),
        })
      )

      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({
        error:
          "Não foi possível acessar sua conta agora. Tente novamente mais tarde.",
      })
      expect(cookieJar.size).toBe(0)
      expect(net.callsTo("https://api.resend.com/emails")).toHaveLength(0)
      expect(JSON.stringify(fake.docs.all("customer"))).toBe(before)
    }
  )

  it("works again once the secret is set", async () => {
    vi.stubEnv("AUTH_SECRET", SECRET)
    const { signSession, verifySession } = await load()

    expect(verifySession(signSession(who))).toMatchObject(who)
    expect(errors).toEqual([])
  })
})
