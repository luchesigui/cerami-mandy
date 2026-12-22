import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { openShop, type Shop } from "../support/shop"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("next/headers", async () =>
  (await import("../support/mocks")).nextHeadersMock()
)

const SECRET = "fake-cron-secret"

let shop: Shop
let reads: number

beforeEach(async () => {
  shop = await openShop(sanity)
  vi.stubEnv("CRON_SECRET", SECRET)
  reads = 0
  shop.fake.beforeFetch = () => {
    reads++
  }
})

const call = async (authorization?: string) => {
  const route = await import("@/app/api/cron/diario/route")
  const res = await route.GET(
    new NextRequest("https://shop.example.test/api/cron/diario", {
      headers: authorization ? { authorization } : {},
    })
  )
  return { status: res.status, body: await res.json() }
}

describe("the daily job route", () => {
  it.each([undefined, "", "   "])(
    "answers 503 and reads nothing while CRON_SECRET is %o",
    async (value) => {
      vi.stubEnv("CRON_SECRET", value)

      expect((await call(`Bearer ${SECRET}`)).status).toBe(503)
      expect((await call("Bearer ")).status).toBe(503)

      expect(reads).toBe(0)
    }
  )

  it.each([
    undefined,
    SECRET,
    "Bearer",
    "Bearer wrong-secret",
    `Basic ${SECRET}`,
    `Bearer ${SECRET}x`,
  ])("answers 401 and reads nothing for %o", async (authorization) => {
    expect((await call(authorization)).status).toBe(401)

    expect(reads).toBe(0)
  })

  it("runs the jobs and answers with counts", async () => {
    const answer = await call(`Bearer ${SECRET}`)

    expect(answer).toEqual({
      status: 200,
      body: {
        ok: true,
        jobs: {
          payments: {
            confirmed: 0,
            waiting: 0,
            alerted: 0,
            expired: 0,
            digested: 0,
            failed: 0,
          },
          "after-payment": { done: 0, waiting: 0 },
          "expired-orders": { closed: 0, failed: 0 },
          cleanup: { loginCodes: 0, rateLimits: 0 },
        },
      },
    })
    expect(reads).toBeGreaterThan(0)
  })

  it("answers 500 without details when a job fails", async () => {
    shop.fake.beforeFetch = () => {
      throw new Error("private detail")
    }

    const answer = await call(`Bearer ${SECRET}`)

    expect(answer).toEqual({
      status: 500,
      body: {
        ok: false,
        jobs: {
          payments: { error: true },
          "after-payment": { error: true },
          "expired-orders": { error: true },
          cleanup: { error: true },
        },
      },
    })
  })
})

describe("running the jobs", () => {
  const load = () => import("@lib/jobs")

  it("goes on after a job that fails", async () => {
    const { runJobs } = await load()
    const last = vi.fn(async () => ({ done: 1 }))

    const result = await runJobs([
      { name: "first", run: async () => Promise.reject(new Error("broken")) },
      { name: "last", run: last },
    ])

    expect(last).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      ok: false,
      jobs: { first: { error: true }, last: { done: 1 } },
    })
  })

  it("is not ok when a job counts a failure", async () => {
    const { runJobs } = await load()

    const result = await runJobs([
      { name: "partial", run: async () => ({ done: 2, failed: 1 }) },
    ])

    expect(result.ok).toBe(false)
  })

  it("starts no job after about 45 seconds", async () => {
    const { runJobs } = await load()
    vi.useFakeTimers()
    const late = vi.fn(async () => ({}))

    const result = await runJobs([
      {
        name: "slow",
        run: async () => {
          vi.advanceTimersByTime(45_000)
          return {}
        },
      },
      { name: "late", run: late },
    ])
    vi.useRealTimers()

    expect(late).not.toHaveBeenCalled()
    expect(result).toEqual({
      ok: true,
      jobs: { slow: {}, late: { skipped: 1 } },
    })
  })
})
