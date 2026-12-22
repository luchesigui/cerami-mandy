import { ClientError } from "@sanity/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { retryOnConflict, RevisionConflictError } from "@lib/orders/store"

vi.mock("@/sanity/client", () => ({
  client: { withConfig: () => ({}) },
}))

const sanityError = (statusCode: number, body: object) =>
  new ClientError({
    statusCode,
    statusMessage: null,
    body,
    headers: {},
    method: "POST",
    url: "https://fake.sanity.test",
  })

const mutationError = (statusCode: number, type: string) =>
  sanityError(statusCode, {
    error: {
      type: "mutationError",
      description: "The mutation(s) failed",
      items: [{ index: 0, error: { type, description: "failed", id: "x" } }],
    },
  })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, "random").mockReturnValue(0.5)
  return () => {
    vi.useRealTimers()
  }
})

const failing = (error: unknown) => vi.fn().mockRejectedValue(error)

describe("retryOnConflict", () => {
  it.each([
    ["a revision conflict", mutationError(409, "documentRevisionIDDoesNotMatchError")],
    ["a document that is gone", mutationError(404, "documentNotFoundError")],
  ])("runs the step again after %s", async (_label, error) => {
    const step = vi.fn().mockRejectedValueOnce(error).mockResolvedValue("done")

    const result = retryOnConflict("test", step)
    await vi.runAllTimersAsync()

    await expect(result).resolves.toBe("done")
    expect(step).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["a refused token", sanityError(403, { error: "Forbidden", message: "no" })],
    ["another mutation error", mutationError(400, "validationError")],
    ["a network error", new TypeError("fetch failed")],
  ])("does not retry %s", async (_label, error) => {
    const step = failing(error)

    await expect(retryOnConflict("test", step)).rejects.toBe(error)
    expect(step).toHaveBeenCalledTimes(1)
  })

  it("waits longer each round and gives up after the fifth", async () => {
    const step = failing(mutationError(409, "documentAlreadyExistsError"))

    const result = expect(retryOnConflict("test", step)).rejects.toBeInstanceOf(
      RevisionConflictError
    )
    for (let index = 0; index < 4; index++) {
      const wait = 50 * 2 ** index
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(step).toHaveBeenCalledTimes(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(step).toHaveBeenCalledTimes(index + 2)
    }
    await result
  })
})
