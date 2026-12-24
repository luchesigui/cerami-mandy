import crypto from "node:crypto"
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
const WITH_PASSWORD = "com-senha@example.test"
const WITHOUT_PASSWORD = "sem-senha@example.test"
const UNKNOWN = "ninguem@example.test"

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let password: typeof import("@lib/auth/password")
let loginRoute: typeof import("@/app/api/auth/entrar-senha/route")
let signupRoute: typeof import("@/app/api/auth/cadastrar/route")
let changeRoute: typeof import("@/app/api/auth/senha/route")

const customer = (id: string, email: string, passwordHash?: string) => ({
  _id: `customer.${id}`,
  _type: "customer",
  name: "Pessoa de Teste",
  email,
  ...(passwordHash ? { passwordHash } : {}),
})

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2030-01-01T12:00:00Z") })
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("AUTH_SECRET", "fake-auth-secret-for-tests-only-000000")
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  cookieJar.clear()
  net = createFakeFetch()
  net.on(RESEND, () => ({ id: "fake" }))
  password = await import("@lib/auth/password")
  fake = createFakeSanity([
    // Six characters: accepted before the minimum went up.
    customer("a", WITH_PASSWORD, await password.hashPassword("antiga")),
    customer("b", WITHOUT_PASSWORD),
  ])
  sanity.client = fake.client
  loginRoute = await import("@/app/api/auth/entrar-senha/route")
  signupRoute = await import("@/app/api/auth/cadastrar/route")
  changeRoute = await import("@/app/api/auth/senha/route")
})

afterEach(() => {
  vi.useRealTimers()
})

type Handler = (req: NextRequest) => Promise<Response>

const send = (handler: Handler, body: unknown, ip = "192.0.2.1") =>
  handler(
    new NextRequest("https://shop.example.test/api/auth", {
      method: "POST",
      headers: { "x-real-ip": ip },
      body: JSON.stringify(body),
    })
  )

const login = (email: string, secret: string, ip?: string) =>
  send(loginRoute.POST, { email, password: secret }, ip)

const answer = async (res: Response) => ({
  status: res.status,
  headers: Object.fromEntries(res.headers),
  body: await res.text(),
})

describe("POST /api/auth/entrar-senha", () => {
  it("answers every failed login the same way", async () => {
    const wrong = await answer(await login(WITH_PASSWORD, "errada-123"))

    expect(wrong.status).toBe(400)
    expect(JSON.parse(wrong.body)).toEqual({
      error: "E-mail ou senha incorretos.",
    })
    expect(await answer(await login(UNKNOWN, "errada-123"))).toEqual(wrong)
    expect(await answer(await login(WITHOUT_PASSWORD, "errada-123"))).toEqual(
      wrong
    )
    expect(await answer(await login(UNKNOWN, "a".repeat(1025)))).toEqual(wrong)
    expect(cookieJar.size).toBe(0)
  })

  it("hashes once for every failed login, account or not", async () => {
    const scrypt = vi.spyOn(crypto, "scrypt")

    for (const email of [WITH_PASSWORD, WITHOUT_PASSWORD, UNKNOWN]) {
      await login(email, "errada-123")
    }

    expect(scrypt).toHaveBeenCalledTimes(3)
  })

  it("never hashes more than 1024 characters", async () => {
    const scrypt = vi.spyOn(crypto, "scrypt")

    await login(WITH_PASSWORD, "a".repeat(1025))
    await login(WITH_PASSWORD, "a".repeat(1024))

    expect(scrypt).toHaveBeenCalledTimes(1)
  })

  it("still accepts an old, shorter password", async () => {
    expect((await login(WITH_PASSWORD, "antiga")).status).toBe(200)
  })

  it("limits one address even when the IP changes", async () => {
    for (let i = 0; i < 10; i++) {
      await login(WITH_PASSWORD, "errada-123", `192.0.2.${i}`)
    }
    const res = await login(WITH_PASSWORD, "antiga", "192.0.2.99")

    expect(res.status).toBe(429)
    expect(res.headers.get("Retry-After")).toBe("600")
  })

  it("limits one IP across addresses", async () => {
    for (let i = 0; i < 30; i++) {
      await login(`p${i}@example.test`, "errada-123")
    }

    expect((await login(WITH_PASSWORD, "antiga")).status).toBe(429)
  })
})

describe("POST /api/auth/cadastrar with an existing account", () => {
  const form = (email: string) => ({
    name: "Outra Pessoa",
    email,
    password: "senha-nova-123",
  })

  const sentCode = () => {
    const email = net.callsTo(RESEND).at(-1)!.body as { subject: string }
    return email.subject.match(/\d{6}/)![0]
  }

  it("answers the first step like for a new address", async () => {
    const existing = await answer(
      await send(signupRoute.POST, form(WITH_PASSWORD))
    )
    const unknown = await answer(await send(signupRoute.POST, form(UNKNOWN)))

    expect(existing.status).toBe(200)
    expect(existing).toEqual(unknown)
    expect(net.callsTo(RESEND)).toHaveLength(2)
  })

  it("keeps the password and starts no session after the code", async () => {
    const before = fake.docs.get("customer.a")
    await send(signupRoute.POST, form(WITH_PASSWORD))

    const res = await send(signupRoute.POST, {
      ...form(WITH_PASSWORD),
      code: sentCode(),
    })

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ hasPassword: true })
    expect(fake.docs.get("customer.a")).toEqual(before)
    expect(cookieJar.size).toBe(0)
  })

  it("does not reveal the account to a wrong code", async () => {
    await send(signupRoute.POST, form(WITH_PASSWORD))
    const code = sentCode() === "111111" ? "222222" : "111111"

    const res = await send(signupRoute.POST, {
      ...form(WITH_PASSWORD),
      code,
    })

    expect(await res.text()).not.toContain("conta")
  })
})

describe("new passwords", () => {
  it.each([
    ["1234567", false],
    ["12345678", true],
    ["a".repeat(128), true],
    ["a".repeat(129), false],
    ["        ", false],
  ])("accepts %j: %s", (value, valid) => {
    expect(password.isValidPassword(value)).toBe(valid)
  })

  it("applies them to sign-up", async () => {
    const res = await send(signupRoute.POST, {
      name: "Pessoa de Teste",
      email: UNKNOWN,
      password: "1234567",
    })

    expect(res.status).toBe(400)
    expect(net.callsTo(RESEND)).toHaveLength(0)
  })

  async function signIn() {
    expect((await login(WITH_PASSWORD, "antiga")).status).toBe(200)
  }

  const change = (currentPassword: string, newPassword: string) =>
    send(changeRoute.POST, { currentPassword, newPassword })

  it("applies them to a password change", async () => {
    await signIn()

    expect((await change("antiga", "1234567")).status).toBe(400)
    expect((await change("antiga", "a".repeat(129))).status).toBe(400)
    expect((await change("antiga", "12345678")).status).toBe(200)
    expect((await login(WITH_PASSWORD, "12345678")).status).toBe(200)
  })

  it("limits guesses of the current password", async () => {
    await signIn()

    for (let i = 0; i < 10; i++) {
      expect((await change("errada-123", "12345678")).status).toBe(400)
    }

    expect((await change("antiga", "12345678")).status).toBe(429)
  })
})
