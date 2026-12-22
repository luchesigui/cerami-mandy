import { NextRequest, NextResponse } from "next/server"

import { getSession } from "@lib/auth/session"
import {
  confirmPayment,
  expireIfOverdue,
  getOrder,
  hasOrderAccess,
  toPublicOrder,
  type Order,
} from "@lib/orders"

const UUID = /^[0-9a-f-]{36}$/

// The work after a payment runs on once the answer is sent.
export const maxDuration = 60

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const search = req.nextUrl.searchParams
  const notFound = NextResponse.json({ error: "Pedido não encontrado." }, { status: 404 })
  if (!UUID.test(id)) return notFound

  let order = await getOrder(`order.${id}`)
  if (!order) return notFound

  const session = await getSession()
  const isOwner = !!(
    session?.email &&
    order.customer?.email &&
    session.email.toLowerCase() === order.customer.email.toLowerCase()
  )
  if (!hasOrderAccess(order, search.get("t")) && !isOwner) return notFound

  // InfinitePay appends these to the redirect URL after a payment.
  const transactionNsu = search.get("transaction_nsu")
  const slug = search.get("slug")

  // A failure here must not hide an order that can still be read.
  const reload = async (current: Order, err: unknown) => {
    console.error(
      `[pedidos] ${current.number}: ${
        err instanceof Error ? `${err.name}: ${err.message}` : "unknown error"
      }`
    )
    return (await getOrder(current._id)) ?? current
  }

  if (transactionNsu && slug) {
    const receiptUrl = search.get("receipt_url")
    try {
      // The webhook may still confirm it if this does not.
      order = (
        await confirmPayment(order, {
          transactionNsu: transactionNsu.slice(0, 500),
          slug: slug.slice(0, 500),
          receiptUrl: /^https?:\/\//.test(receiptUrl ?? "")
            ? receiptUrl!
            : undefined,
        })
      ).order
    } catch (err) {
      order = await reload(order, err)
    }
  }

  try {
    order = await expireIfOverdue(order)
  } catch (err) {
    order = await reload(order, err)
  }
  return NextResponse.json(toPublicOrder(order))
}
