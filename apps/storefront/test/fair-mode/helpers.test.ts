import { describe, expect, it } from "vitest"

import {
  buildFairBagUrl,
  isFairProductAvailable,
  normalizeInterestEmail,
} from "@lib/fair-mode"

describe("fair mode helpers", () => {
  it("trim and lowercase the email of an interest", () => {
    expect(normalizeInterestEmail("  Test+Shop@Example.COM ")).toBe(
      "test+shop@example.com"
    )
  })

  it("encode the piece id in the bag link", () => {
    expect(buildFairBagUrl("product.a b")).toBe(
      "/sacola?adicionar=product.a%20b"
    )
  })

  it.each([
    [{ status: "active", inventory: 1, reserved: false }, true],
    [{ status: "active", inventory: 1, reserved: true }, false],
    [{ status: "draft", inventory: 1, reserved: false }, false],
    [{ status: "active", inventory: 0, reserved: false }, false],
    [{ status: "active" }, false],
  ])("say whether %o is available: %s", (piece, available) => {
    expect(isFairProductAvailable(piece)).toBe(available)
  })
})
