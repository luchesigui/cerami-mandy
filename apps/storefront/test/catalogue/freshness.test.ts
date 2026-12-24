import { expect, it, vi } from "vitest"
import { AVAILABLE_PRODUCTS_QUERY, PRODUCT_BY_SLUG_QUERY } from "@/sanity/queries"

// Vitest normally resolves the browser stub. Exercise the actual server loader.
vi.mock("next-sanity/live", async () => {
  const { createRequire } = await import("node:module")
  const localRequire = createRequire(import.meta.url)
  const { require: load } = localRequire("tsx/cjs/api")
  const pkg = localRequire.resolve("next-sanity/package.json")
  return load(localRequire(pkg).exports["./live"]["react-server"], pkg)
})

const fetch = vi.hoisted(() => vi.fn())
vi.mock("@/sanity/client", () => ({
  client: {
    withConfig() { return this },
    config: () => ({ stega: {} }),
    fetch,
  },
}))

it("refreshes both sync tags and public catalogue data without live events in production", async () => {
  vi.stubEnv("NODE_ENV", "production")
  const { sanityFetch } = await import("@/sanity/live")
  fetch.mockResolvedValue({ result: [], syncTags: ["products"] })
  for (const query of [AVAILABLE_PRODUCTS_QUERY, PRODUCT_BY_SLUG_QUERY]) {
    await sanityFetch({ query, perspective: "published" })
  }
  expect(fetch).toHaveBeenCalledTimes(4)
  for (const [, , options] of fetch.mock.calls) {
    expect(options.perspective).toBe("published")
    expect(options.next.revalidate).toBe(0)
  }
})
