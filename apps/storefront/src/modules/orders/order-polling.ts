import type { PublicOrder } from "@lib/orders"

const POLL_INTERVAL_MS = 5000
const MAX_RETRY_MS = 30_000
// A webhook can still confirm a payment just after the reservation expired.
const LATE_PAYMENT_WINDOW_MS = 120_000
// Checks never overlap, so a hung request must not hold back the next one.
const REQUEST_TIMEOUT_MS = 20_000

export type PollState = {
  order: PublicOrder | null
  notFound: boolean
  // The last check failed for a reason expected to pass.
  failing: boolean
  failures: number
  // The customer came back from the payment page.
  returning: boolean
  expiredSince: number | null
}

export type PollResult =
  | { kind: "ok"; order: PublicOrder }
  | { kind: "not_found" }
  | { kind: "temporary" }

export const initialPollState = (returning: boolean): PollState => ({
  order: null,
  notFound: false,
  failing: false,
  failures: 0,
  returning,
  expiredSince: null,
})

const needsChecks = (
  { order, returning, expiredSince }: PollState,
  now: number
) => {
  if (!order) return true
  if (order.status === "aguardando_pagamento") return true
  return (
    returning &&
    expiredSince !== null &&
    now - expiredSince < LATE_PAYMENT_WINDOW_MS
  )
}

// `delay` is the wait before the next check, null when there is none.
export function nextPoll(
  prev: PollState,
  result: PollResult,
  now: number
): { state: PollState; delay: number | null } {
  if (result.kind === "ok") {
    const state: PollState = {
      ...prev,
      order: result.order,
      notFound: false,
      failing: false,
      failures: 0,
      expiredSince:
        result.order.status === "expirado" ? prev.expiredSince ?? now : null,
    }
    return { state, delay: needsChecks(state, now) ? POLL_INTERVAL_MS : null }
  }

  // Once an order was shown, a 404 is treated like any other failure.
  if (result.kind === "not_found" && !prev.order) {
    return {
      state: { ...prev, notFound: true, failing: false },
      delay: null,
    }
  }

  const state: PollState = {
    ...prev,
    notFound: false,
    failing: true,
    failures: prev.failures + 1,
  }
  const delay = Math.min(
    POLL_INTERVAL_MS * 2 ** (state.failures - 1),
    MAX_RETRY_MS
  )
  return { state, delay: needsChecks(state, now) ? delay : null }
}

async function fetchOrder(
  endpoint: string,
  controller: AbortController
): Promise<PollResult> {
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(endpoint, {
      cache: "no-store",
      signal: controller.signal,
    })
    if (res.status === 404) return { kind: "not_found" }
    if (!res.ok) return { kind: "temporary" }
    const order = (await res.json()) as PublicOrder
    if (typeof order?.status !== "string") return { kind: "temporary" }
    return { kind: "ok", order }
  } catch {
    return { kind: "temporary" }
  } finally {
    clearTimeout(timeout)
  }
}

// Checks the order until there is nothing left to wait for. Returns a function
// that stops the checks and discards any answer still on its way.
export function pollOrder({
  endpoint,
  returning,
  onState,
}: {
  endpoint: string
  returning: boolean
  onState: (state: PollState) => void
}) {
  let state = initialPollState(returning)
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined

  const check = async () => {
    controller = new AbortController()
    const result = await fetchOrder(endpoint, controller)
    if (stopped) return
    const next = nextPoll(state, result, Date.now())
    state = next.state
    onState(state)
    if (next.delay !== null) timer = setTimeout(check, next.delay)
  }
  void check()

  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    controller?.abort()
  }
}
