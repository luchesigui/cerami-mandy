import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

type Limiter = typeof import("@lib/rate-limit")

const WINDOW_MS = 10 * 60 * 1000
const limit = { windowMs: WINDOW_MS, max: 3 }
const START = Date.parse("2030-01-01T12:00:00Z")

let fake: FakeSanity
let writes: number
let logged: unknown[][]

// Each call is a fresh module, as on another server instance.
async function instance(): Promise<Limiter> {
  vi.resetModules()
  return import("@lib/rate-limit")
}

const times = async (limiter: Limiter, n: number, key = "test:key") => {
  const answers: boolean[] = []
  for (let i = 0; i < n; i++) {
    answers.push(await limiter.isRateLimited(key, limit))
  }
  return answers
}

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  stubShopEnv()
  fake = createFakeSanity([])
  sanity.client = fake.client
  writes = 0
  fake.beforeCommit = () => {
    writes++
  }
  logged = []
  vi.spyOn(console, "error").mockImplementation((...args) => {
    logged.push(args)
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe("isRateLimited", () => {
  it("allows up to the maximum, then refuses until the window ends", async () => {
    const limiter = await instance()

    expect(await times(limiter, 4)).toEqual([false, false, false, true])
    vi.setSystemTime(START + WINDOW_MS)
    expect(await times(limiter, 1)).toEqual([false])
  })

  it("does not reach Sanity once over the limit on the instance", async () => {
    const limiter = await instance()

    await times(limiter, 50)

    expect(writes).toBe(3)
  })

  it("shares the count between instances", async () => {
    const first = await instance()
    const second = await instance()

    expect(await times(first, 2)).toEqual([false, false])
    expect(await times(second, 2)).toEqual([false, true])
    // The second instance now knows, and drops the rest on its own.
    const before = writes
    expect(await times(second, 5)).toEqual([true, true, true, true, true])
    expect(writes).toBe(before)
  })

  it("counts parallel requests of several instances exactly", async () => {
    const instances = [await instance(), await instance(), await instance()]

    const answers = await Promise.all(
      instances.flatMap((limiter) =>
        [1, 2, 3].map(() => limiter.isRateLimited("test:key", limit))
      )
    )

    expect(answers.filter((limited) => !limited)).toHaveLength(3)
  })

  it("stores a private document with a count and an expiry only", async () => {
    const limiter = await instance()

    await times(limiter, 2, "login:email:cliente@example.test")

    const [doc, ...others] = fake.docs.all("rateLimit")
    expect(others).toHaveLength(0)
    expect(doc._id).toMatch(/^rateLimit\.[0-9a-f]{64}$/)
    expect(Object.keys(doc).filter((key) => !key.startsWith("_"))).toEqual([
      "count",
      "expiresAt",
    ])
    expect(doc.count).toBe(2)
    expect(doc.expiresAt).toBe(new Date(START + WINDOW_MS).toISOString())
    expect(JSON.stringify(doc)).not.toContain("cliente")
  })

  it("does not drop long windows when cleaning up for short ones", async () => {
    const limiter = await instance()
    const long = { windowMs: 60 * 60 * 1000, max: 1 }
    await limiter.isRateLimited("long", long)
    vi.setSystemTime(START + 5 * 60 * 1000)
    // Enough other keys to trigger the cleanup, with a much shorter window.
    for (let i = 0; i < 10_001; i++) {
      await limiter.isRateLimited(`short:${i}`, {
        windowMs: 1000,
        max: 1,
        sharedAfter: 1,
      })
      if (i === 9000) vi.setSystemTime(START + 6 * 60 * 1000)
    }
    const before = writes

    expect(await limiter.isRateLimited("long", long)).toBe(true)
    expect(writes).toBe(before)
  })

  it("starts the shared count only past the threshold", async () => {
    const limiter = await instance()
    const busy = { windowMs: WINDOW_MS, max: 6, sharedAfter: 3 }
    const ask = () => limiter.isRateLimited("frete", busy)

    for (let i = 0; i < 3; i++) expect(await ask()).toBe(false)
    expect(writes).toBe(0)

    for (let i = 0; i < 3; i++) expect(await ask()).toBe(false)
    expect(fake.docs.all("rateLimit")[0].count).toBe(6)
    expect(await ask()).toBe(true)
  })

  it("answers from memory and logs once in a while when Sanity fails", async () => {
    fake.beforeCommit = () => {
      throw new Error("cliente@example.test is down")
    }
    const limiter = await instance()

    expect(await times(limiter, 4)).toEqual([false, false, false, true])
    await times(limiter, 3, "other")
    expect(logged).toHaveLength(1)
    expect(String(logged[0])).not.toContain("cliente")

    vi.setSystemTime(START + 61_000)
    await times(limiter, 1, "third")
    expect(logged).toHaveLength(2)
  })

  it("does not wait for a slow Sanity", async () => {
    fake.beforeCommit = () => new Promise(() => {})
    const limiter = await instance()

    const answer = limiter.isRateLimited("test:key", limit)
    await vi.advanceTimersByTimeAsync(1600)

    expect(await answer).toBe(false)
    expect(logged).toHaveLength(1)
  })
})

describe("rateLimitResponse", () => {
  it("says when to come back and stops at the first rule", async () => {
    const limiter = await instance()
    const one = { windowMs: WINDOW_MS, max: 1 }
    const rules = () =>
      limiter.rateLimitResponse(["a:ip", one], ["a:email", one])
    vi.setSystemTime(START + 9 * 60 * 1000)

    expect(await rules()).toBeNull()
    const res = await rules()

    expect(res?.status).toBe(429)
    expect(res?.headers.get("Retry-After")).toBe("60")
    // The refused request did not count against the second rule.
    expect(fake.docs.all("rateLimit").map((doc) => doc.count)).toEqual([1, 1])
  })
})
