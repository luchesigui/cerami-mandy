// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import postcss from "postcss"
import tailwindcss from "tailwindcss"
import { assert, beforeAll, expect, it, vi } from "vitest"

import AccountPage from "@/app/(main)/conta/page"
import LoginPage from "@/app/(main)/entrar/page"
import { PRODUCT_BY_SLUG_QUERY } from "@/sanity/queries"
import { LOCAL_PICKUP_OPTION } from "@lib/shipping/types"
import AddToBagButton from "@modules/bag/components/add-to-bag-button"
import BagItems from "@modules/bag/components/bag-items"
import CheckoutTemplate from "@modules/bag/templates/checkout-template"
import ProductCard from "@modules/home/components/cerami-catalogue/product-card"
import ProductTemplate from "@modules/home/components/cerami-catalogue/product-template"
import Nav from "@modules/layout/templates/nav"
import type { PRODUCT_BY_SLUG_QUERY_RESULT } from "../../sanity.types"
import { createFakeSanity } from "../support/fake-sanity"
import { productDoc } from "../support/fixtures"

const router = { replace: vi.fn() }
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}))
const session = { loaded: true, authenticated: false, customer: null as { email: string } | null }
vi.mock("@modules/auth/auth-context", () => ({ useAuth: () => session }))
vi.mock("@modules/bag/bag-context", () => ({
  useBag: () => ({
    hydrated: true,
    count: 1,
    ids: ["one"],
    buyIds: ["one"],
    pending: [
      {
        productIds: ["mine"],
        expiresAt: "2099-03-01T13:00:00Z",
        orderId: "abc",
        accessToken: "demo",
      },
    ],
    has: () => false,
    cep: "",
    shipping: LOCAL_PICKUP_OPTION,
  }),
}))
vi.mock("@modules/bag/use-bag-products", () => ({
  useBagProducts: () => ({ buyItems: [], buyMissing: [], subtotal: 25 }),
}))

beforeAll(async () => {
  const { client } = createFakeSanity([
    productDoc({ compareAtPrice: 40, inventory: 0 }),
  ])
  const product = await client.fetch<PRODUCT_BY_SLUG_QUERY_RESULT>(
    PRODUCT_BY_SLUG_QUERY,
    { slug: "copo-de-teste" }
  )
  assert.isNotNull(product)
  const card = {
    ...product,
    image: null,
    hoverImage: null,
    badges: ["novidade", "destaque"],
  }
  document.body.className = "bg-[#FFFDF9] text-[#010204]"
  document.body.innerHTML = renderToStaticMarkup(
    <>
      <Nav />
      <ul>
        <ProductCard product={card} />
        <ProductCard
          product={{ ...card, badges: [], inventory: 1, reserved: true }}
        />
      </ul>
      <ProductTemplate product={{ ...product, inventory: 1 }} related={[]} />
      <AddToBagButton soldOut productId="sold" />
      <BagItems
        items={[
          {
            id: "mine",
            title: "Peça",
            slug: null,
            imageUrl: null,
            imageAlt: "",
            price: 25,
            available: false,
            reserved: true,
          },
        ]}
        missing={[]}
      />
      <section id="checkout">
        <CheckoutTemplate />
      </section>
      <section id="login">
        <LoginPage />
      </section>
    </>
  )

  session.authenticated = true
  session.customer = { email: "account@example.test" }
  const account = document.createElement("section")
  const root = createRoot(account)
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("fetch", async () =>
    Response.json({
      customer: { name: "Teste", ...session.customer },
      orders: [
        {
          id: "a",
          number: 1,
          items: [],
          status: "enviado",
          trackingCode: "TEST",
        },
      ],
    })
  )
  await act(async () => root.render(<AccountPage />))
  document.body.insertAdjacentHTML("beforeend", account.innerHTML)
  await act(async () => root.unmount())

  const source = readFileSync("src/styles/globals.css", "utf8").replace(
    /@import "tailwindcss\/(\w+)";/g,
    "@tailwind $1;"
  )
  const { css } = await postcss([
    tailwindcss({
      content: [{ raw: document.body.outerHTML, extension: "html" }],
    }),
  ]).process(source, { from: undefined })
  // jsdom lacks hover, placeholder and computed CSS variable support.
  const style = document.createElement("style")
  style.textContent = css
    .replace(/:hover/g, "[data-hover]")
    .replace(/::placeholder/g, "[placeholder]")
    .replace(/var\(--tw-(?:bg|text)-opacity, 1\)/g, "1")
  document.head.append(style)
})

const rgb = (color: string) => {
  assert.match(color, /^rgba?\(/)
  return color.match(/[\d.]+/g)!.map(Number)
}
function over([r, g, b, a = 1]: number[], base: number[], opacity = 1) {
  return [r, g, b].map((v, i) => v * a * opacity + base[i] * (1 - a * opacity))
}
function background(el: Element | null): number[] {
  return el
    ? over(
        rgb(getComputedStyle(el).backgroundColor),
        background(el.parentElement)
      )
    : [255, 255, 255]
}
function luminance(color: number[]) {
  const [r, g, b] = color
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function check(element: Element, hover = false) {
  element.toggleAttribute("data-hover", hover)
  const style = getComputedStyle(element)
  const parent = background(element.parentElement)
  const bg = background(element)
  const fg = over(rgb(style.color), bg)
  const [dark, light] = [fg, bg]
    .map((c) => luminance(over(c, parent, Number(style.opacity))))
    .sort((a, b) => a - b)
  const ratio = (light + 0.05) / (dark + 0.05)
  const label = element.textContent || element.getAttribute("placeholder")
  expect.soft(ratio, `${label} (hover ${hover})`).toBeGreaterThanOrEqual(4.5)
}

it("keeps product labels, all four badges, the sold button and original price legible", () => {
  const elements = Array.from(document.querySelectorAll("span, button")).filter(
    (el) =>
      /^(Feito à mão|Novidade|Destaque|Vendida|Reservada|Reservada para você|R\$\s*40)$/.test(
        el.textContent ?? ""
      )
  )
  expect(elements).toHaveLength(10)
  elements.forEach((el) => check(el))
})

it("keeps checkout labels, sign-in hints and placeholder text readable", () => {
  const required = Array.from(
    document.querySelectorAll("#checkout span")
  ).filter((el) => el.textContent === "obrigatório")
  expect(required.length).toBeGreaterThan(0)
  const fields = document.querySelectorAll(
    "#login input[placeholder], #checkout input[placeholder]"
  )
  expect(fields.length).toBeGreaterThan(0)
  required.forEach((el) => check(el))
  fields.forEach((el) => check(el))
  document
    .querySelectorAll("#login p, #checkout aside p")
    .forEach((el) => check(el))
})

it.each([
  'header a[href="/entrar"]',
  'a[href="/entrar?redirect=/finalizar"]',
  'a[href*="melhorrastreio"]',
])("keeps %s readable on hover and at rest", (selector) => {
  const link = document.querySelector(selector)
  assert.isNotNull(link)
  check(link)
  check(link, true)
  if (selector.startsWith("header"))
    expect(rgb(getComputedStyle(link).color)).toEqual([252, 171, 66])
})
