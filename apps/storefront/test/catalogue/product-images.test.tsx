import { createRequire } from "node:module"
import { imageConfigDefault } from "next/dist/shared/lib/image-config"
import { ImageConfigContext } from "next/dist/shared/lib/image-config-context.shared-runtime"
import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { assert, expect, it, vi } from "vitest"

import { PRODUCT_BY_SLUG_QUERY, RELATED_PRODUCTS_QUERY } from "@/sanity/queries"
import { getBagProducts } from "@modules/bag/actions"
import { BagProvider } from "@modules/bag/bag-context"
import BagItems from "@modules/bag/components/bag-items"
import ProductTemplate from "@modules/home/components/cerami-catalogue/product-template"
import Hero from "@modules/home/components/hero"
import Footer from "@modules/layout/templates/footer"
import type {
  PRODUCT_BY_SLUG_QUERY_RESULT,
  RELATED_PRODUCTS_QUERY_RESULT,
} from "../../sanity.types"
import { createFakeSanity } from "../support/fake-sanity"
import { productDoc } from "../support/fixtures"

const load = createRequire(import.meta.url)
const { JSDOM } = load("jsdom") as {
  JSDOM: { fragment(html: string): DocumentFragment }
}
// Vitest doesn't apply the production image settings injected by Next at build time.
const config = { ...imageConfigDefault, ...load("../../next.config.js").images }
const render = (view: ReactElement) =>
  JSDOM.fragment(
    renderToStaticMarkup(
      <ImageConfigContext.Provider value={config}>
        <BagProvider>{view}</BagProvider>
      </ImageConfigContext.Provider>
    )
  )

const photo = (id: string) => ({
  _key: id,
  _type: "image",
  asset: { _type: "reference", _ref: `image-${id}-2400x1500-jpg` },
  hotspot: { x: 0.75, y: 0.5, width: 0.1, height: 0.1 },
  alt: id,
})
const { client } = createFakeSanity([
  productDoc({ images: [photo("abc123")] }),
  productDoc({
    _id: "piece-2",
    slug: { current: "related" },
    images: [photo("def456"), photo("efe789")],
  }),
])
vi.mock("@/sanity/server-client", () => ({
  serverClient: {
    fetch: (...args: [string, Record<string, unknown>]) =>
      client.fetch(...args),
  },
}))

async function productPage() {
  const product = await client.fetch<PRODUCT_BY_SLUG_QUERY_RESULT>(
    PRODUCT_BY_SLUG_QUERY,
    { slug: "copo-de-teste" }
  )
  assert.isNotNull(product)
  const related = await client.fetch<RELATED_PRODUCTS_QUERY_RESULT>(
    RELATED_PRODUCTS_QUERY,
    { id: product._id, categoryId: "" }
  )
  return render(<ProductTemplate product={product} related={related} />)
}

function variants(image: HTMLImageElement, id: string) {
  expect(image.srcset).not.toBe("")
  return image.srcset.split(", ").map((entry) => {
    const [source, descriptor] = entry.split(" ")
    const url = new URL(source)
    expect(url.origin).toBe("https://cdn.sanity.io")
    expect(url.pathname).toContain(`/${id}-2400x1500.jpg`)
    const width = Number(url.searchParams.get("w"))
    expect(descriptor).toBe(`${width}w`)
    expect(url.searchParams.get("h")).toBe(String(width * 1.25))
    expect(url.searchParams.get("rect")).toBe("1200,0,1200,1500")
    expect(url.searchParams.get("fit")).toBe("crop")
    expect(url.searchParams.get("auto")).toBe("format")
    return width
  })
}

it("offers phone and desktop sizes for the gallery and both card images", async () => {
  const page = await productPage()
  const [gallery, card, hover] = Array.from(
    page.querySelectorAll<HTMLImageElement>('img:not([alt="Cerami Mandy"])')
  )
  expect(variants(gallery, "abc123")).toEqual(
    expect.arrayContaining([320, 640, 1600])
  )
  expect(gallery.sizes).toContain("85vw")
  expect(gallery.sizes).toContain("45.6vw")
  expect(gallery.sizes).toContain("800px")
  expect(variants(card, "def456")).toEqual(
    expect.arrayContaining([384, 768, 960])
  )
  expect(variants(hover, "efe789")).toEqual(variants(card, "def456"))
  expect(card.sizes).toContain("100vw - 2rem")
  expect(card.sizes).toContain("467px")
  expect(hover.sizes).toBe(card.sizes)
  expect(hover.alt).toBe("")
})

it("offers one, two and three times the 80px bag and checkout thumbnail width", async () => {
  const items = await getBagProducts(["piece-1"])
  const image = render(<BagItems items={items} missing={[]} />).querySelector(
    "img"
  )
  assert.isNotNull(image)
  expect(variants(image, "abc123")).toEqual(
    expect.arrayContaining([80, 160, 240])
  )
  expect(image.sizes).toBe("80px")
})

it("keeps all three local logos unchanged", async () => {
  const views = [render(<Hero />), render(<Footer />), await productPage()]
  const logos = views.map((view) => view.querySelector("img"))
  expect(logos.map((logo) => logo?.getAttribute("src"))).toEqual([
    "/cerami/logo-mark.png",
    "/cerami/wordmark.png",
    "/cerami/logo-wordmark.png",
  ])
  expect(logos.every((logo) => logo?.srcset === "")).toBe(true)
})

it.each([
  "https://cdn.sanity.io.example.test/images/other/production/abc-80x100.jpg",
  "https://cdn.sanity.io/images/other/production/abc-80x100.jpg",
  "data:image/png;base64,AA==",
])(
  "does not render a product image outside this dataset (%s)",
  async (imageUrl) => {
    const [item] = await getBagProducts(["piece-1"])
    const view = render(
      <BagItems items={[{ ...item, imageUrl }]} missing={[]} />
    )
    expect(view.querySelectorAll("img").length).toBe(0)
  }
)
