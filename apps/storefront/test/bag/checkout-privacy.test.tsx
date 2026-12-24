// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { AuthProvider, notifyAuthChange, useAuth } from "@modules/auth/auth-context"
import { BagProvider } from "@modules/bag/bag-context"
import BagTemplate from "@modules/bag/templates/bag-template"
import CheckoutTemplate from "@modules/bag/templates/checkout-template"
import OrderTemplate from "@modules/orders/templates/order-template"
import { FAKE_ADDRESS, FAKE_CUSTOMER } from "../support/fixtures"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/finalizar",
  useSearchParams: () => new URLSearchParams("transaction_nsu=example"),
}))
vi.mock("@modules/bag/actions", () => ({
  getBagProducts: async () => [{ id: "piece-1", title: "Caneca", price: 10, available: true }],
}))

const DRAFT = "cerami-checkout"
const BAG = "cerami-bag"
const account = { ...FAKE_CUSTOMER, address: FAKE_ADDRESS }
let signedIn: typeof account | null
let status: string
let root: Root
let logout: () => Promise<void>

const Capture = () => {
  const auth = useAuth()
  logout = auth.logout
  return <span>{auth.customer?.email}</span>
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  signedIn = null
  status = "aguardando_pagamento"
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.localStorage.setItem(BAG, JSON.stringify({ ids: ["piece-1"] }))
  root = createRoot(document.body.appendChild(document.createElement("div")))
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/sessao") return Response.json({ authenticated: !!signedIn, customer: signedIn })
    if (url === "/api/conta") return Response.json({ customer: signedIn })
    if (url === "/api/auth/sair") signedIn = null
    if (url.startsWith("/api/pedidos/")) return Response.json({ status, items: [], number: "CM-1001", customerName: "Guest Customer" })
    if (url === "/api/cep/20000000") return Response.json({ city: "Rio de Janeiro", state: "RJ" })
    return Response.json({})
  })
})

afterEach(async () => {
  vi.useRealTimers()
  await act(async () => root.unmount())
  document.body.replaceChildren()
})

const render = async (page = <CheckoutTemplate />) => {
  await act(async () => root.render(
    <BagProvider>
      <AuthProvider>
        <Capture />
        {page}
      </AuthProvider>
    </BagProvider>
  ))
}
const refresh = async () => {
  await act(async () => root.render(null))
  await render()
}
const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!
const edit = (name: string, value: string) => act(async () => {
  const input = field(name)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
})

it("purges legacy contact and shipping data even when the shopper only visits the catalogue", async () => {
  localStorage.setItem(DRAFT, JSON.stringify(account))
  localStorage.setItem(BAG, JSON.stringify({ ids: ["piece-1"], cep: "01001000", shipping: { id: 2 } }))
  await render(<div>Catálogo</div>)
  expect(localStorage.getItem(DRAFT)).toBeNull()
  expect(JSON.parse(localStorage.getItem(BAG)!)).toEqual({ ids: ["piece-1"] })
})

it("restores edits in this tab on refresh, without saving a profile or address to localStorage", async () => {
  await render()
  await edit("name", "Guest Customer")
  await edit("cep", "20000000")
  await refresh()
  expect(field("name").value).toBe("Guest Customer")
  expect(field("city").value).toBe("Rio de Janeiro")
  expect(localStorage.getItem(DRAFT)).toBeNull()
  expect(JSON.parse(localStorage.getItem(BAG)!)).toEqual({ ids: ["piece-1"] })
  expect(sessionStorage.getItem(DRAFT)).toContain("Guest Customer")
})

it("does not extend expiry by visiting again or restore a guest's stale fields", async () => {
  const now = Date.now()
  vi.spyOn(Date, "now").mockReturnValue(now)
  await render()
  await edit("name", "Guest Customer")
  vi.mocked(Date.now).mockReturnValue(now + 29 * 60_000)
  await refresh()
  expect(field("name").value).toBe("Guest Customer")
  vi.mocked(Date.now).mockReturnValue(now + 31 * 60_000)
  await refresh()
  expect(field("name").value).toBe("")
  expect(sessionStorage.getItem(DRAFT)).toBeNull()
})

it("discards guest edits on sign-in and account edits on logout without a page reload", async () => {
  await render()
  await edit("name", "Guest Customer")
  signedIn = account
  await act(async () => notifyAuthChange())
  expect(field("name").value).toBe(account.name)
  await edit("name", "Edited Name")
  await act(async () => logout())
  expect(localStorage.getItem("cerami-checkout-reset")).toBeTruthy()
  expect(field("name").value).toBe("")
  expect(field("cep").value).toBe("")
  expect(sessionStorage.getItem(DRAFT)).toBeNull()
})

it("checks the current identity before restoring account edits after a refresh or history restore", async () => {
  signedIn = account
  await render()
  await edit("name", "Edited Name")
  await refresh()
  expect(field("name").value).toBe("Edited Name")
  signedIn = { ...account, name: "Next Shopper", email: "other@example.test" }
  await refresh()
  expect(field("name").value).toBe("Next Shopper")
  signedIn = null
  await act(async () => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })) })
  expect(field("name").value).toBe("")
  expect(field("cep").value).toBe("")
})

it("clears an open checkout on logout from another tab", async () => {
  signedIn = account
  await render()
  await edit("name", "Edited Name")
  signedIn = null
  await act(async () => {
    localStorage.setItem("cerami-checkout-reset", "other-tab")
    window.dispatchEvent(new StorageEvent("storage", { key: "cerami-checkout-reset", newValue: "other-tab" }))
  })
  expect(field("name").value).toBe("")
  expect(field("cep").value).toBe("")
  expect(sessionStorage.getItem(DRAFT)).toBeNull()
  expect(document.body.textContent).not.toContain(account.email)
})

it.each(["pago", "pago_conflito", "aguardando_pagamento", "expirado"])(
  "resets only a confirmed payment on return (%s)",
  async (result) => {
    await render()
    await edit("name", "Guest Customer")
    expect(sessionStorage.getItem(DRAFT)).toContain("Guest Customer")
    status = result
    await render(<OrderTemplate orderId="order-1" token="example" />)
    if (result.startsWith("pago")) {
      expect(sessionStorage.getItem(DRAFT)).toBeNull()
      expect(localStorage.getItem("cerami-checkout-reset")).toMatch(/^paid:/)
    } else {
      expect(sessionStorage.getItem(DRAFT)).toContain("Guest Customer")
    }
  }
)

it("expires a guest's draft and visible fields even in a tab left open", async () => {
  vi.useFakeTimers()
  await render()
  await edit("name", "Guest Customer")
  await act(async () => { vi.advanceTimersByTime(30 * 60_000) })
  expect(field("name").value).toBe("")
  expect(sessionStorage.getItem(DRAFT)).toBeNull()
})

it("keeps a different CEP typed while the account is still loading", async () => {
  signedIn = account
  const request = fetch
  let resolve!: (response: Response) => void
  const paused = new Promise<Response>((done) => { resolve = done })
  vi.stubGlobal("fetch", (url: string) => url === "/api/conta" ? paused : request(url))
  await render()
  await edit("name", "Edited Name")
  await edit("cep", "20000000")
  await act(async () => resolve(Response.json({ customer: account })))
  expect(field("name").value).toBe("Edited Name")
  expect(field("email").value).toBe(account.email)
  expect(field("city").value).toBe("Rio de Janeiro")
  expect(field("number").value).toBe("")
  expect(sessionStorage.getItem(DRAFT)).not.toContain(account.cpf)
})

it("never restores a guest draft when the session could not be checked", async () => {
  await render()
  await edit("name", "Guest Customer")
  vi.stubGlobal("fetch", async () => Response.json({}, { status: 503 }))
  await refresh()
  expect(field("name").value).toBe("")
  expect(sessionStorage.getItem(DRAFT)).toBeNull()
})

it("discards a stale session response if the account request sees a different customer", async () => {
  signedIn = account
  const request = fetch
  vi.stubGlobal("fetch", (url: string) => url === "/api/conta"
    ? Response.json({ customer: { ...account, email: "other@example.test" } })
    : request(url))
  await render()
  expect(field("email").value).toBe("")
  expect(field("cpf").value).toBe("")
})

it("detects payment while visiting the bag and keeps unpaid retries available after reopening", async () => {
  await render()
  await edit("name", "Guest Customer")
  const key = "cerami-pending-orders"
  localStorage.setItem(key, JSON.stringify([{
    orderId: "00000000-0000-4000-8000-000000000001",
    accessToken: "fake-access-token-1",
    expiresAt: new Date(Date.now() + 28 * 60_000).toISOString(),
    productIds: ["piece-1"],
  }]))
  await refresh()
  expect(document.body.textContent).toContain("Continuar pagamento")
  expect(sessionStorage.getItem(DRAFT)).toContain("Guest Customer")
  status = "pago_conflito"
  await render(<BagTemplate />)
  expect(localStorage.getItem(key)).toBeNull()
  expect(sessionStorage.getItem(DRAFT)).toBeNull()
  expect(JSON.parse(localStorage.getItem(BAG)!)).toEqual({ ids: [] })
})
