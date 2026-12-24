import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { FAKE_ADDRESS, FAKE_CUSTOMER, productDoc } from "../support/fixtures"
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

const LINKS = "https://api.checkout.infinitepay.io/links"

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2030-01-01T12:00:00Z") })
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("AUTH_SECRET", "fake-auth-secret-for-tests-only-000000")
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  cookieJar.clear()
  fake = createFakeSanity(
    Array.from({ length: 20 }, (_, i) => productDoc({ _id: `piece-${i}` }))
  )
  sanity.client = fake.client
  net = createFakeFetch()
  net.on("https://api.resend.com/emails", () => ({ id: "fake" }))
  net.on("https://viacep.com.br/*", () => ({ localidade: "Cidade" }))
  net.on(LINKS, () => ({ url: "https://checkout.example.test/link" }))
})

afterEach(() => {
  vi.useRealTimers()
})

type Visitor = { ip: string; email: string; index: number }

const post = (ip: string, body: unknown) =>
  new NextRequest("https://shop.example.test/api", {
    method: "POST",
    headers: { "x-real-ip": ip },
    body: JSON.stringify(body),
  })

const login = async ({ ip, email }: Visitor) => {
  const { POST } = await import("@/app/api/auth/entrar-senha/route")
  return POST(post(ip, { email, password: "errada-123" }))
}

const codeRequest = async ({ ip, email }: Visitor) => {
  const { POST } = await import("@/app/api/auth/solicitar-codigo/route")
  return POST(post(ip, { email }))
}

const codeCheck = async ({ ip, email }: Visitor) => {
  const { POST } = await import("@/app/api/auth/verificar-codigo/route")
  return POST(post(ip, { email, code: "000000" }))
}

const signUp = async (ip: string, email: string, code?: string) => {
  const { POST } = await import("@/app/api/auth/cadastrar/route")
  const form = { name: "Pessoa de Teste", password: "fake-password" }
  return POST(post(ip, { ...form, email, code }))
}

const passwordChange = async ({ ip, email }: Visitor) => {
  const { signSession, SESSION_COOKIE_NAME } = await import(
    "@lib/auth/session"
  )
  cookieJar.set(SESSION_COOKIE_NAME, {
    name: SESSION_COOKIE_NAME,
    value: signSession({ customerId: "customer.none", email }),
  })
  const { POST } = await import("@/app/api/auth/senha/route")
  return POST(post(ip, { newPassword: "fake-password" }))
}

// Every request asks for a piece that is still free.
const checkout = async ({ ip, email, index }: Visitor) => {
  const { POST } = await import("@/app/api/checkout/route")
  return POST(
    post(ip, {
      customer: { ...FAKE_CUSTOMER, email },
      address: FAKE_ADDRESS,
      productIds: [`piece-${index}`],
      shippingServiceId: 0,
    })
  )
}

const shippingQuote = async ({ ip }: Visitor) => {
  const { POST } = await import("@/app/api/frete/route")
  return POST(post(ip, { cep: "01001000", productIds: ["missing"] }))
}

const addressLookup = async ({ ip }: Visitor) => {
  const { GET } = await import("@/app/api/cep/[cep]/route")
  return GET(post(ip, {}), { params: Promise.resolve({ cep: "01001000" }) })
}

const fairInterest = async ({ ip, email }: Visitor) => {
  const { POST } = await import("@/app/api/modo-feirinha/interesse/route")
  return POST(post(ip, { productId: "missing", email }))
}

type Rule = {
  name: string
  // What stays the same between requests; everything else changes.
  by: "ip" | "email"
  max: number
  // The status of a request that was let through.
  status: number
  send: (visitor: Visitor) => Promise<Response>
}

const both = (
  name: string,
  send: Rule["send"],
  status: number,
  ip: number,
  email: number
): Rule[] => [
  { name, by: "ip", max: ip, status, send },
  { name, by: "email", max: email, status, send },
]

const RULES: Rule[] = [
  ...both("password login", login, 400, 30, 10),
  ...both("code request", codeRequest, 200, 20, 4),
  ...both("code check", codeCheck, 400, 30, 10),
  ...both("sign-up send", (v) => signUp(v.ip, v.email), 200, 20, 4),
  ...both("sign-up check", (v) => signUp(v.ip, v.email, "000000"), 400, 30, 10),
  ...both("password change", passwordChange, 404, 20, 10),
  ...both("checkout", checkout, 200, 15, 8),
  { name: "shipping quote", by: "ip", max: 120, status: 409, send: shippingQuote },
  { name: "address lookup", by: "ip", max: 60, status: 200, send: addressLookup },
  ...both("fair interest", fairInterest, 404, 30, 10),
]

const visitor = (by: Rule["by"], index: number): Visitor => ({
  ip: by === "ip" ? "198.51.100.1" : `192.0.2.${index}`,
  email: by === "email" ? "cliente@example.test" : `p${index}@example.test`,
  index,
})

describe("route limits, rule by rule", () => {
  it.each(RULES)(
    "allows $max requests of $name by $by",
    async ({ by, max, status, send }) => {
      for (let i = 0; i < max; i++) {
        expect((await send(visitor(by, i))).status).toBe(status)
      }
      const orders = fake.docs.all("order").length
      const links = net.callsTo(LINKS).length

      const res = await send(visitor(by, max))

      expect(res.status).toBe(429)
      expect(res.headers.get("Retry-After")).toBe("600")
      expect(fake.docs.all("order")).toHaveLength(orders)
      expect(net.callsTo(LINKS)).toHaveLength(links)
    }
  )

  it("creates an order and a payment link for every allowed checkout", async () => {
    for (let i = 0; i < 9; i++) await checkout(visitor("email", i))

    expect(fake.docs.all("order")).toHaveLength(8)
    expect(net.callsTo(LINKS)).toHaveLength(8)
  })
})
