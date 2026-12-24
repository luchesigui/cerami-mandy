// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import AccountPage from "@/app/(main)/conta/page"
import { BagProvider } from "@modules/bag/bag-context"
import OrderTemplate from "@modules/orders/templates/order-template"
import { FAKE_CUSTOMER } from "../support/fixtures"

vi.mock("next/navigation", () => {
  const router = { replace: vi.fn() }
  return {
    useRouter: () => router,
    useSearchParams: () => new URLSearchParams(),
  }
})
vi.mock("@modules/auth/auth-context", () => ({
  useAuth: () => ({ loaded: true, authenticated: true, customer: FAKE_CUSTOMER }),
}))

const order = { id: "order-1", number: "CM-1001", items: [], status: "pago" }
let root: Root

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
})

const destination = (label: string) =>
  Array.from(document.links)
    .find((link) => link.textContent?.includes(label))
    ?.getAttribute("href")

async function account(orders: (typeof order)[]) {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url !== "/api/conta") throw new Error(`Unexpected request: ${url}`)
    return Response.json({ customer: FAKE_CUSTOMER, orders })
  })
  await act(async () => root.render(<AccountPage />))
}

it("links an empty account to the storefront", async () => {
  await account([])
  expect(destination("Conhecer as peças")).toBe("/")
})

it("links to the customer's order by its public id without a token", async () => {
  await account([order])
  expect(destination("Ver detalhes do pedido")).toBe("/pedido/order-1")
})

it.each(["expirado", "cancelado"])(
  "links a %s order back to the bag",
  async (status) => {
    vi.stubGlobal("fetch", async () => Response.json({ ...order, status }))
    await act(async () => {
      root.render(
        <BagProvider>
          <OrderTemplate orderId={order.id} token="" />
        </BagProvider>
      )
    })
    expect(destination("Voltar para a sacola")).toBe("/sacola")
    expect(destination("Ir para pagamento")).toBeUndefined()
  }
)

it.each([true, false, null])(
  "explains the reservation and gates the payment button with fair mode %s",
  async (fairMode) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        ...order,
        status: "aguardando_pagamento",
        fairMode,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
    )
    await act(async () => {
      root.render(
        <BagProvider>
          <OrderTemplate orderId={order.id} token="test" />
        </BagProvider>
      )
    })
    if (fairMode === null) {
      expect(destination("Ir para pagamento")).toBeUndefined()
      expect(document.body.textContent).toContain("temporariamente indisponível")
      expect(document.body.textContent).not.toContain("feirinha")
      expect(document.body.textContent).toContain(order.number)
    } else if (fairMode) {
      expect(destination("Ir para pagamento")).toBeUndefined()
      expect(document.body.textContent).toContain("pausados durante a feirinha")
    } else {
      expect(destination("Ir para pagamento")).toContain(
        "/api/pedidos/order-1/pagar"
      )
    }
  }
)
