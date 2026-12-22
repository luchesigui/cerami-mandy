import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))

const NOW = Date.parse("2030-01-01T12:00:00Z")
const minutes = (n: number) => new Date(NOW + n * 60_000).toISOString()

let fake: FakeSanity
let jobs: typeof import("@lib/jobs/cleanup")

const counter = (id: string, expiresAt: string) => ({
  _id: `rateLimit.${id}`,
  _type: "rateLimit",
  count: 1,
  expiresAt,
})

const code = (id: string, windowStartedAt: string, expiresAt: string) => ({
  _id: `authOtp.${id}`,
  _type: "authOtp",
  codeHash: "fake-hash",
  attempts: 5,
  windowStartedAt,
  expiresAt,
})

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
  vi.resetModules()
  stubShopEnv()
  fake = createFakeSanity([])
  sanity.client = fake.client
  jobs = await import("@lib/jobs/cleanup")
})

afterEach(() => {
  vi.useRealTimers()
})

const ids = () =>
  fake.docs
    .all()
    .map((doc) => doc._id)
    .sort()

describe("cleanupExpired", () => {
  it("removes only what no longer counts", async () => {
    fake.docs.set(counter("old", minutes(-90)))
    fake.docs.set(counter("recent", minutes(-5)))
    fake.docs.set(counter("live", minutes(5)))
    fake.docs.set(code("old", minutes(-90), minutes(-75)))
    fake.docs.set(code("counting", minutes(-30), minutes(-15)))
    fake.docs.set(code("valid", minutes(-70), minutes(5)))
    fake.docs.set({ _id: "authOtp.used", _type: "authOtp", attempts: 0 })

    expect(await jobs.cleanupExpired()).toEqual({
      loginCodes: 2,
      rateLimits: 1,
    })
    expect(ids()).toEqual([
      "authOtp.counting",
      "authOtp.valid",
      "rateLimit.live",
      "rateLimit.recent",
    ])
    expect(await jobs.cleanupExpired()).toEqual({
      loginCodes: 0,
      rateLimits: 0,
    })
  })

  it("leaves a record that changed after it was read", async () => {
    fake.docs.set(code("old", minutes(-90), minutes(-75)))
    fake.beforeCommit = () => {
      fake.docs.update("authOtp.old", { windowStartedAt: minutes(0) })
    }

    expect(await jobs.cleanupExpired()).toMatchObject({ loginCodes: 0 })
    expect(ids()).toEqual(["authOtp.old"])
  })

  const counters = (n: number) => {
    for (let i = 0; i < n; i++) {
      fake.docs.set(counter(`c${String(i).padStart(5, "0")}`, minutes(-90)))
    }
  }

  it("removes counters in batches, at most 5000 in one run", async () => {
    counters(5020)
    const sizes: number[] = []
    fake.beforeCommit = (mutations) => {
      sizes.push(mutations.length)
    }

    expect(await jobs.cleanupExpired()).toMatchObject({ rateLimits: 5000 })
    expect(sizes).toEqual(Array(10).fill(500))
    expect(ids()).toHaveLength(20)
  })

  it("stops after a batch that comes back short", async () => {
    counters(520)
    let reads = 0
    fake.beforeFetch = (query) => {
      if (query.includes("rateLimit")) reads++
    }

    expect(await jobs.cleanupExpired()).toMatchObject({ rateLimits: 520 })
    expect(reads).toBe(2)
  })

  it("moves on even if a query still lists what was deleted", async () => {
    counters(1200)
    const before = fake.docs.all("rateLimit")
    // As a lagging index would, every query sees the deleted documents.
    fake.beforeFetch = () => {
      before.forEach((doc) => fake.docs.set(doc))
    }

    expect(await jobs.cleanupExpired()).toMatchObject({ rateLimits: 1200 })
  })

  it("starts no batch after about ten seconds", async () => {
    counters(1700)
    fake.beforeCommit = () => {
      vi.setSystemTime(Date.now() + 4000)
    }

    expect(await jobs.cleanupExpired()).toMatchObject({ rateLimits: 1500 })
    expect(ids()).toHaveLength(200)
  })

  // Sanity does not document the status for a document that is gone.
  it.each([
    { statusCode: 409 },
    {
      statusCode: 400,
      details: { items: [{ error: { type: "documentNotFoundError" } }] },
    },
  ])("goes on when another run got there first: %j", async (error) => {
    fake.docs.set(code("old", minutes(-90), minutes(-75)))
    counters(1)
    let first = true
    fake.beforeCommit = () => {
      if (!first) return
      first = false
      throw Object.assign(new Error("conflict"), error)
    }

    expect(await jobs.cleanupExpired()).toEqual({
      loginCodes: 0,
      rateLimits: 1,
    })
  })

  it("fails on any other error", async () => {
    fake.docs.set(code("old", minutes(-90), minutes(-75)))
    fake.beforeCommit = () => {
      throw Object.assign(new Error("broken"), { statusCode: 500 })
    }

    await expect(jobs.cleanupExpired()).rejects.toThrow("broken")
  })
})
