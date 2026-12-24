import { createRequire } from "node:module"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { assert, beforeEach, describe, expect, it, vi } from "vitest"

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
vi.mock("@/sanity/server-client", () => ({
  get serverClient() {
    return sanity.client
  },
}))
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
    expect(section).toContain('href="/vendidas"')
    expect(section).not.toContain("Vendida 2<")
    expect(section).not.toContain("R$")
  })
})

describe("the product page", () => {
  const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
    JSDOM: { fragment(html: string): DocumentFragment }
  }
  const expectInfo = (html: string, details: Record<string, string> = {}) => {
    const page = JSDOM.fragment(html)
    const headings = Array.from(page.querySelectorAll("h2")).filter(
      (heading) => heading.textContent === "INFORMAÇÕES ADICIONAIS"
    )
    expect(headings).toHaveLength(1)
    const section = headings[0].closest("section")
    assert.isNotNull(section)
    const text = (selector: string) =>
      Array.from(section.querySelectorAll("*"))
        .filter((element) => element.matches(selector))
        .map((element) => element.textContent)
    expect(text("p strong")).toEqual([
      "✨ 100% Modelada e Pintada à Mão:",
      "Material:",
      "Cuidados:",
    ])
    const hasDetails = Object.keys(details).length > 0
    expect(text("p, h3, dt, dd")).toEqual([
      "✨ 100% Modelada e Pintada à Mão: Da modelagem inicial de cada curva aos detalhes minuciosos da pintura, tudo foi feito manualmente. É uma escultura utilitária criada sem moldes industriais — o que significa formas orgânicas, personalidade viva e a certeza de que é uma peça absolutamente única no mundo, assim como você!",
      "Material: Cerâmica de alta temperatura.",
      "Cuidados: Para conservar a peça, lave com água, sabão neutro e esponja macia, evitando o uso de produtos abrasivos. Pode ir na máquina de lavar e no microondas.",
      ...(hasDetails ? ["Detalhes desta peça"] : []),
      ...Object.entries(details).flat(),
    ])
    expect(section.querySelectorAll("dl")).toHaveLength(hasDetails ? 1 : 0)
  }

  const render = async (slug: string) => {
    const { default: ProductPage } = await import(
      "@/app/(main)/produtos/[slug]/page"
    )
    const page = await ProductPage({ params: Promise.resolve({ slug }) })
    return renderToStaticMarkup(createElement(BagProvider, null, page))
  }

  const structuredData = async (slug = "copo-de-teste") => {
    const page = JSDOM.fragment(await render(slug))
    const scripts = page.querySelectorAll("script")
    expect(scripts).toHaveLength(1)
    expect(scripts[0].type).toBe("application/ld+json")
    return JSON.parse(scripts[0].textContent ?? "")
  }

  it("escapes product data and labels the exact BRL offer and public photo", async () => {
    const name = "Copo </script><script>alert(1)</script>"
    fake.docs.update("piece-1", {
      title: name,
      price: 47.09,
      compareAtPrice: 99,
      images: [{ _type: "image", asset: { _ref: "image-abc123-900x1125-jpg" } }],
    })
    const url = "https://www.ceramimandy.com.br/produtos/copo-de-teste"
    expect(await structuredData()).toEqual({
      "@context": "https://schema.org",
      "@type": "Product",
      name,
      url,
      image: expect.stringMatching(/^https:\/\/cdn\.sanity\.io\/images\/.+abc123-900x1125\.jpg/),
      offers: {
        "@type": "Offer",
        price: "47.09",
        priceCurrency: "BRL",
        availability: "https://schema.org/InStock",
        url,
      },
    })
  })

  it("does not advertise sold, reserved or fair-only pieces as available online", async () => {
    expect(await structuredData("vendida-1")).not.toHaveProperty("offers")
    fake.docs.update("piece-1", { inventory: 5, reservedUntil: "2099-01-01T00:00:00Z" })
    expect((await structuredData()).offers.availability).toBe("https://schema.org/OutOfStock")
    fake.docs.update("piece-1", { reservedUntil: "2000-01-01T00:00:00Z" })
    expect((await structuredData()).offers.availability).toBe("https://schema.org/InStock")
    fake.docs.set({ _type: "fairMode", _id: "fairMode", active: true })
    expect((await structuredData()).offers.availability).toBe("https://schema.org/InStoreOnly")
    fake.docs.update("piece-1", { reservedUntil: "2099-01-01T00:00:00Z" })
    expect((await structuredData()).offers.availability).toBe("https://schema.org/OutOfStock")
    fake.docs.update("piece-1", { reservedUntil: null })
    fake.docs.update("fairMode", { active: null })
    expect(await structuredData()).not.toHaveProperty("offers")
  })

  it("omits unavailable fields and never invents a price or a title", async () => {
    fake.docs.update("piece-1", { price: null })
    expect(await structuredData()).toEqual({
      "@context": "https://schema.org", "@type": "Product", name: "Copo de teste",
      url: "https://www.ceramimandy.com.br/produtos/copo-de-teste",
    })
    fake.docs.update("piece-1", { title: " " })
    expect(await render("copo-de-teste")).not.toContain("application/ld+json")
  })

  it("shows the price of a piece for sale", async () => {
    const html = await render("copo-de-teste")

    expect(html).toMatch(/R\$\s*137</)
    expect(html).toContain("Comprar")
  })

  it("keeps just the standard copy without demo items or empty galleries", async () => {
    fake.docs.update("piece-1", { title: null })
    const html = await render("copo-de-teste")

    expectInfo(html)
    expect(html).not.toMatch(/nome-da-caneca|Nome da Caneca|PRODUTOS SIMILARES/)
    expect(html).not.toContain("Descrição da caneca")
    expect(html).not.toMatch(/Fotos do produto|Foto anterior|Próxima foto/)
  })

  it("keeps just the standard copy when all the specific fields are blank", async () => {
    fake.docs.update("piece-1", {
      details: {
        material: " ",
        dimensions: "",
        weight: "  ",
        glaze: "\t",
        careInstructions: "\n",
      },
    })
    expectInfo(await render("copo-de-teste"))
  })

  it("shows the configured prices, description, photo and care instructions", async () => {
    fake.docs.update("piece-1", {
      price: 89.4,
      compareAtPrice: 105.05,
      description: [
        { _type: "block", children: [{ _type: "span", text: "Pintura azul" }] },
      ],
      details: {
        material: "Grés",
        careInstructions: "Lavar à mão",
        glaze: " ",
      },
      images: [
        {
          _key: "photo1",
          asset: { _ref: "image-abc123-900x1125-jpg" },
          alt: "Lado azul",
        },
      ],
    })
    const html = await render("copo-de-teste")

    expect(html).toMatch(/R\$\s*89,40/)
    expect(html).toMatch(/R\$\s*105,05/)
    expect(html).toContain("Pintura azul")
    expectInfo(html, { Material: "Grés", Cuidados: "Lavar à mão" })
    expect(html).not.toContain("Próxima foto")
    expect(html).toContain('alt="Lado azul"')
  })

  it("adds every supplied detail after the standard copy on a sold piece", async () => {
    fake.docs.update("sold-1", {
      details: {
        material: "Porcelana",
        dimensions: "9 × 7 cm",
        weight: "210 g",
        glaze: "Azul fosco",
        careInstructions: "Lavar à mão",
      },
    })
    expectInfo(await render("vendida-1"), {
      Material: "Porcelana",
      Dimensões: "9 × 7 cm",
      Peso: "210 g",
      "Esmalte e acabamento": "Azul fosco",
      Cuidados: "Lavar à mão",
    })
  })

  it("keeps the gallery controls for multiple real photos", async () => {
    fake.docs.update("piece-1", {
      images: [
        { _key: "missing" },
        { _key: "front", asset: { _ref: "image-abc123-900x1125-jpg" } },
        { _key: "back", asset: { _ref: "image-abc124-900x1125-jpg" } },
      ],
    })
    const html = await render("copo-de-teste")
    expect(html).toContain("Foto anterior")
    expect(html).toContain("Próxima foto")
    expect(html).toContain("abc123")
    expect(html).toContain("abc124")
  })

  it("respects reservations and allows a restocked piece with multiple units", async () => {
    fake.docs.update("piece-1", {
      inventory: 5,
      reservedUntil: "2099-10-16T10:00:00Z",
    })
    const reserved = await render("copo-de-teste")
    expect(reserved).toContain("Reservada")
    expect(reserved).not.toContain("Comprar")

    fake.docs.update("piece-1", { reservedUntil: "2020-01-01T00:00:00Z" })
    expect(await render("copo-de-teste")).toContain("Comprar")
  })

  it.each([
    { inventory: null },
    { inventory: -1 },
    { inventory: 0.5 },
    { price: null },
    { price: 0 },
  ])(
    "does not offer a purchase with missing or invalid stock or price %j",
    async (data) => {
      fake.docs.update("piece-1", data)
      const html = await render("copo-de-teste")
      expect(html).toContain("Indisponível")
      expect(html).not.toMatch(/Comprar|Vendida|R\$/)
    }
  )

  it("uses the product title once with the root brand template", async () => {
    const { generateMetadata } = await import(
      "@/app/(main)/produtos/[slug]/page"
    )
    const metadata = await generateMetadata({
      params: Promise.resolve({ slug: "copo-de-teste" }),
    })
    expect(metadata.title).toBe("Copo de teste")
    expect(metadata.alternates?.canonical).toBe("https://www.ceramimandy.com.br/produtos/copo-de-teste")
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

  it("shows the full price after a restock and ignores stale stock badges", () => {
    const html = renderToStaticMarkup(
      <ProductCard
        product={{
          ...product,
          inventory: 5,
          price: 89.4,
          badges: ["destaque", "esgotada", "reservada"],
        }}
      />
    )
    expect(html).toMatch(/R\$\s*89,40/)
    expect(html).toContain("Destaque")
    expect(html).not.toMatch(/Vendida|Reservada/)
  })

  it("hides the price on a sold card even with a stale reservation", () => {
    const html = renderToStaticMarkup(
      <ProductCard product={{ ...product, inventory: 0, reserved: true }} />
    )
    expect(html).toContain("Vendida")
    expect(html).not.toMatch(/R\$|Reservada/)
  })

  it("shows a reservation on the card without an empty image space", () => {
    const html = renderToStaticMarkup(
      <ProductCard product={{ ...product, image: null, reserved: true }} />
    )
    expect(html).toContain("Reservada")
    expect(html).not.toMatch(/Vendida|<img |aspect-/)
  })
})
