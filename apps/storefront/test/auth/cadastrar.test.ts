import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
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

const RESEND = "https://api.resend.com/emails"

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let route: typeof import("@/app/api/auth/cadastrar/route")

beforeEach(async () => {
  // The start of a limiter window, so that no test straddles two of them.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2030-01-01T12:00:00Z") })
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("AUTH_SECRET", "fake-auth-secret-for-tests-only-000000")
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.spyOn(console, "info").mockImplementation(() => {})
  cookieJar.clear()
  fake = createFakeSanity([])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(RESEND, () => ({ id: "fake" }))
  route = await import("@/app/api/auth/cadastrar/route")
})

afterEach(() => {
  vi.useRealTimers()
})

const form = {
  name: "Pessoa de Teste",
  email: "cliente@example.test",
  password: "fake-password",
}

function post(body: unknown, ip = "192.0.2.1") {
  return route.POST(
    new NextRequest("https://shop.example.test/api/auth/cadastrar", {
      method: "POST",
      headers: { "x-forwarded-for": ip },
      body: JSON.stringify(body),
    })
  )
}

const emails = () =>
  net
    .callsTo(RESEND)
    .map((call) => call.body as { html: string; subject: string })

const sentCode = () => emails().at(-1)!.subject.match(/\d{6}/)![0]

describe("POST /api/auth/cadastrar", () => {
  it("does not put markup from the name into the email", async () => {
    const res = await post({
      ...form,
      name: `<a/href=https://example.test>clique</a>`,
    })

    expect(res.status).toBe(200)
    const [{ html }] = emails()
    expect(html).not.toContain("<a/href")
    expect(html).not.toContain("example.test")
    expect(html).toContain("Olá! Use o código")
  })

  it("leaves out a name that looks like a link", async () => {
    await post({ ...form, name: "example.test/oferta agora" })

    expect(JSON.stringify(emails())).not.toContain("example.test/oferta")
  })

  it("refuses a name over 100 characters", async () => {
    const res = await post({ ...form, name: "a".repeat(101) })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: "O nome deve ter no máximo 100 caracteres.",
    })
    expect(emails()).toHaveLength(0)
    expect((await post({ ...form, name: "a".repeat(100) })).status).toBe(200)
  })

  it.each([
    { name: 1 },
    { email: ["cliente@example.test"] },
    { password: 123456 },
    { code: 123456 },
  ])("answers 400 to a field that is not text: %j", async (field) => {
    const res = await post({ ...form, ...field })

    expect(res.status).toBe(400)
    expect(emails()).toHaveLength(0)
  })

  it("answers 400 to a body that is not an object", async () => {
    expect((await post(null)).status).toBe(400)
  })

  it("stops sending to one address after four requests", async () => {
    for (let i = 0; i < 4; i++) {
      expect((await post(form, `192.0.2.${i}`)).status).toBe(200)
    }
    const res = await post(
      { ...form, email: " Cliente@Example.test " },
      "192.0.2.9"
    )

    expect(res.status).toBe(429)
    expect(res.headers.get("Retry-After")).toBe("600")
    expect((await res.json()).error).toMatch(/Muitas tentativas/)
    expect(emails()).toHaveLength(4)
  })

  it("stops sending from one IP after twenty requests", async () => {
    for (let i = 0; i < 20; i++) {
      const res = await post({ ...form, email: `p${i}@example.test` })
      expect(res.status).toBe(200)
    }
    const res = await post({ ...form, email: "p20@example.test" })

    expect(res.status).toBe(429)
    expect(emails()).toHaveLength(20)
  })

  it("still confirms a code after the sending limit is reached", async () => {
    for (let i = 0; i < 4; i++) await post(form)
    expect((await post(form)).status).toBe(429)

    const res = await post({ ...form, code: sentCode() })

    expect(res.status).toBe(200)
    expect(fake.docs.all("customer")).toHaveLength(1)
  })

  it("limits the attempts to confirm a code", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await post({ ...form, code: "000000" })).status).toBe(400)
    }

    expect((await post({ ...form, code: "000000" })).status).toBe(429)
    expect((await post(form)).status).toBe(200)
  })
})
