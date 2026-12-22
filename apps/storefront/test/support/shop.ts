// The shop around one order waiting for payment, driven through its real routes.
// The test file mocks "@/sanity/client" and "next/headers" (see mocks.ts) and
// calls openShop() in beforeEach.
import { NextRequest } from "next/server"
import { expect, vi } from "vitest"
import type { Mutation } from "@sanity/client"

import { createFakeFetch, type FetchCall } from "./fake-fetch"
import { createFakeSanity, type FakeDocInput } from "./fake-sanity"
import { FAKE_CUSTOMER, orderDoc, productDoc } from "./fixtures"
import { stubShopEnv } from "./mocks"

export const PAYMENT_CHECK =
  "https://api.checkout.infinitepay.io/payment_check"
export const RESEND = "https://api.resend.com/emails"
export const STORE_EMAIL = "loja@example.test"
const SECRET = "fake-webhook-secret"

export const ORDER_A = orderDoc()._id
export const ORDER_B = "order.00000000-0000-4000-8000-000000000002"

export const secondOrder = (overrides: Partial<FakeDocInput> = {}) =>
  orderDoc({
    _id: ORDER_B,
    number: "CM-1002",
    accessToken: "fake-access-token-b",
    ...overrides,
  })

export const items = (...pieces: string[]) =>
  pieces.map((id, index) => ({
    _key: `item000${index}`,
    _type: "orderItem",
    product: { _type: "reference", _ref: id, _weak: true },
    title: `Peça ${id}`,
    price: 25,
  }))

export const minutesFromNow = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString()

type Email = { to: string[]; subject: string; html: string }

export type Report = {
  order?: string
  nsu?: string
  slug?: string
}

export async function openShop(
  sanity: { client: unknown },
  docs: FakeDocInput[] = [productDoc(), orderDoc()]
) {
  vi.resetModules()
  stubShopEnv()
  vi.stubEnv("INFINITEPAY_WEBHOOK_SECRET", SECRET)
  vi.stubEnv("RESEND_API_KEY", "fake-resend-key")
  vi.stubEnv("STORE_NOTIFICATION_EMAIL", STORE_EMAIL)
  for (const method of ["error", "info", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
  const fake = createFakeSanity(docs)
  sanity.client = fake.client
  const net = createFakeFetch()
  const paid = { success: true, paid: true, amount: 2500, paid_amount: 2500 }
  net.on(PAYMENT_CHECK, () => paid)
  net.on(RESEND, () => ({ id: "fake" }))

  const orders = await import("@lib/orders")
  const webhookRoute = await import("@/app/api/webhooks/infinitepay/route")
  const orderRoute = await import("@/app/api/pedidos/[id]/route")

  const post = (body: unknown) =>
    webhookRoute.POST(
      new NextRequest(
        `https://shop.example.test/api/webhooks/infinitepay?secret=${SECRET}`,
        { method: "POST", body: JSON.stringify(body) }
      )
    )

  const webhook = ({
    order = ORDER_A,
    nsu = "txn-1",
    slug = "slug-1",
  }: Report = {}) =>
    post({
      order_nsu: order.replace(/^order\./, ""),
      transaction_nsu: nsu,
      invoice_slug: slug,
    })

  // The page the customer comes back to, with or without the payment in the URL.
  const returnPage = async (
    { order = ORDER_A, nsu, slug }: Report = { nsu: "txn-1", slug: "slug-1" }
  ) => {
    const id = order.replace(/^order\./, "")
    const url = new URL(`https://shop.example.test/api/pedidos/${id}`)
    url.searchParams.set("t", String(fake.docs.get(order)?.accessToken))
    if (nsu) url.searchParams.set("transaction_nsu", nsu)
    if (slug) url.searchParams.set("slug", slug)
    const res = await orderRoute.GET(new NextRequest(url), {
      params: Promise.resolve({ id }),
    })
    return { status: res.status, body: await res.json() }
  }

  const emails = () => net.callsTo(RESEND).map((call) => call.body as Email)

  return {
    fake,
    net,
    orders,
    post,
    webhook,
    returnPage,
    emails,
    alerts: () =>
      net
        .callsTo(RESEND)
        .filter((call) => (call.body as Email).subject.startsWith("⚠️")),
    confirmations: () =>
      emails().filter((email) => email.to.join() === FAKE_CUSTOMER.email),
    sales: () =>
      emails().filter((email) => email.subject.includes("Nova venda")),
    events: () => fake.docs.all("paymentEvent"),
    doc: (id: string) => fake.docs.get(id) ?? expect.fail(`no document ${id}`),
  }
}

export type Shop = Awaited<ReturnType<typeof openShop>>

export const idempotencyKey = (call: FetchCall) =>
  call.headers["idempotency-key"]

const patchOf = (mutation: Mutation) =>
  "patch" in mutation && "id" in mutation.patch
    ? (mutation.patch as { id: string; set?: Record<string, unknown> })
    : null

export const patches = (mutations: Mutation[], id: string) =>
  mutations.some((mutation) => patchOf(mutation)?.id === id)

export const patchesAnOrder = (mutations: Mutation[]) =>
  mutations.some((mutation) => patchOf(mutation)?.id.startsWith("order."))

// The write of a decision: createIfNotExists, which only stores a report, is not.
export const decides = (mutations: Mutation[]) =>
  mutations.some((mutation) => "create" in mutation || patchOf(mutation))

export const sets = (mutations: Mutation[], field: string) =>
  mutations.some((mutation) => field in (patchOf(mutation)?.set ?? {}))

// Holds the first writes that match until there are `count` of them, so that
// they all decided on the same state.
export function together(
  shop: Shop,
  matches: (mutations: Mutation[]) => boolean,
  count = 2
) {
  let arrived = 0
  let release = () => {}
  const all = new Promise<void>((resolve) => (release = resolve))
  shop.fake.beforeCommit = (mutations) => {
    if (arrived >= count || !matches(mutations)) return
    if (++arrived === count) release()
    return all
  }
}

// Runs another operation just before the first write that matches.
export function justBefore(
  shop: Shop,
  matches: (mutations: Mutation[]) => boolean,
  operation: () => Promise<unknown>
) {
  let done = false
  shop.fake.beforeCommit = async (mutations) => {
    if (done || !matches(mutations)) return
    done = true
    await operation()
  }
}

// A promise that never settles, as for a process that stopped there.
export function stopper() {
  let reached = false
  return {
    stop: () => {
      reached = true
      return new Promise<never>(() => {})
    },
    reached: () => vi.waitFor(() => expect(reached).toBe(true)),
  }
}
