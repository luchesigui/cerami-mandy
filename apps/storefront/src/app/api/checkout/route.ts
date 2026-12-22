import { NextRequest, NextResponse } from "next/server"

import { createOrder, OrderError, parseCheckoutInput } from "@lib/orders"
import { clientIp } from "@lib/client-ip"
import { rateLimitResponse } from "@lib/rate-limit"

const WINDOW_MS = 10 * 60 * 1000

// Room for a slow shipping quote and then a slow payment link.
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null)

  try {
    const input = parseCheckoutInput(body)
    const limited = await rateLimitResponse(
      [`checkout:ip:${clientIp(req)}`, { windowMs: WINDOW_MS, max: 15 }],
      [
        `checkout:email:${input.customer.email}`,
        { windowMs: WINDOW_MS, max: 8 },
      ]
    )
    if (limited) return limited

    const { orderId, accessToken, expiresAt } = await createOrder(input)
    return NextResponse.json({
      orderId: orderId.replace(/^order\./, ""),
      accessToken,
      expiresAt,
    })
  } catch (err) {
    if (err instanceof OrderError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    console.error("[checkout]", err)
    return NextResponse.json(
      { error: "Não foi possível finalizar o pedido. Tente novamente." },
      { status: 500 }
    )
  }
}
