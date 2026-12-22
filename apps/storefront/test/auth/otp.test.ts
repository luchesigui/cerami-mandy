import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeFetch } from "../support/fake-fetch"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

// Counts how often a guess is compared with the stored code.
const compared = vi.hoisted(() => ({ count: 0 }))
vi.mock("@lib/safe-equal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lib/safe-equal")>()
  return {
    safeEqual: (a: string, b: string) => {
      compared.count++
      return actual.safeEqual(a, b)
    },
  }
})

const RESEND = "https://api.resend.com/emails"
const EMAIL = "cliente@example.test"
const START = Date.parse("2030-01-01T12:00:00Z")
const MINUTE = 60 * 1000

let fake: FakeSanity
let net: ReturnType<typeof createFakeFetch>
let otp: typeof import("@lib/auth/otp")
let consoleCalls: ReturnType<typeof vi.spyOn>[]

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START })
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.stubEnv("VERCEL", "")
  consoleCalls = (["log", "info", "warn", "error", "debug"] as const).map(
    (method) => vi.spyOn(console, method).mockImplementation(() => {})
  )
  compared.count = 0
  fake = createFakeSanity([])
  sanity.client = fake.client
  net = createFakeFetch()
  net.on(RESEND, () => ({ id: "fake" }))
  otp = await import("@lib/auth/otp")
})

afterEach(() => {
  vi.useRealTimers()
})

const sentCode = () => {
  const email = net.callsTo(RESEND).at(-1)!.body as { subject: string }
  return email.subject.match(/\d{6}/)![0]
}

async function newCode() {
  expect(await otp.requestOtp(EMAIL)).toEqual({ success: true })
  return sentCode()
}

// Never equal to the code.
const wrong = (code: string) => (code === "111111" ? "222222" : "111111")

const failFiveTimes = async (code: string) => {
  for (let i = 0; i < 5; i++) {
    expect((await otp.verifyOtp(EMAIL, wrong(code))).success).toBe(false)
  }
}

const record = () => fake.docs.all("authOtp")[0]

const logged = () =>
  JSON.stringify(consoleCalls.flatMap((spy) => spy.mock.calls))

describe("login codes", () => {
  it("compares at most five of 500 parallel guesses", async () => {
    const code = await newCode()

    const results = await Promise.all(
      Array.from({ length: 500 }, () => otp.verifyOtp(EMAIL, wrong(code)))
    )

    expect(results.every((result) => !result.success)).toBe(true)
    expect(compared.count).toBeGreaterThan(0)
    expect(compared.count).toBeLessThanOrEqual(5)
    expect(record().attempts).toBeLessThanOrEqual(5)
  })

  it("refuses the right code as the sixth guess", async () => {
    const code = await newCode()
    await failFiveTimes(code)

    const result = await otp.verifyOtp(EMAIL, code)

    expect(result).toEqual({
      success: false,
      error: expect.stringMatching(/Aguarde.*senha/),
      retryAfter: 3600,
    })
    expect(compared.count).toBe(5)
  })

  it("says to wait or use the password on the fifth wrong code", async () => {
    const code = await newCode()
    for (let i = 0; i < 4; i++) await otp.verifyOtp(EMAIL, wrong(code))

    expect(await otp.verifyOtp(EMAIL, wrong(code))).toMatchObject({
      error: expect.stringMatching(/Aguarde.*senha/),
    })
  })

  it("does not give a locked address a new code", async () => {
    await failFiveTimes(await newCode())
    const before = record()

    const result = await otp.requestOtp(EMAIL)

    expect(result).toMatchObject({ success: false, retryAfter: 3600 })
    expect(net.callsTo(RESEND)).toHaveLength(1)
    expect(record()).toEqual(before)
  })

  it("keeps the attempts when a new code is requested", async () => {
    const first = await newCode()
    for (let i = 0; i < 3; i++) await otp.verifyOtp(EMAIL, wrong(first))

    const second = await newCode()
    expect(record().attempts).toBe(3)
    for (let i = 0; i < 2; i++) await otp.verifyOtp(EMAIL, wrong(second))

    expect((await otp.verifyOtp(EMAIL, second)).success).toBe(false)
    expect(compared.count).toBe(5)
  })

  it("keeps the attempts when the code expires", async () => {
    const first = await newCode()
    for (let i = 0; i < 3; i++) await otp.verifyOtp(EMAIL, wrong(first))
    vi.setSystemTime(START + 20 * MINUTE)

    expect(await otp.verifyOtp(EMAIL, first)).toMatchObject({
      error: expect.stringMatching(/expirado/),
    })
    await newCode()

    expect(record().attempts).toBe(3)
  })

  it("starts over when the hour ends", async () => {
    await failFiveTimes(await newCode())
    vi.setSystemTime(START + 59 * MINUTE)
    expect((await otp.requestOtp(EMAIL)).success).toBe(false)

    vi.setSystemTime(START + 60 * MINUTE)
    const code = await newCode()

    expect((await otp.verifyOtp(EMAIL, code)).success).toBe(true)
  })

  it("starts over after a successful login", async () => {
    const first = await newCode()
    for (let i = 0; i < 4; i++) await otp.verifyOtp(EMAIL, wrong(first))
    expect((await otp.verifyOtp(EMAIL, first)).success).toBe(true)

    await newCode()

    expect(record().attempts).toBe(0)
  })

  it("lets a code in only once", async () => {
    const code = await newCode()

    const results = await Promise.all([
      otp.verifyOtp(EMAIL, code),
      otp.verifyOtp(EMAIL, code),
    ])

    expect(results.filter((result) => result.success)).toHaveLength(1)
    expect((await otp.verifyOtp(EMAIL, code)).success).toBe(false)
  })

  it("lets one in when both have compared the right code", async () => {
    const code = await newCode()
    let second: Awaited<ReturnType<typeof otp.verifyOtp>> | undefined
    let writes = 0
    fake.beforeCommit = async () => {
      // The second write of the first login is the removal of the code.
      if (++writes === 2) second = await otp.verifyOtp(EMAIL, code)
    }

    const first = await otp.verifyOtp(EMAIL, code)

    expect(compared.count).toBe(2)
    expect([first.success, second?.success].sort()).toEqual([false, true])
  })

  it("tells the customer when the email is not sent", async () => {
    net.on(RESEND, () => new Response("no", { status: 500 }))

    const result = await otp.requestOtp(EMAIL)

    expect(result).toMatchObject({ success: false })
    expect(record().codeHash).toBeUndefined()
    expect((await otp.verifyOtp(EMAIL, sentCode())).success).toBe(false)
  })

  it("prints the code, without the email, in local development", async () => {
    vi.stubEnv("RESEND_API_KEY", "")
    vi.stubEnv("NODE_ENV", "development")

    expect(await otp.requestOtp(EMAIL)).toEqual({ success: true })

    const code = logged().match(/development login code: (\d{6})/)![1]
    expect(logged()).not.toContain("cliente")
    expect((await otp.verifyOtp(EMAIL, code)).success).toBe(true)
  })

  it.each([
    { NODE_ENV: "production" },
    { NODE_ENV: "test" },
    { NODE_ENV: "development", VERCEL: "1" },
  ])("fails without an email provider in %j", async (env) => {
    vi.stubEnv("RESEND_API_KEY", "")
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)

    expect((await otp.requestOtp(EMAIL)).success).toBe(false)
    expect(logged()).not.toMatch(/\d{6}/)
  })

  it("never logs the code or the email", async () => {
    const code = await newCode()
    await otp.verifyOtp(EMAIL, wrong(code))
    await otp.verifyOtp(EMAIL, code)
    net.on(RESEND, () => new Response("no", { status: 500 }))
    await otp.requestOtp(EMAIL)
    const failed = sentCode()
    fake.beforeCommit = (mutations) => {
      // As a client error would, this one carries what was being written.
      throw new Error(JSON.stringify(mutations))
    }
    await otp.requestOtp(EMAIL)

    expect(logged()).toContain("login code")
    for (const secret of [code, failed, "cliente"]) {
      expect(logged()).not.toContain(secret)
    }
  })
})
