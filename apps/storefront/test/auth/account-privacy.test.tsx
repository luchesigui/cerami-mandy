// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import AccountPage from "@/app/(main)/conta/page"
import { AuthProvider } from "@modules/auth/auth-context"
import { FAKE_CUSTOMER } from "../support/fixtures"

const router = { replace: vi.fn() }
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/conta",
}))

const first = FAKE_CUSTOMER
const second = { ...first, name: "Outra Pessoa", email: "second@example.test" }
let session: typeof first | null
let root: Root

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  router.replace.mockClear()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  session = first
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/sessao") return Response.json({ authenticated: !!session, customer: session })
    if (url === "/api/conta" && session) return Response.json({ customer: session, orders: [] })
    return Response.json({}, { status: 401 })
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
})

const open = () => act(async () => root.render(<AuthProvider><AccountPage /></AuthProvider>))
const switched = () => act(async () => {
  window.dispatchEvent(new StorageEvent("storage", { key: "cerami-checkout-reset", newValue: "other-tab" }))
})

it("discards the open profile and its editable fields on logout in another tab", async () => {
  await open()
  expect(document.body.textContent).toContain(first.email)
  const profile = Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "Meus Dados")!
  await act(async () => profile.click())
  expect(document.querySelector("input")).not.toBeNull()

  session = null
  await switched()
  expect(document.body.textContent).not.toContain(first.email)
  expect(document.querySelector("input")).toBeNull()
  expect(router.replace).toHaveBeenCalledWith("/entrar?redirect=/conta")
})

it("never reinstates a delayed first profile after this tab switches customers", async () => {
  const request = fetch
  let resolve!: (response: Response) => void
  const paused = new Promise<Response>((done) => { resolve = done })
  vi.stubGlobal("fetch", (url: string) => url === "/api/conta" && session === first ? paused : request(url))
  await open()
  session = second
  await switched()
  await act(async () => resolve(Response.json({ customer: first })))
  expect(document.body.textContent).not.toContain(first.email)
  expect(document.body.textContent).toContain(second.email)
  expect(router.replace).not.toHaveBeenCalled()
})

it("hides the previous profile during a slow history restore without redirecting a valid customer", async () => {
  await open()
  const request = fetch
  let resolve!: (response: Response) => void
  const paused = new Promise<Response>((done) => { resolve = done })
  vi.stubGlobal("fetch", (url: string) => url === "/api/auth/sessao" ? paused : request(url))
  await act(async () => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))
  })
  expect(document.body.textContent).not.toContain(first.email)
  expect(router.replace).not.toHaveBeenCalled()
  await act(async () => resolve(Response.json({ authenticated: true, customer: first })))
  expect(document.body.textContent).toContain(first.email)
  expect(router.replace).not.toHaveBeenCalled()
})

it("keeps account edits when a different tab confirms payment for the same customer", async () => {
  await open()
  const profile = Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "Meus Dados")!
  await act(async () => profile.click())
  const input = document.querySelector("input")!
  expect(input).not.toBeNull()
  await act(async () => {
    window.dispatchEvent(new StorageEvent("storage", { key: "cerami-checkout-reset", newValue: "paid:mock" }))
  })
  expect(document.querySelector("input")).toBe(input)
  expect(router.replace).not.toHaveBeenCalled()
})
