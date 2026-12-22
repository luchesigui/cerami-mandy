import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { PublicOrder } from "@lib/orders"
import {
  initialPollState,
  nextPoll,
  pollOrder,
  type PollResult,
  type PollState,
} from "@modules/orders/order-polling"
import OrderPlaceholder from "@modules/orders/templates/order-placeholder"

const order = (status: PublicOrder["status"]) =>
  ({ status, items: [] }) as unknown as PublicOrder

const ok = (status: PublicOrder["status"]): PollResult => ({
  kind: "ok",
  order: order(status),
})
const notFound: PollResult = { kind: "not_found" }
const temporary: PollResult = { kind: "temporary" }

const run = (results: PollResult[], returning = false) => {
  let state = initialPollState(returning)
  const delays: (number | null)[] = []
  for (const result of results) {
    const next = nextPoll(state, result, 0)
    state = next.state
    delays.push(next.delay)
  }
  return { state, delays }
}

describe("order polling decisions", () => {
  it("reports not found and stops on a first 404", () => {
    const { state, delays } = run([notFound])
    expect(state).toMatchObject({ notFound: true, failing: false, order: null })
    expect(delays).toEqual([null])
  })

  it("treats a failure before the first order as temporary", () => {
    const { state, delays } = run([temporary])
    expect(state).toMatchObject({ notFound: false, failing: true, order: null })
    expect(delays).toEqual([5000])
  })

  it("clears the failure once a later check works", () => {
    const { state, delays } = run([temporary, ok("pago")])
    expect(state).toMatchObject({ failing: false, failures: 0 })
    expect(state.order?.status).toBe("pago")
    expect(delays).toEqual([5000, null])
  })

  it("reports not found when a 404 follows a temporary failure", () => {
    const { state, delays } = run([temporary, notFound])
    expect(state).toMatchObject({ notFound: true, failing: false })
    expect(delays).toEqual([5000, null])
  })

  it.each([temporary, notFound])(
    "keeps the order on screen after a $kind answer",
    (failure) => {
      const { state, delays } = run([ok("aguardando_pagamento"), failure])
      expect(state.order?.status).toBe("aguardando_pagamento")
      expect(state.notFound).toBe(false)
      expect(delays).toEqual([5000, 5000])
    }
  )

  it("grows the wait up to 30 s and resets it after a success", () => {
    const { delays } = run([
      temporary,
      temporary,
      temporary,
      temporary,
      temporary,
      ok("aguardando_pagamento"),
      temporary,
    ])
    expect(delays).toEqual([5000, 10000, 20000, 30000, 30000, 5000, 5000])
  })

  it("checks every 5 s while waiting for payment", () => {
    const waiting = ok("aguardando_pagamento")
    expect(run([waiting, waiting]).delays).toEqual([5000, 5000])
  })

  it("does not check an expired order opened without payment parameters", () => {
    expect(run([ok("expirado")]).delays).toEqual([null])
  })

  it("checks an expired order for two minutes after a payment return", () => {
    let state: PollState = initialPollState(true)
    const at = (result: PollResult, now: number) => {
      const next = nextPoll(state, result, now)
      state = next.state
      return next.delay
    }
    expect(at(ok("expirado"), 1_000_000)).toBe(5000)
    expect(at(ok("expirado"), 1_119_999)).toBe(5000)
    expect(at(temporary, 1_119_999)).toBe(5000)
    expect(at(ok("expirado"), 1_120_000)).toBeNull()
    expect(at(temporary, 1_120_000)).toBeNull()
  })

  it("stops once a late payment is confirmed", () => {
    expect(run([ok("expirado"), ok("pago")], true).delays).toEqual([5000, null])
  })
})

describe("order polling requests", () => {
  const fetchMock = vi.fn<typeof fetch>()
  let states: PollState[]
  let stop: () => void

  const start = () => {
    stop = pollOrder({
      endpoint: "/api/pedidos/x",
      returning: true,
      onState: (state) => states.push(state),
    })
  }
  const json = (status: PublicOrder["status"]) =>
    Response.json(order(status))
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  beforeEach(() => {
    vi.useFakeTimers()
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
    states = []
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  it("recovers by itself from a 500", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(json("pago"))
    start()
    await wait(0)
    expect(states.at(-1)).toMatchObject({ notFound: false, failing: true })
    await wait(5000)
    expect(states.at(-1)).toMatchObject({ failing: false })
    expect(states.at(-1)?.order?.status).toBe("pago")
    await wait(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["a 429", () => Promise.resolve(new Response("", { status: 429 }))],
    ["a network error", () => Promise.reject(new TypeError("offline"))],
    ["a page that is not JSON", () => Promise.resolve(new Response("<html>"))],
    ["JSON that is not an order", () => Promise.resolve(Response.json(null))],
  ])("retries after %s", async (_name, answer) => {
    fetchMock.mockImplementationOnce(answer).mockResolvedValue(json("pago"))
    start()
    await wait(0)
    expect(states.at(-1)).toMatchObject({ notFound: false, failing: true })
    await wait(5000)
    expect(states.at(-1)?.order?.status).toBe("pago")
  })

  it("stops after a 404", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 404 }))
    start()
    await wait(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(states.at(-1)?.notFound).toBe(true)
  })

  const hang: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("abort")))
    })

  it("waits for a slow request and gives up on a hung one", async () => {
    fetchMock.mockImplementation(hang)
    start()
    await wait(19_999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await wait(1)
    expect(states.at(-1)?.failing).toBe(true)
    await wait(5000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("aborts the request when stopped", async () => {
    fetchMock.mockImplementation(hang)
    start()
    stop()
    await wait(60_000)
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(states).toEqual([])
  })

  it("ignores an answer that arrives after being stopped", async () => {
    let answer: (res: Response) => void = () => {}
    fetchMock.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    start()
    stop()
    answer(json("aguardando_pagamento"))
    await wait(60_000)
    expect(states).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe("order page without an order", () => {
  const render = (props: Partial<PollState>) =>
    renderToStaticMarkup(
      <OrderPlaceholder
        notFound={false}
        failing={false}
        returning={false}
        {...props}
      />
    )

  it("shows loading before the first answer", () => {
    expect(render({})).toContain("Carregando pedido...")
  })

  it("shows not found only for a missing order", () => {
    expect(render({ notFound: true })).toContain("Pedido não encontrado")
    expect(render({ failing: true })).not.toContain("Pedido não encontrado")
  })

  it("announces a temporary failure and the automatic retry", () => {
    const html = render({ failing: true })
    expect(html).toContain('role="status"')
    expect(html).toContain("tentar de novo sozinha")
    expect(html).not.toContain("pagar de novo")
  })

  it("says a payment is safe after returning from the payment page", () => {
    expect(render({ failing: true, returning: true })).toContain(
      "não é preciso pagar de novo"
    )
  })
})
