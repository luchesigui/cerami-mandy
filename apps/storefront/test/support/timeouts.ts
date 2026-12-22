import { expect, vi } from "vitest"

// Taken before any test fakes it.
const tick = setImmediate

// Unlike vi.waitFor, lets the work go on without moving the fake clock.
async function until(ready: () => boolean, what: string) {
  for (let round = 0; round < 500 && !ready(); round++) {
    await new Promise((resolve) => tick(resolve))
  }
  expect(ready(), what).toBe(true)
}

// AbortSignal.timeout runs on Node's own timers, which fake timers do not move,
// so it is rebuilt on setTimeout. Call vi.useRealTimers() after the test.
export function fakeTimeouts() {
  vi.useFakeTimers()
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController()
    setTimeout(
      () =>
        controller.abort(new DOMException("Timed out", "TimeoutError")),
      ms
    )
    return controller.signal
  })
}

// An answer whose body never ends; it fails with the signal, as in fetch.
export const endlessBody = (signal: AbortSignal | null) =>
  new Response(
    new ReadableStream({
      start(stream) {
        signal?.addEventListener("abort", () => stream.error(signal.reason))
      },
    })
  )

export const never = () => new Promise<never>(() => {})

// Waits for a call to reach its provider, lets the given time pass and returns
// how the work ended. Fails when it is still waiting.
export async function outcomeAfter(
  work: Promise<unknown>,
  reached: () => boolean,
  ms = 8000
) {
  let done = false
  let outcome: unknown
  const settle = (value: unknown) => {
    done = true
    outcome = value
  }
  work.then(settle, settle)

  await until(reached, "the provider was not called")
  await vi.advanceTimersByTimeAsync(ms - 1)
  expect(done, "gave up too early").toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  await until(() => done, "still waiting")
  return outcome
}
