import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { LOCAL_PICKUP_OPTION, type ShippingOption } from "@lib/shipping/types"
import { AuthProvider, useAuth } from "@modules/auth/auth-context"
import type { BagProduct } from "@modules/bag/actions"
import AddToBagButton from "@modules/bag/components/add-to-bag-button"
import BagItems from "@modules/bag/components/bag-items"
import PendingOrders from "@modules/bag/components/pending-orders"
import {
  PENDING_STORAGE_KEY,
  splitBag,
  type PendingOrder,
} from "@modules/bag/pending-order"
import BagTemplate from "@modules/bag/templates/bag-template"
import CheckoutTemplate from "@modules/bag/templates/checkout-template"
import { summarizeBag } from "@modules/bag/use-bag-products"
import ResumePaymentLink from "@modules/orders/components/resume-payment-link"

const state = vi.hoisted(() => ({
  ids: [] as string[],
  pending: [] as PendingOrder[],
  products: [] as BagProduct[],
  shipping: null as ShippingOption | null,
  hydrated: true,
}))

vi.mock("@modules/bag/bag-context", () => ({
  useBag: () => ({
    ids: state.ids,
    buyIds: splitBag(state.ids, state.pending).buyIds,
    pending: state.pending,
    hydrated: state.hydrated,
    count: state.ids.length,
    cep: "",
    shipping: state.shipping,
    has: (id: string) => state.ids.includes(id),
  }),
}))
vi.mock("@modules/bag/use-bag-products", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@modules/bag/use-bag-products")>()
  return {
    ...actual,
    useBagProducts: () => ({
      ...actual.summarizeBag(
        state.ids,
        splitBag(state.ids, state.pending).buyIds,
        state.products,
        false
      ),
      loading: false,
    }),
  }
})
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  usePathname: () => "/",
}))

const NOW = Date.parse("2026-03-10T15:00:00Z")
const ORDER_ID = "00000000-0000-4000-8000-000000000001"
const PAY = `/api/pedidos/${ORDER_ID}/pagar?t=fake-access-token-1&amp;back=%2Fpedido%2F${ORDER_ID}`
const pending: PendingOrder = {
  orderId: ORDER_ID,
  accessToken: "fake-access-token-1",
  expiresAt: new Date(NOW + 29 * 60_000 + 5_000).toISOString(),
  productIds: ["mine"],
}

const product = (id: string, extra: Partial<BagProduct> = {}): BagProduct => ({
  id,
  title: `Caneca ${id}`,
  slug: null,
  price: 100,
  imageUrl: null,
  imageAlt: "",
  available: true,
  reserved: false,
  ...extra,
})
const mine = product("mine", { available: false, reserved: true })

const set = (
  products: BagProduct[],
  orders: PendingOrder[] = [pending],
  hydrated = true
) => {
  state.products = products
  state.ids = products.map((p) => p.id)
  state.pending = orders
  state.hydrated = hydrated
}

beforeEach(() => {
  state.shipping = null
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => void vi.useRealTimers())

const views = {
  bag: () => renderToStaticMarkup(<BagTemplate />),
  checkout: () => renderToStaticMarkup(<CheckoutTemplate />),
}

it("links back to the piece and enables checkout after choosing pickup", () => {
  set([product("blue", { slug: "caneca-azul" })], [])
  const bag = views.bag()
  expect(bag).toContain('href="/produtos/caneca-azul"')
  expect(bag).not.toContain('href="/finalizar"')

  state.shipping = LOCAL_PICKUP_OPTION
  expect(views.bag()).toContain('href="/finalizar"')
})

describe("pending order block", () => {
  it("shows the time left and both links, without announcing each second", () => {
    set([])
    const html = renderToStaticMarkup(<PendingOrders />)
    expect(html).toMatch(/<span aria-hidden="true"[^>]*> (<!-- -->)?Faltam /)
    expect(html).toContain("29:05")
    expect(html).toContain("Pague até as")
    expect(html).toContain(`href="${PAY}"`)
    expect(html).toContain(`href="/pedido/${ORDER_ID}?t=fake-access-token-1"`)
    expect(html).not.toContain("aria-live")
    expect(html).not.toContain('role="timer"')
  })

  it("renders nothing without a pending order or before the bag is read", () => {
    set([], [])
    expect(renderToStaticMarkup(<PendingOrders />)).toBe("")
    set([], [pending], false)
    expect(renderToStaticMarkup(<PendingOrders />)).toBe("")
  })

  it.each(["bag", "checkout"] as const)(
    "appears on the %s with an empty bag",
    (view) => {
      set([])
      const html = views[view]()
      expect(html).toContain("Sua sacola está vazia")
      expect(html).toContain('href="/"')
      expect(html).toContain("Continuar pagamento")
    }
  )
})

describe("bag with pending pieces", () => {
  it("marks them as reserved for the customer", () => {
    set([mine])
    const html = renderToStaticMarkup(<BagItems items={[mine]} missing={[]} />)
    expect(html).toContain("Reservada para você")
    expect(html).not.toContain("outra pessoa")
  })

  it("still says when the piece was sold meanwhile", () => {
    const sold = product("mine", { available: false })
    set([sold])
    const html = renderToStaticMarkup(<BagItems items={[sold]} missing={[]} />)
    expect(html).toContain("Esta peça já foi vendida")
  })

  it("offers to continue the payment instead of a second checkout", () => {
    set([mine])
    const html = views.bag()
    expect(html).not.toContain("Finalizar compra")
    expect(html).not.toContain("Opções de entrega")
    // The block and the summary column.
    expect(html.split(`href="${PAY}"`)).toHaveLength(3)
    expect(html.split(`href="/pedido/${ORDER_ID}?t=fake-access-token-1"`)).toHaveLength(3)
  })

  it("replaces the checkout form", () => {
    set([mine])
    const html = views.checkout()
    expect(html).toContain("já estão reservadas para você")
    expect(html).toContain('href="/sacola"')
    expect(html).not.toContain("Reservar e pagar")
  })

  it("leaves them out of the purchase of the other pieces", () => {
    set([mine, product("other", { price: 70 })])
    const bag = views.bag()
    expect(bag).toContain("Finalizar compra")
    expect(bag).toContain("ficam fora desta compra")
    expect(bag).not.toContain("Remova as peças indisponíveis")

    const checkout = views.checkout()
    expect(checkout).toContain('href="/sacola"')
    expect(checkout).toContain("Caneca other")
    expect(checkout).not.toContain("Caneca mine")
    expect(checkout).toContain("Reservar e pagar")
    expect(checkout).not.toContain("Remova as peças indisponíveis")
  })
})

describe("totals of a mixed bag", () => {
  it("count only the pieces still to be bought", () => {
    const products = [mine, product("other", { price: 70 })]
    expect(
      summarizeBag(["mine", "other", "deleted"], ["other"], products, false)
    ).toMatchObject({
      buyItems: [{ id: "other" }],
      buyMissing: [],
      missing: ["deleted"],
      subtotal: 70,
      hasUnavailable: false,
    })
  })
})

describe("product page button", () => {
  const button = (soldOut = false) =>
    renderToStaticMarkup(
      <AddToBagButton productId="mine" soldOut={soldOut} reserved />
    )

  it("offers the payment for the customer's own reservation", () => {
    set([mine])
    expect(button()).toContain("Reservada para você")
    expect(button()).toContain(`href="${PAY}"`)
    expect(button()).not.toContain("Alguém")
  })

  it("keeps the other states", () => {
    set([], [])
    expect(button()).toContain("Alguém está finalizando")
    set([mine])
    expect(button(true)).toContain("Vendida")
  })
})

describe("account page link", () => {
  const link = (status: string, minutes: number | null) =>
    renderToStaticMarkup(
      <ResumePaymentLink
        orderId={ORDER_ID}
        status={status}
        expiresAt={
          minutes === null
            ? null
            : new Date(NOW + minutes * 60_000).toISOString()
        }
      />
    )

  it("is offered without a token while the order can be paid", () => {
    expect(link("aguardando_pagamento", 5)).toContain(
      `href="/api/pedidos/${ORDER_ID}/pagar?back=%2Fpedido%2F${ORDER_ID}"`
    )
  })

  it.each([
    ["aguardando_pagamento", -1],
    ["aguardando_pagamento", null],
    ["pago", 5],
  ] as const)("is absent for %s ending in %s minutes", (status, minutes) => {
    expect(link(status, minutes)).toBe("")
  })
})

describe("logout", () => {
  it("removes the pending orders from the browser", async () => {
    const data = new Map([[PENDING_STORAGE_KEY, JSON.stringify([pending])]])
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        localStorage: {
          getItem: (key: string) => data.get(key) ?? null,
          setItem: (key: string, value: string) => void data.set(key, value),
          removeItem: (key: string) => void data.delete(key),
        },
      })
    )
    vi.stubGlobal("fetch", async () => new Response("{}"))
    let logout: () => Promise<void> = async () => {}
    const Capture = () => {
      logout = useAuth().logout
      return null
    }
    renderToStaticMarkup(
      <AuthProvider>
        <Capture />
      </AuthProvider>
    )
    // The navigation that follows is not available in a server render.
    await logout().catch(() => undefined)
    expect(data.has(PENDING_STORAGE_KEY)).toBe(false)
  })
})
