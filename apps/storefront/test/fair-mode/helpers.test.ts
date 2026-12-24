import { describe, expect, it } from "vitest"
import { normalizeInterestEmail } from "@lib/fair-mode"
import { FAIR_PRODUCT_QUERY } from "@/sanity/queries"
import { createFakeSanity } from "../support/fake-sanity"
import { productDoc } from "../support/fixtures"
import { minutesFromNow } from "../support/shop"

describe("fair mode helpers", () => {
  it("trims and lowercases the email of an interest", () => {
    expect(normalizeInterestEmail("  Test+Shop@Example.COM ")).toBe(
      "test+shop@example.com"
    )
  })

  it.each([
    [{ status: "active", inventory: 1 }, true],
    [{ reservedUntil: minutesFromNow(10) }, false],
    [{ reservedUntil: minutesFromNow(-10) }, true],
    [{ status: "draft" }, false],
    [{ inventory: 0 }, false],
    [{ inventory: undefined }, false],
  ])("checks interest availability for %o", async (piece, available) => {
    const fake = createFakeSanity([productDoc(piece)])
    const product = await fake.client.fetch<{ available: boolean | null }>(
      FAIR_PRODUCT_QUERY,
      { id: "piece-1" }
    )
    expect(product.available === true).toBe(available)
  })
})
