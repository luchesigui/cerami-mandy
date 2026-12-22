// Orders still waiting for payment, remembered so the customer can get back to
// them. Only what is needed for that is stored: no personal data.

export type PendingOrder = {
  orderId: string
  accessToken: string
  // In this browser's clock, see localExpiry.
  expiresAt: string
  productIds: string[]
}

export type OrderCheck =
  | { kind: "waiting"; expiresAt: string | null }
  | { kind: "paid" }
  | { kind: "gone" }
  | { kind: "unknown" }

export type PendingStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

export const PENDING_STORAGE_KEY = "cerami-pending-orders"
export const PENDING_EVENT = "cm:pending-orders-change"

const RESERVATION_MS = 30 * 60 * 1000
// Nothing further ahead than this can be a real reservation.
const MAX_AHEAD_MS = RESERVATION_MS + 5 * 60 * 1000
const MAX_ORDERS = 5
const MAX_ITEMS = 20

const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/
const PRODUCT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const PAID = ["pago", "pago_conflito", "enviado", "entregue"]

const matches = (pattern: RegExp, value: unknown): value is string =>
  typeof value === "string" && pattern.test(value)

const toPendingOrder = (value: unknown, now: number): PendingOrder | null => {
  if (!value || typeof value !== "object") return null
  const { orderId, accessToken, expiresAt, productIds } = value as Record<
    string,
    unknown
  >
  if (!matches(ORDER_ID, orderId) || !matches(TOKEN, accessToken)) return null
  if (typeof expiresAt !== "string") return null
  const ahead = Date.parse(expiresAt) - now
  if (!(ahead > 0 && ahead <= MAX_AHEAD_MS)) return null
  if (
    !Array.isArray(productIds) ||
    !productIds.length ||
    productIds.length > MAX_ITEMS ||
    !productIds.every((id) => matches(PRODUCT_ID, id))
  ) {
    return null
  }
  return { orderId, accessToken, expiresAt, productIds: [...productIds] }
}

export const browserStorage = (): PendingStorage | null => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

// Expired and malformed entries are left out.
export function readPendingOrders(
  storage: PendingStorage | null,
  now: number
): PendingOrder[] {
  try {
    const parsed: unknown = JSON.parse(
      storage?.getItem(PENDING_STORAGE_KEY) ?? "[]"
    )
    if (!Array.isArray(parsed)) return []
    return parsed
      .flatMap((value) => toPendingOrder(value, now) ?? [])
      .slice(-MAX_ORDERS)
  } catch {
    return []
  }
}

const write = (storage: PendingStorage | null, orders: PendingOrder[]) => {
  try {
    if (orders.length) {
      storage?.setItem(PENDING_STORAGE_KEY, JSON.stringify(orders))
    } else {
      storage?.removeItem(PENDING_STORAGE_KEY)
    }
  } catch {
    // Storage unavailable; the order can still be reached from the e-mail or account.
  }
}

const holdsDroppedEntries = (storage: PendingStorage | null, kept: number) => {
  try {
    const raw = storage?.getItem(PENDING_STORAGE_KEY)
    if (raw == null) return false
    const parsed: unknown = JSON.parse(raw)
    return !Array.isArray(parsed) || parsed.length !== kept
  } catch {
    return true
  }
}

// Every change reads the storage again, since another tab may have written to it.
export function savePendingOrder(
  storage: PendingStorage | null,
  order: PendingOrder,
  now: number
) {
  // A piece is reserved by one order only, so older ones holding it are over.
  const others = readPendingOrders(storage, now).filter(
    (other) =>
      other.orderId !== order.orderId &&
      !other.productIds.some((id) => order.productIds.includes(id))
  )
  const valid = toPendingOrder(order, now)
  const orders = valid ? [...others, valid].slice(-MAX_ORDERS) : others
  write(storage, orders)
  return orders
}

export function forgetPendingOrder(
  storage: PendingStorage | null,
  orderId: string,
  now: number
) {
  const stored = readPendingOrders(storage, now)
  const orders = stored.filter((order) => order.orderId !== orderId)
  write(storage, orders)
  return { orders }
}

export function setPendingExpiry(
  storage: PendingStorage | null,
  orderId: string,
  expiresAt: string,
  now: number
) {
  const orders = readPendingOrders(storage, now).map((order) =>
    order.orderId === orderId
      ? toPendingOrder({ ...order, expiresAt }, now) ?? order
      : order
  )
  write(storage, orders)
  return orders
}

// Used on logout: the access tokens open the orders.
export function clearPendingOrders(
  storage: PendingStorage | null = browserStorage(),
  target: EventTarget | undefined = typeof window === "undefined"
    ? undefined
    : window
) {
  write(storage, [])
  target?.dispatchEvent(new Event(PENDING_EVENT))
}

// The server says when the reservation ends; this browser's clock may be hours
// off, so only the time left is taken from it.
export function localExpiry({
  expiresAt,
  serverDate,
  now,
}: {
  expiresAt?: unknown
  serverDate?: string | null
  now: number
}) {
  const end = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN
  const serverNow = serverDate ? Date.parse(serverDate) : NaN
  const left = end - (Number.isNaN(serverNow) ? now : serverNow)
  return new Date(
    now + (left > 0 && left <= MAX_AHEAD_MS ? left : RESERVATION_MS)
  ).toISOString()
}

export const findPendingOrder = (orders: PendingOrder[], productId: string) =>
  orders.find((order) => order.productIds.includes(productId))

// Separates the pieces already in a pending order from those still to be bought.
export function splitBag(ids: string[], orders: PendingOrder[]) {
  return {
    pendingIds: ids.filter((id) => findPendingOrder(orders, id)),
    buyIds: ids.filter((id) => !findPendingOrder(orders, id)),
  }
}

export const payPath = ({ orderId, accessToken }: PendingOrder) =>
  `/api/pedidos/${orderId}/pagar?t=${encodeURIComponent(
    accessToken
  )}&back=${encodeURIComponent(`/pedido/${orderId}`)}`

export const orderPath = ({ orderId, accessToken }: PendingOrder) =>
  `/pedido/${orderId}?t=${encodeURIComponent(accessToken)}`

export async function checkPendingOrder(
  { orderId, accessToken }: PendingOrder,
  now: () => number = Date.now
): Promise<OrderCheck> {
  try {
    const res = await fetch(
      `/api/pedidos/${orderId}?t=${encodeURIComponent(accessToken)}`,
      { cache: "no-store" }
    )
    if (res.status === 404) return { kind: "gone" }
    if (!res.ok) return { kind: "unknown" }
    const order = (await res.json()) as {
      status?: unknown
      expiresAt?: unknown
    } | null
    if (typeof order?.status !== "string") return { kind: "unknown" }
    if (PAID.includes(order.status)) return { kind: "paid" }
    if (order.status !== "aguardando_pagamento") return { kind: "gone" }
    return {
      kind: "waiting",
      expiresAt:
        typeof order.expiresAt === "string"
          ? localExpiry({
              expiresAt: order.expiresAt,
              serverDate: res.headers.get("date"),
              now: now(),
            })
          : null,
    }
  } catch {
    return { kind: "unknown" }
  }
}

export type OrderStep =
  | { kind: "wait" }
  // The order no longer waits for payment; the bag stays as it is.
  | { kind: "forget" }
  | { kind: "remove"; productIds: string[] }
  | { kind: "clear" }

// Decides what an order page does to the bag. It remembers the order's pieces,
// since the entry is forgotten or expires before a late payment is confirmed.
export function followOrder(
  orderId: string,
  storage: () => PendingStorage | null
) {
  let productIds: string[] | undefined
  return (
    status: string | null | undefined,
    returning: boolean
  ): OrderStep => {
    productIds =
      readPendingOrders(storage(), Date.now()).find(
        (order) => order.orderId === orderId
      )?.productIds ?? productIds
    if (!status || status === "aguardando_pagamento") return { kind: "wait" }
    if (!PAID.includes(status)) return { kind: "forget" }
    if (productIds) return { kind: "remove", productIds }
    // Just paid, but the entry is already gone.
    return returning ? { kind: "clear" } : { kind: "forget" }
  }
}

// Reports the pending orders now and whenever they may have changed: another
// tab, a logout, a page restored from history or a reservation running out.
export function watchPendingOrders({
  storage,
  target,
  onChange,
}: {
  storage: PendingStorage | null
  target: EventTarget
  onChange: (orders: PendingOrder[]) => void
}) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    if (timer) clearTimeout(timer)
    const now = Date.now()
    const orders = readPendingOrders(storage, now)
    // Dead entries still carry a token. Writing only when the list shrinks
    // keeps tabs from answering each other's storage events forever.
    if (holdsDroppedEntries(storage, orders.length)) write(storage, orders)
    onChange(orders)
    if (!orders.length) return
    const next = Math.min(...orders.map((o) => Date.parse(o.expiresAt)))
    timer = setTimeout(check, next - now)
  }
  // visibilitychange reaches the window too; background tabs delay timers.
  const events = ["storage", "pageshow", "visibilitychange", PENDING_EVENT]
  events.forEach((name) => target.addEventListener(name, check))
  check()

  return () => {
    if (timer) clearTimeout(timer)
    events.forEach((name) => target.removeEventListener(name, check))
  }
}
