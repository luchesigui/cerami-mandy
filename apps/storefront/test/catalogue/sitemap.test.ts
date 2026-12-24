import { expect, it, vi } from "vitest"

import robots from "@/app/robots"
import sitemap, { dynamic } from "@/app/sitemap"
import { productUrl } from "@lib/util/seo"
import { createFakeSanity } from "../support/fake-sanity"
import { orderDoc, productDoc } from "../support/fixtures"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/live", () => ({ sanityFetch: vi.fn() }))
vi.mock("@/sanity/server-client", () => ({
  get serverClient() {
    return sanity.client
  },
}))

const origin = "https://www.ceramimandy.com.br"

it("lists only public pages and published products, even when given a raw view", async () => {
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://preview.invalid/private?token=test")
  const piece = (_id: string, current: string) => productDoc({ _id, slug: { current } })
  const fake = createFakeSanity([
    piece("one", "café"),
    piece("two", "café"),
    { ...piece("sold", "outra"), inventory: 0 },
    { ...piece("unlisted", "hidden"), status: "draft" },
    piece("drafts.one", "draft"),
    piece("versions.release.one", "version"),
    piece("invalid", "../conta"),
    piece("blank", ""),
    { ...orderDoc(), slug: { current: "private" }, status: "active" },
  ])
  sanity.client = fake.client.withConfig({ token: "fake", perspective: "raw" })
  const entries = await sitemap()
  expect(entries.map(({ url }) => url)).toEqual([
    "/", "/vendidas", "/politica-de-privacidade", "/termos-de-uso", "/trocas-e-devolucoes",
    "/produtos/caf%C3%A9", "/produtos/outra",
  ].map((path) => origin + path))
  for (const entry of entries.slice(0, 5)) expect(entry).not.toHaveProperty("lastModified")
})

it("reads fresh published timestamps and drops removed or unpublished pieces on the next request", async () => {
  expect(dynamic).toBe("force-dynamic")
  const before = "2026-01-02T12:00:00.000Z"
  const after = "2026-02-03T13:00:00.000Z"
  vi.useFakeTimers({ toFake: ["Date"] })
  try {
    vi.setSystemTime(new Date(before))
    const fake = createFakeSanity([
      productDoc(),
      productDoc({ _id: "sold", slug: { current: "sold" }, inventory: 0 }),
      productDoc({ _id: "removed", slug: { current: "removed" } }),
    ])
    sanity.client = fake.client
    const fetch = vi.spyOn(fake.client, "fetch")
    const urls = async () => (await sitemap()).filter(({ url }) => url.includes("/produtos/"))
    const url = origin + "/produtos/copo-de-teste"
    vi.setSystemTime(new Date(after))
    expect(await urls()).toEqual([
      { url, lastModified: before },
      { url: origin + "/produtos/removed", lastModified: before },
      { url: origin + "/produtos/sold", lastModified: before },
    ])
    fake.docs.update("piece-1", { price: 42.9 })
    fake.docs.update("sold", { status: "draft" })
    fake.docs.delete("removed")
    fake.docs.set(productDoc({ _id: "new", slug: { current: "new" } }))
    expect(await urls()).toEqual([
      { url, lastModified: after },
      { url: origin + "/produtos/new", lastModified: after },
    ])
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenLastCalledWith(expect.any(String), {}, {
      perspective: "published", cache: "no-store",
    })
  } finally {
    vi.useRealTimers()
  }
})

it("keeps the latest genuine date for duplicates and omits invalid or absent dates", async () => {
  const latest = "2026-06-05T04:03:02Z"
  sanity.client = { fetch: async () => [
    { slug: "cup", _updatedAt: "2026-01-01T01:02:03Z" },
    { slug: "cup", _updatedAt: latest },
    { slug: "cup", _updatedAt: "2026-03-01T12:34:56Z" },
    { slug: "cup", _updatedAt: null },
    { slug: "plate", _updatedAt: "invalid" },
    { slug: "plate", _updatedAt: "2026-02-31T00:00:00Z" },
    { slug: "bowl" },
  ] }
  expect((await sitemap()).filter(({ url }) => url.includes("/produtos/"))).toStrictEqual([
    { url: origin + "/produtos/cup", lastModified: latest },
    { url: origin + "/produtos/plate" },
    { url: origin + "/produtos/bowl" },
  ])
})

it("keeps path traversal, URLs and query strings out of product links", () => {
  for (const slug of ["..", "/", "a\\b", "a%2Fb", "a?x=y", "a#b", "//bad.test", " ", null]) {
    expect(productUrl(slug)).toBeNull()
  }
})

it("points to production, excludes private routes and blocks previews", () => {
  expect(robots()).toEqual({
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: expect.arrayContaining(["/api/", "/conta", "/entrar", "/sacola", "/finalizar", "/pedido/"]),
    },
    sitemap: origin + "/sitemap.xml",
  })
  vi.stubEnv("VERCEL_ENV", "preview")
  expect(robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } })
})

it("applies noindex to order, checkout and bag pages even for direct links", async () => {
  const pages = await Promise.all([
    import("@/app/(main)/pedido/[id]/page"),
    import("@/app/(main)/finalizar/page"),
    import("@/app/(main)/sacola/page"),
  ])
  for (const { metadata } of pages) {
    expect(metadata.robots).toMatchObject({ index: false, follow: false })
    expect(metadata.alternates?.canonical).toBeUndefined()
    expect(metadata.title).not.toContain("Cerami Mandy")
  }
})

it("assigns one canonical per public page and leaves branding to the layout", async () => {
  const pages = await Promise.all([
    import("@/app/(main)/page"),
    import("@/app/(main)/vendidas/page"),
    import("@/app/(main)/politica-de-privacidade/page"),
    import("@/app/(main)/termos-de-uso/page"),
    import("@/app/(main)/trocas-e-devolucoes/page"),
  ])
  expect(pages.map(({ metadata }) => metadata.alternates?.canonical)).toEqual([
    "/", "/vendidas", "/politica-de-privacidade", "/termos-de-uso", "/trocas-e-devolucoes",
  ])
  for (const { metadata } of pages) {
    expect(String(metadata.title ?? "")).not.toContain("Cerami Mandy")
  }
})
