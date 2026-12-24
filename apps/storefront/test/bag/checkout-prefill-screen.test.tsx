import { createRequire } from "node:module"
import { createElement } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { BagProvider } from "@modules/bag/bag-context"
import CheckoutTemplate from "@modules/bag/templates/checkout-template"

import { createFakeSanity, type FakeSanity } from "../support/fake-sanity"
import { customerDoc, FAKE_ADDRESS, FAKE_CUSTOMER, productDoc } from "../support/fixtures"
import { cookieJar, nextHeadersMock, stubShopEnv } from "../support/mocks"

const sanity = vi.hoisted(() => {
  const state = { client: undefined as unknown, early: { withConfig: () => ({ fetch: async () => [] }) } }
  return {
    state,
      // Loaded at import time, so it forwards to the fake created later.
    early: { withConfig: () => ({ fetch: async () => [] }) },
    stub: new Proxy(
      {},
      {
        get: (_target, key) => {
          const client = (state.client ?? state.early) as Record<string | symbol, unknown>
          const value = client[key]
          return typeof value === "function" ? value.bind(client) : value
        },
      }
    ),
  }
})
vi.mock("@/sanity/client", () => ({
  get client() {
    return sanity.stub
  },
}))
vi.mock("next/headers", () => nextHeadersMock())
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  usePathname: () => "/finalizar",
}))

// jsdom is already installed as a dependency of the Studio; nothing new is installed.
const { JSDOM } = createRequire(
  new URL("../../../../studio-cerami-mandy/package.json", import.meta.url)
)("jsdom") as { JSDOM: new (html: string, options: object) => { window: Record<string, unknown> & { document: Document } } }

const PASSWORD = "fake-password"
const FIELDS = [
  "name",
  "email",
  "phone",
  "cpf",
  "cep",
  "street",
  "number",
  "complement",
  "neighborhood",
  "city",
  "state",
] as const

let fake: FakeSanity
let host: HTMLElement
let root: { unmount: () => void }
let act: typeof import("react").act
const calls: string[] = []

const installDom = () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://shop.example.test/finalizar",
  })
  const g = globalThis as Record<string, unknown>
  g.window = dom.window
  g.self = dom.window
  for (const k of [
    "document",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "Event",
    "CustomEvent",
    "Node",
    "getComputedStyle",
    "MutationObserver",
  ]) {
    Object.defineProperty(g, k, {
      value: dom.window[k],
      configurable: true,
      writable: true,
    })
  }
  g.IS_REACT_ACT_ENVIRONMENT = true
}

beforeEach(async () => {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("AUTH_SECRET", "fake-auth-secret-for-tests-only-000000")
  cookieJar.clear()
  installDom()
  const { hashPassword } = await import("@lib/auth/password")
  fake = createFakeSanity([
    productDoc(),
    customerDoc({ passwordHash: await hashPassword(PASSWORD) }),
  ])
  sanity.state.client = fake.client
  window.localStorage.setItem("cerami-bag", JSON.stringify({ ids: ["piece-1"] }))
  calls.length = 0

  // The browser talks to the real session and account routes; the CEP lookup
  // answers with the saved address.
  vi.stubGlobal("fetch", async (input: string) => {
    const url = String(input)
    calls.push(url)
    if (url === "/api/auth/sessao") {
      return (await import("@/app/api/auth/sessao/route")).GET()
    }
    if (url === "/api/conta") {
      return (await import("@/app/api/conta/route")).GET()
    }
    if (url === "/api/cep/20000000") {
      return Response.json({
        street: "Rua do CEP Digitado",
        neighborhood: "Bairro Digitado",
        city: "Rio de Janeiro",
        state: "RJ",
      })
    }
    if (url.startsWith("/api/cep/")) {
      return Response.json({
        street: FAKE_ADDRESS.street,
        neighborhood: FAKE_ADDRESS.neighborhood,
        city: FAKE_ADDRESS.city,
        state: FAKE_ADDRESS.state,
      })
    }
    throw new Error(`Unexpected request in a test: ${url}`)
  })
  ;({ act } = await import("react"))
})

afterEach(async () => {
  await act(async () => root?.unmount())
})

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })

const mount = async () => {
  const { createRoot } = await import("react-dom/client")
  host = document.createElement("div")
  document.body.appendChild(host)
  const reactRoot = createRoot(host)
  root = reactRoot
  await act(async () => {
    reactRoot.render(
      createElement(BagProvider, null, createElement(CheckoutTemplate))
    )
  })
  await settle()
  await settle()
}

const values = () =>
  Object.fromEntries(
    FIELDS.map((name) => [
      name,
      host.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)
        ?.value ?? null,
    ])
  )

const login = async () => {
  const { POST } = await import("@/app/api/auth/entrar-senha/route")
  const { NextRequest } = await import("next/server")
  const res = await POST(
    new NextRequest("https://shop.example.test/api/auth/entrar-senha", {
      method: "POST",
      headers: { "x-real-ip": "192.0.2.30" },
      body: JSON.stringify({ email: FAKE_CUSTOMER.email, password: PASSWORD }),
    })
  )
  expect(res.status).toBe(200)
}

const ACCOUNT_FORM = {
  name: FAKE_CUSTOMER.name,
  email: FAKE_CUSTOMER.email,
  phone: FAKE_CUSTOMER.phone,
  cpf: FAKE_CUSTOMER.cpf,
  cep: "01001-000",
  street: FAKE_ADDRESS.street,
  number: FAKE_ADDRESS.number,
  complement: "",
  neighborhood: FAKE_ADDRESS.neighborhood,
  city: FAKE_ADDRESS.city,
  state: FAKE_ADDRESS.state,
}

const EMPTY = Object.fromEntries(FIELDS.map((name) => [name, ""]))

describe("the checkout form", () => {
  it("is empty for a visitor who is not logged in", async () => {
    await mount()

    expect(values()).toEqual(EMPTY)
    expect(host.textContent).toContain("Já tem uma conta")
    expect(host.textContent).not.toContain("Conectado como")
    expect(calls).toContain("/api/auth/sessao")
    expect(calls).not.toContain("/api/conta")
  })

  it("is filled from the account of the logged in customer", async () => {
    await login()

    await mount()

    expect(values()).toEqual(ACCOUNT_FORM)
    expect(host.textContent).toContain("Conectado como")
    expect(host.textContent).toContain(FAKE_CUSTOMER.name)
    expect(calls).toContain("/api/conta")
  })

  it("keeps what the customer had already typed before logging in", async () => {
    window.localStorage.setItem(
      "cerami-checkout",
      JSON.stringify({
        ...EMPTY,
        name: "Nome Digitado Antes",
        phone: "(11) 95555-5555",
        cep: "01001-000",
        number: "99",
      })
    )
    await login()

    await mount()

    expect(values()).toEqual({
      ...ACCOUNT_FORM,
      name: "Nome Digitado Antes",
      phone: "(11) 95555-5555",
      number: "99",
    })
  })

  it("does not mix the saved address into a different address already typed", async () => {
    window.localStorage.setItem(
      "cerami-checkout",
      JSON.stringify({ ...EMPTY, cep: "20000-000", street: "Outra Rua" })
    )
    await login()

    await mount()

    // The CEP lookup fills the address of the typed CEP, not the saved one.
    expect(values()).toMatchObject({
      name: FAKE_CUSTOMER.name,
      email: FAKE_CUSTOMER.email,
      cep: "20000-000",
      street: "Rua do CEP Digitado",
      number: "",
      neighborhood: "Bairro Digitado",
      city: "Rio de Janeiro",
      state: "RJ",
    })
  })

  it("stays empty for a visitor even when an earlier visit saved nothing", async () => {
    window.localStorage.setItem("cerami-checkout", JSON.stringify(EMPTY))

    await mount()

    expect(values()).toEqual(EMPTY)
  })
})
