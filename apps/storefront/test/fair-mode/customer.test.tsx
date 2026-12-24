// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { BagProvider } from "@modules/bag/bag-context"
import AddToBagButton from "@modules/bag/components/add-to-bag-button"
import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { productDoc } from "../support/fixtures"
import { stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.client
  },
}))
vi.mock("@modules/bag/actions", () => ({ getBagProducts: vi.fn() }))

const title = "Café & Chá + Açúcar #2"
let fake: FakeSanity
let root: Root

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("NEXT_PUBLIC_WHATSAPP_NUMBER", "+1 (202) 555-0136")
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  localStorage.clear()
  fake = createFakeSanity([productDoc({ title })])
  sanity.client = fake.client
  const { GET } = await import("@/app/api/modo-feirinha/route")
  const { POST } = await import("@/app/api/modo-feirinha/interesse/route")
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url === "/api/modo-feirinha") return GET()
    if (url === "/api/modo-feirinha/interesse" && init.method === "POST") {
      return POST(new Request(new URL(url, "https://shop.example.test"), init))
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
})

async function buy(active: boolean) {
  fake.docs.set({ _id: "fairMode", _type: "fairMode", active })
  await act(async () => {
    root.render(
      <BagProvider>
        <AddToBagButton
          productId="piece-1"
          productTitle={title}
          soldOut={false}
        />
      </BagProvider>,
    )
  })
  await act(async () => document.querySelector("button")!.click())
}

it("links to the configured WhatsApp with the full piece title during a fair", async () => {
  await buy(true)
  const link = document.querySelector<HTMLAnchorElement>(
    'a[href^="https://wa.me/"]',
  )!
  const url = new URL(link.href)
  expect(url.pathname).toBe("/12025550136")
  expect(url.searchParams.get("text")).toContain(title)
  expect(document.querySelector('a[href="/sacola"]')).toBeNull()
})

it("saves a fair signup once and tells the customer about a repeat", async () => {
  await buy(true)
  const input = document.querySelector<HTMLInputElement>('input[type="email"]')!
  const submit = async (email: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, email)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => input.form!.requestSubmit())
    return document.querySelector('[role="status"]')?.textContent
  }
  expect(await submit("Pessoa@example.test")).toContain("avisamos você")
  expect(await submit("pessoa@example.test")).toContain(
    "já demonstrou interesse",
  )
  expect(fake.docs.all("fairInterest")).toMatchObject([
    {
      _id: expect.stringContaining("."),
      email: "pessoa@example.test",
      product: { _ref: "piece-1" },
    },
  ])
})

it("adds the piece to the bag without offering fair signup when the fair is off", async () => {
  await buy(false)
  expect(document.querySelector('a[href="/sacola"]')).not.toBeNull()
  expect(document.querySelector('input[type="email"]')).toBeNull()
  expect(fake.docs.all("fairInterest")).toHaveLength(0)
})

it("rejects stale signups after the fair ends", async () => {
  await buy(true)
  fake.docs.update("fairMode", { active: false })
  const response = await fetch("/api/modo-feirinha/interesse", {
    method: "POST",
    body: JSON.stringify({ productId: "piece-1", email: "pessoa@example.test" }),
  })
  expect(response.status).toBe(409)
  expect(fake.docs.all("fairInterest")).toHaveLength(0)
})
