import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ALL_SOLD_PRODUCTS_QUERY, SOLD_PRODUCTS_QUERY } from "@/sanity/queries"
import { BagProvider } from "@modules/bag/bag-context"
import ProductCard, {
  getBadges,
  type CardProduct,
} from "@modules/home/components/cerami-catalogue/product-card"

import type {
  ALL_SOLD_PRODUCTS_QUERY_RESULT,
  SOLD_PRODUCTS_QUERY_RESULT,
} from "../../sanity.types"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { productDoc } from "../support/fixtures"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/live", () => ({
  sanityFetch: async ({
    query,
    params,
  }: {
    query: string
    params?: Record<string, unknown>
  }) => ({
    data: await (sanity.client as FakeSanity["client"]).fetch(query, params),
  }),
}))

// Eight sold pieces, the highest number sold most recently.
const SOLD = [1, 2, 3, 4, 5, 6, 7, 8]
const sold = (n: number) =>
  productDoc({
    _id: `sold-${n}`,
    title: `Vendida ${n}`,
    slug: { _type: "slug", current: `vendida-${n}` },
    price: 137,
    compareAtPrice: 186,
    inventory: 0,
  })

let fake: FakeSanity

beforeEach(() => {
  fake = createFakeSanity()
  sanity.client = fake.client
  vi.useFakeTimers()
  for (const n of SOLD) {
    vi.setSystemTime(new Date(2026, 0, n))
    fake.docs.set(sold(n))
  }
  fake.docs.set(productDoc({ price: 137 }))
  fake.docs.set({ ...sold(9), status: "draft" })
  vi.useRealTimers()
})

const ids = (products: { _id: string }[]) => products.map(({ _id }) => _id)

describe("getBadges", () => {
  it("marks sold and reserved pieces, once, and drops unknown badges", () => {
    expect(getBadges({ badges: null, inventory: 0 })).toEqual(["esgotada"])
    expect(getBadges({ badges: ["esgotada"], inventory: 0 })).toEqual([
      "esgotada",
    ])
    expect(
      getBadges({ badges: ["destaque"], inventory: 1, reserved: true })
    ).toEqual(["destaque", "reservada"])
    expect(getBadges({ badges: ["destaque", "bogus"], inventory: 2 })).toEqual([
      "destaque",
    ])
  })
})

describe("sold pieces", () => {
  const newestFirst = [...SOLD].reverse().map((n) => `sold-${n}`)

  it("are limited to the six latest for the home page", async () => {
    const products = await fake.client.fetch<SOLD_PRODUCTS_QUERY_RESULT>(
      SOLD_PRODUCTS_QUERY
    )

    expect(ids(products)).toEqual(newestFirst.slice(0, 6))
  })

  it("are all listed for /vendidas", async () => {
    const products = await fake.client.fetch<ALL_SOLD_PRODUCTS_QUERY_RESULT>(
      ALL_SOLD_PRODUCTS_QUERY
    )

    expect(ids(products)).toEqual(newestFirst)
  })

  it("show no price on /vendidas", async () => {
    const { default: SoldPage } = await import("@/app/(main)/vendidas/page")

    const page = renderToStaticMarkup(await SoldPage())

    expect(page).toContain("Vendida 1")
    expect(page).toContain("Vendida 8")
    expect(page).not.toContain("R$")
  })

  it("show no price in the home page showcase", async () => {
    const { default: SoldShowcase } = await import(
      "@modules/home/components/sold-showcase"
    )

    const section = renderToStaticMarkup(await SoldShowcase())

    expect(section).toContain("Vendida 8")
    expect(section).not.toContain("Vendida 2<")
    expect(section).not.toContain("R$")
  })
})

describe("the product page", () => {
  const render = async (slug: string) => {
    const { default: ProductPage } = await import(
      "@/app/(main)/produtos/[slug]/page"
    )
    const page = await ProductPage({ params: Promise.resolve({ slug }) })
    return renderToStaticMarkup(createElement(BagProvider, null, page))
  }

  it("shows the price of a piece for sale", async () => {
    const html = await render("copo-de-teste")

    expect(html).toMatch(/R\$\s*137/)
  })

  it("shows no price for a sold piece", async () => {
    // With another piece listed, the only prices left are that of "similar pieces".
    fake.docs.update("piece-1", { price: 41 })

    const html = await render("vendida-1")

    expect(html).toContain("Peça vendida")
    expect(html).toMatch(/R\$\s*41/)
    expect(html).not.toMatch(/R\$\s*137/)
    expect(html).not.toMatch(/R\$\s*186/)
  })
})

describe("ProductCard", () => {
  const image = {
    _key: "image001",
    _type: "image" as const,
    asset: {
      _type: "reference" as const,
      _ref: "image-abc123-900x1125-jpg",
    },
  }
  const product: CardProduct = {
    _id: "piece-1",
    title: "Copo de teste",
    slug: "copo-de-teste",
    price: 25,
    badges: null,
    inventory: 1,
    reserved: false,
    image,
    hoverImage: image,
  }

  it("swaps to the second image on hover, without zooming", () => {
    const html = renderToStaticMarkup(createElement(ProductCard, { product }))

    expect(html.match(/<img /g)).toHaveLength(2)
    expect(html).toContain("group-hover:opacity-100")
    expect(html).not.toContain("scale-")
  })
})
