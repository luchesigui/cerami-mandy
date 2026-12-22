import { NextRequest, NextResponse } from "next/server"

import { getOrder } from "@lib/orders"
import {
  confirmReport,
  reportUnprocessable,
  storeReport,
} from "@lib/orders/payment"
import { safeEqual } from "@lib/safe-equal"

const UUID = /^[0-9a-f-]{36}$/

const text = (value: unknown) =>
  typeof value === "string" ? value.trim().slice(0, 500) : ""

const received = () => NextResponse.json({ received: true })

// The work after a payment runs on once the answer is sent.
export const maxDuration = 60

// InfinitePay does not sign webhooks: the URL carries our secret, and the payment is
// confirmed through payment_check before anything changes.
export async function POST(req: NextRequest) {
  const expected = process.env.INFINITEPAY_WEBHOOK_SECRET
  const secret = req.nextUrl.searchParams.get("secret")
  if (!expected || !secret || !safeEqual(secret, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = (await req.json().catch(() => null)) as Record<
    string,
    unknown
  > | null

  const orderNsu = text(body?.order_nsu)
  const transactionNsu = text(body?.transaction_nsu)
  const slug = text(body?.invoice_slug)
  const receipt = text(body?.receipt_url)
  const receiptUrl = /^https?:\/\//.test(receipt) ? receipt : undefined
  if (!orderNsu && !transactionNsu && !slug) {
    console.warn("[webhook] empty infinitepay event")
    return received()
  }

  // Any failure up to here or while storing answers 500, which is retried too.
  const orderId = UUID.test(orderNsu) ? `order.${orderNsu}` : undefined
  const order = orderId ? await getOrder(orderId) : null
  if (!order || !transactionNsu || !slug) {
    console.warn(
      `[webhook] ${order?.number ?? "unknown order"}: event cannot be confirmed`
    )
    await reportUnprocessable({
      order,
      orderNsu,
      orderId,
      transactionNsu,
      slug,
      receiptUrl,
    })
    return received()
  }

  const hint = { transactionNsu, slug, receiptUrl }
  const report = await storeReport(order, hint)
  if (report.status === "resolvido") return received()

  if (await confirmReport(order, report._id, hint)) return received()
  // 400 asks InfinitePay to retry later.
  return NextResponse.json({ error: "retry" }, { status: 400 })
}
