import { NextRequest, NextResponse } from "next/server"

import { getSession } from "@lib/auth/session"
import { getFairMode } from "@lib/fair-mode"
import { canAccessOrder, canPay, getOrder, hasOrderAccess } from "@lib/orders"

const UUID = /^[0-9a-f-]{36}$/

// The InfinitePay link never expires, so customers only reach it through here,
// and only while the reservation is valid.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const token = req.nextUrl.searchParams.get("t")
  const back = req.nextUrl.searchParams.get("back") ?? ""
  const order = UUID.test(id) ? await getOrder(`order.${id}`) : null

  if (!order || !canAccessOrder(order, token, await getSession())) {
    return NextResponse.json(
      { error: "Pedido não encontrado." },
      { status: 404 }
    )
  }

  if (canPay(order) && order.payment?.checkoutUrl) {
    try {
      if (!(await getFairMode()))
        return NextResponse.redirect(order.payment.checkoutUrl, 303)
    } catch {
      console.error("[orders] unable to check fair status before payment")
      return NextResponse.json(
        { error: "Não foi possível iniciar o pagamento." },
        { status: 503 }
      )
    }
  }

  // The order page explains expiry, payment or a pause during a fair.
  const orderPage = /^\/pedido\/[0-9a-f-]{36}$/.test(back)
    ? back
    : `/pedido/${id}`
  const target = new URL(orderPage, req.nextUrl.origin)
  // A token that does not open the order is not passed on.
  if (token && hasOrderAccess(order, token)) target.searchParams.set("t", token)
  return NextResponse.redirect(target, 303)
}
