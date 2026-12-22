import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  checkPendingOrder,
  clearPendingOrders,
  followOrder,
  forgetPendingOrder,
  localExpiry,
  payPath,
  PENDING_EVENT,
  PENDING_STORAGE_KEY,
  readPendingOrders,
  savePendingOrder,
  setPendingExpiry,
  splitBag,
  watchPendingOrders,
  type PendingOrder,
  type PendingStorage,
} from "@modules/bag/pending-order"

const NOW = Date.parse("2026-03-10T15:00:00Z")
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const at = (ms: number) => new Date(NOW + ms).toISOString()

const order = (n = 1, extra: Partial<PendingOrder> = {}): PendingOrder => ({
  orderId: `00000000-0000-4000-8000-00000000000${n}`,
  accessToken: `fake-access-token-${n}`,
  expiresAt: at(30 * MINUTE),
  productIds: [`piece-${n}`],
  ...extra,
})

const memory = (initial?: string) => {
  const data = new Map<string, string>()
  if (initial !== undefined) data.set(PENDING_STORAGE_KEY, initial)
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  }
}

const broken: PendingStorage = {
  getItem: () => {
    throw new Error("blocked")
  },
  setItem: () => {
    throw new Error("blocked")
  },
  removeItem: () => {
    throw new Error("blocked")
  },
}

const stored = (...values: unknown[]) => memory(JSON.stringify(values))

describe("stored pending orders", () => {
  it("round-trips only the four fields", () => {
    const storage = memory()
    savePendingOrder(
      storage,
      { ...order(), email: "someone@example.test" } as PendingOrder,
      NOW
    )
    expect(readPendingOrders(storage, NOW)).toEqual([order()])
    expect(storage.data.get(PENDING_STORAGE_KEY)).not.toContain("example.test")
  })

  it.each([
    ["nothing", undefined],
    ["broken JSON", "{"],
    ["null", "null"],
    ["a single object", JSON.stringify(order())],
    ["a number", "7"],
  ])("reads %s as empty", (_name, raw) => {
    expect(readPendingOrders(memory(raw), NOW)).toEqual([])
  })

  it.each([
    ["a missing order id", { orderId: undefined }],
    ["an order id with a path", { orderId: "../../conta" }],
    ["a short order id", { orderId: "1234" }],
    ["a numeric token", { accessToken: 12345678901234567 }],
    ["a token with a query", { accessToken: "fake-token-0000&back=x" }],
    ["a numeric expiry", { expiresAt: NOW + MINUTE }],
    ["an unreadable expiry", { expiresAt: "soon" }],
    ["no pieces", { productIds: [] }],
    ["pieces that are not a list", { productIds: "piece-1" }],
    ["a piece id with a comma", { productIds: ["a,b"] }],
    ["too many pieces", { productIds: Array(21).fill("piece-1") }],
  ])("drops an entry with %s and keeps the others", (_name, extra) => {
    const storage = stored({ ...order(1), ...extra }, null, order(2))
    expect(readPendingOrders(storage, NOW)).toEqual([order(2)])
  })

  it("drops an entry once it expires", () => {
    const storage = stored(order())
    expect(readPendingOrders(storage, NOW + 30 * MINUTE - 1)).toHaveLength(1)
    expect(readPendingOrders(storage, NOW + 30 * MINUTE)).toEqual([])
  })

  it.each([5 * HOUR, -5 * HOUR])(
    "drops an entry when the clock jumps by %s ms",
    (jump) => {
      expect(readPendingOrders(stored(order()), NOW + jump)).toEqual([])
    }
  )

  it("survives a storage that throws", () => {
    expect(readPendingOrders(broken, NOW)).toEqual([])
    expect(readPendingOrders(null, NOW)).toEqual([])
    expect(savePendingOrder(broken, order(), NOW)).toEqual([order()])
    expect(() => clearPendingOrders(broken, undefined)).not.toThrow()
  })

  it("keeps what another tab saved", () => {
    const storage = memory()
    savePendingOrder(storage, order(1), NOW)
    savePendingOrder(storage, order(2), NOW)
    expect(forgetPendingOrder(storage, order(1).orderId, NOW)).toEqual({
      orders: [order(2)],
    })
    forgetPendingOrder(storage, order(2).orderId, NOW)
    expect(storage.data.size).toBe(0)
  })

  it("keeps the five latest orders", () => {
    const storage = memory()
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      savePendingOrder(storage, order(n), NOW)
    }
    expect(readPendingOrders(storage, NOW)).toEqual(
      [3, 4, 5, 6, 7].map((n) => order(n))
    )
    const crowded = stored(...[1, 2, 3, 4, 5, 6, 7].map((n) => order(n)))
    expect(readPendingOrders(crowded, NOW)).toHaveLength(5)
  })

  it("replaces an older order that held the same piece", () => {
    const storage = stored(order(1))
    const newer = order(2, { productIds: ["piece-1"] })
    expect(savePendingOrder(storage, newer, NOW)).toEqual([newer])
  })

  it("updates the expiry, ignoring an impossible one", () => {
    const storage = stored(order())
    const id = order().orderId
    expect(
      setPendingExpiry(storage, id, at(10 * MINUTE), NOW)[0].expiresAt
    ).toBe(at(10 * MINUTE))
    expect(setPendingExpiry(storage, id, at(9 * HOUR), NOW)[0].expiresAt).toBe(
      at(10 * MINUTE)
    )
  })

  it("is emptied on logout, telling the page", () => {
    const storage = stored(order())
    const target = new EventTarget()
    const heard = vi.fn()
    target.addEventListener(PENDING_EVENT, heard)
    clearPendingOrders(storage, target)
    expect(storage.data.size).toBe(0)
    expect(heard).toHaveBeenCalledOnce()
  })
})

describe("expiry in the browser clock", () => {
  const server = new Date(NOW).toUTCString()

  it.each([0, 5 * HOUR, -5 * HOUR])(
    "keeps the time left when the clock is off by %s ms",
    (skew) => {
      expect(
        localExpiry({
          expiresAt: at(20 * MINUTE),
          serverDate: server,
          now: NOW + skew,
        })
      ).toBe(at(skew + 20 * MINUTE))
    }
  )

  it.each([
    ["no expiry", undefined],
    ["an unreadable expiry", "soon"],
    ["an expiry hours behind the clock", at(-5 * HOUR)],
    ["an expiry hours ahead of the clock", at(5 * HOUR)],
  ])("assumes 30 minutes with %s", (_name, expiresAt) => {
    expect(localExpiry({ expiresAt, now: NOW })).toBe(at(30 * MINUTE))
  })
})

describe("bag split", () => {
  it("separates pending pieces from those to buy, keeping the order", () => {
    expect(
      splitBag(
        ["a", "piece-1", "b", "piece-2"],
        [order(1), order(2, { productIds: ["piece-2", "gone"] })]
      )
    ).toEqual({ pendingIds: ["piece-1", "piece-2"], buyIds: ["a", "b"] })
    expect(splitBag(["a"], [])).toEqual({ pendingIds: [], buyIds: ["a"] })
  })

  it("builds the payment link back to the order page", () => {
    const { orderId, accessToken } = order()
    expect(payPath(order())).toBe(
      `/api/pedidos/${orderId}/pagar?t=${accessToken}&back=%2Fpedido%2F${orderId}`
    )
  })
})

describe("order status check", () => {
  const answer = (body: unknown, init?: ResponseInit) =>
    vi.stubGlobal("fetch", async () => Response.json(body, init))
  const check = () => checkPendingOrder(order(), () => NOW)

  it.each(["pago", "pago_conflito", "enviado", "entregue"])(
    "reports %s as paid",
    async (status) => {
      answer({ status })
      expect(await check()).toEqual({ kind: "paid" })
    }
  )

  it.each(["expirado", "cancelado"])("reports %s as over", async (status) => {
    answer({ status })
    expect(await check()).toEqual({ kind: "gone" })
  })

  it("reports an unknown order as over", async () => {
    answer({}, { status: 404 })
    expect(await check()).toEqual({ kind: "gone" })
  })

  it.each([
    ["a server error", () => answer({}, { status: 500 })],
    ["JSON that is not an order", () => answer(null)],
    [
      "a network error",
      () =>
        vi.stubGlobal("fetch", async () => {
          throw new TypeError("offline")
        }),
    ],
  ])("keeps the order after %s", async (_name, arrange) => {
    arrange()
    expect(await check()).toEqual({ kind: "unknown" })
  })

  it("takes the time left from a waiting order", async () => {
    answer(
      { status: "aguardando_pagamento", expiresAt: at(5 * HOUR + 7 * MINUTE) },
      { headers: { date: new Date(NOW + 5 * HOUR).toUTCString() } }
    )
    expect(await check()).toEqual({
      kind: "waiting",
      expiresAt: at(7 * MINUTE),
    })
  })
})

describe("watching pending orders", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => void vi.useRealTimers())

  const watch = (storage: PendingStorage) => {
    const target = new EventTarget()
    const seen: PendingOrder[][] = []
    const stop = watchPendingOrders({
      storage,
      target,
      onChange: (orders) => seen.push(orders),
    })
    return { target, seen, stop }
  }

  it("drops each order when its reservation runs out", async () => {
    const early = order(1, { expiresAt: at(10 * MINUTE) })
    const { seen } = watch(stored(early, order(2)))
    expect(seen.at(-1)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(seen.at(-1)).toEqual([order(2)])
    await vi.advanceTimersByTimeAsync(20 * MINUTE)
    expect(seen.at(-1)).toEqual([])
  })

  it.each(["storage", "pageshow", "visibilitychange", PENDING_EVENT])(
    "reads again on %s until stopped",
    (name) => {
      const storage = memory()
      const { target, seen, stop } = watch(storage)
      savePendingOrder(storage, order(), NOW)
      target.dispatchEvent(new Event(name))
      expect(seen.at(-1)).toEqual([order()])
      stop()
      target.dispatchEvent(new Event(name))
      expect(seen).toHaveLength(2)
    }
  )
})

describe("dead entries in storage", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => void vi.useRealTimers())

  // Two tabs: a write in one fires "storage" in the other, as in a browser.
  const tabs = (raw: string) => {
    const shared = memory(raw)
    const targets = [new EventTarget(), new EventTarget()]
    const writes = vi.fn()
    const stops = targets.map((target, index) => {
      const announce = () => {
        writes()
        if (writes.mock.calls.length > 10) throw new Error("tabs are looping")
        targets[1 - index].dispatchEvent(new Event("storage"))
      }
      return watchPendingOrders({
        target,
        onChange: () => {},
        storage: {
          getItem: shared.getItem,
          setItem: (key, value) => {
            shared.setItem(key, value)
            announce()
          },
          removeItem: (key) => {
            shared.removeItem(key)
            announce()
          },
        },
      })
    })
    return { shared, writes, stop: () => stops.forEach((stop) => stop()) }
  }

  it("are removed once they expire, with their token", async () => {
    const early = order(1, { expiresAt: at(10 * MINUTE) })
    const { shared, writes, stop } = tabs(JSON.stringify([early, order(2)]))
    expect(writes).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(shared.data.get(PENDING_STORAGE_KEY)).not.toContain(
      early.accessToken
    )
    await vi.advanceTimersByTimeAsync(20 * MINUTE)
    expect(shared.data.size).toBe(0)
    expect(writes).toHaveBeenCalledTimes(2)
    stop()
  })

  it.each([
    ["a malformed entry", JSON.stringify([{ accessToken: "x" }, order()]), 1],
    ["broken JSON", "{", 0],
    [
      "more than the limit",
      JSON.stringify([1, 2, 3, 4, 5, 6].map((n) => order(n))),
      5,
    ],
  ])("are removed when storage holds %s", (_name, raw, left) => {
    const { shared, writes, stop } = tabs(raw)
    expect(readPendingOrders(shared, NOW)).toHaveLength(left)
    expect(
      JSON.parse(shared.data.get(PENDING_STORAGE_KEY) ?? "[]")
    ).toHaveLength(left)
    expect(writes).toHaveBeenCalledTimes(1)
    stop()
  })
})

describe("what an order page does to the bag", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => void vi.useRealTimers())

  const id = order().orderId
  const remove = { kind: "remove", productIds: ["piece-1"] }

  it.each(["pago", "pago_conflito", "enviado", "entregue"])(
    "removes only the order's pieces once %s",
    (status) => {
      const storage = stored(order(1), order(2))
      const follow = followOrder(id, () => storage)
      expect(follow(status, false)).toEqual(remove)
      expect(follow(status, true)).toEqual(remove)
    }
  )

  it("clears the bag for an unknown order only on the way back from payment", () => {
    const follow = followOrder(id, () => stored(order(2)))
    expect(follow("pago", true)).toEqual({ kind: "clear" })
    expect(follow("pago", false)).toEqual({ kind: "forget" })
  })

  it("does nothing while the order waits or has not loaded", () => {
    const follow = followOrder(id, () => stored(order()))
    expect(follow(undefined, true)).toEqual({ kind: "wait" })
    expect(follow("aguardando_pagamento", true)).toEqual({ kind: "wait" })
  })

  it("still knows the pieces when a payment arrives after the expiry", () => {
    const storage = stored(order())
    const follow = followOrder(id, () => storage)
    follow(undefined, true)
    expect(follow("expirado", true)).toEqual({ kind: "forget" })
    forgetPendingOrder(storage, id, NOW)
    vi.setSystemTime(NOW + HOUR)
    expect(follow("pago", true)).toEqual(remove)
  })
})
