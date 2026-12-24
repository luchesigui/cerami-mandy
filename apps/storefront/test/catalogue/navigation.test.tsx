import { statSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { assert, expect, it, vi } from "vitest"

import Privacy from "@/app/(main)/politica-de-privacidade/page"
import Terms from "@/app/(main)/termos-de-uso/page"
import Returns from "@/app/(main)/trocas-e-devolucoes/page"
import { PRODUCT_BY_SLUG_QUERY, RELATED_PRODUCTS_QUERY } from "@/sanity/queries"
import { BagProvider } from "@modules/bag/bag-context"
import ProductTemplate from "@modules/home/components/cerami-catalogue/product-template"
import Hero from "@modules/home/components/hero"
import Footer from "@modules/layout/templates/footer"
import Nav from "@modules/layout/templates/nav"
import type {
  PRODUCT_BY_SLUG_QUERY_RESULT,
  RELATED_PRODUCTS_QUERY_RESULT,
} from "../../sanity.types"
import { createFakeSanity } from "../support/fake-sanity"
import { productDoc } from "../support/fixtures"

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: { fragment(html: string): DocumentFragment }
}
const render = (view: ReactElement) =>
  JSDOM.fragment(renderToStaticMarkup(<BagProvider>{view}</BagProvider>))

const session = vi.hoisted(() => ({ authenticated: false }))
vi.mock("@modules/auth/auth-context", () => ({ useAuth: () => session }))

it.each([
  { authenticated: false, path: "/entrar", name: "Entrar" },
  { authenticated: true, path: "/conta", name: "Minha Conta" },
])(
  "links to the bag and $path in the header",
  ({ authenticated, path, name }) => {
    session.authenticated = authenticated
    const nav = render(<Nav />)
    expect(nav.querySelector('a[href="/sacola"]')?.textContent).toBe(
      "Sacola (0)",
    )
    expect(nav.querySelector(`a[href="${path}"]`)?.textContent).toBe(name)
  },
)

function checkLogo(view: DocumentFragment, selector: string) {
  const logo = view.querySelector<HTMLImageElement>(selector)
  assert.isNotNull(logo, `Missing logo matching ${selector}`)
  expect(logo.alt).toContain("Cerami Mandy")
  // Next can serve the public file directly or through its image optimizer.
  const src = new URL(logo.src, "https://shop.example.test")
  const file = src.searchParams.get("url") ?? src.pathname
  expect(statSync(join("public", file)).isFile()).toBe(true)
}

const homeLogo = 'a[href="/"][aria-label="Cerami Mandy - início"] img'

it("shows the store logo and links home from the footer", () => {
  checkLogo(render(<Hero />), "img")
  checkLogo(render(<Footer />), homeLogo)
})

it.each([
  ["/politica-de-privacidade", "Privacidade", Privacy],
  ["/termos-de-uso", "Termos de Uso", Terms],
  ["/trocas-e-devolucoes", "Trocas e Devoluções", Returns],
] as const)(
  "links from the footer to %s and back home",
  (path, label, Page) => {
    const footer = render(<Footer />)
    expect(footer.querySelector(`a[href="${path}"]`)?.textContent).toBe(label)
    const page = render(<Page />)
    expect(page.querySelector('a[href="/"]')?.textContent).toBe(
      "Voltar para a vitrine",
    )
  },
)

it("uses only the public WhatsApp contact and never inserts customer or sender data in links", () => {
  vi.stubEnv("NEXT_PUBLIC_WHATSAPP_NUMBER", "+1 (202) 555-0136")
  vi.stubEnv("SHIPPING_SENDER_DOCUMENT", "private-document")
  vi.stubEnv("SHIPPING_SENDER_EMAIL", "private@example.test")
  vi.stubEnv("SHIPPING_SENDER_PHONE", "private-phone")
  vi.stubEnv("SHIPPING_SENDER_ADDRESS", "private-address")
  for (const View of [Footer, Privacy, Terms, Returns]) {
    const page = render(<View />)
    const links = Array.from(page.querySelectorAll('a[href^="https://wa.me/"]'))
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) {
      expect(link.getAttribute("href")).toBe("https://wa.me/12025550136")
      expect(link.textContent).toContain("WhatsApp")
    }
    expect(page.textContent).not.toMatch(/private[-@]|em total conformidade/i)
    expect(page.querySelector('a[href^="mailto:"]')).toBeNull()
  }
})

it("explains browser storage, the fair notification, providers and a manual deletion request", () => {
  const privacy = render(<Privacy />)
  const text = privacy.textContent?.replace(/\s+/g, " ")
  expect(text).toMatch(/InfinitePay recebe [^.]+endereço/)
  expect(text).toContain("o site recebe a confirmação do pagamento")
  for (const term of ["ViaCEP", "Sanity", "Resend", "Vercel", "InfinitePay", "Melhor Envio", "feirinha", "sacola", "30 minutos", "aba"]) {
    expect(text).toContain(term)
  }
  const removal = Array.from(privacy.querySelectorAll("h2"))
    .find((h) => h.textContent?.includes("Como excluir sua conta"))?.closest("section")
  expect(removal?.querySelector('a[href^="https://wa.me/"]')).toBeTruthy()
  expect(removal?.textContent).toMatch(/senha[\s\S]*código/)
  expect(removal?.textContent).toMatch(/obrigações legais/)
  expect(render(<Terms />).textContent).toMatch(/peças surpresa|caixas surpresa|blind box/i)
  expect(render(<Terms />).textContent).not.toMatch(/estoque de cada peça é unitário/)
  const returns = render(<Returns />).textContent?.replace(/\s+/g, " ")
  expect(returns).not.toMatch(/por e-mail|CM-XXXX/)
  expect(returns).toContain("1 dia útil")
  expect(returns).toMatch(/7 \(sete\) dias corridos a partir do recebimento/)
})

it("links home from a piece and opens a related piece by its slug", async () => {
  const { client } = createFakeSanity([
    productDoc(),
    productDoc({ _id: "piece-2", title: "Prato", slug: { current: "prato" } }),
  ])
  const product = await client.fetch<PRODUCT_BY_SLUG_QUERY_RESULT>(
    PRODUCT_BY_SLUG_QUERY,
    { slug: "prato" },
  )
  const related = await client.fetch<RELATED_PRODUCTS_QUERY_RESULT>(
    RELATED_PRODUCTS_QUERY,
    { id: "piece-2", categoryId: "" },
  )
  assert.isNotNull(product)
  const page = render(<ProductTemplate product={product} related={related} />)
  checkLogo(page, homeLogo)
  const card = page.querySelector('a[href="/produtos/copo-de-teste"]')
  assert.isNotNull(card, "Missing link to Copo de teste")
  expect(card.textContent).toContain("Copo de teste")
})
