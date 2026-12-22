import { NextRequest, NextResponse } from "next/server"

import {
  generateShipmentForOrder,
  getOrder,
  hasFinishedLabel,
} from "@lib/orders"
import { safeEqual } from "@lib/safe-equal"
import { ORDER_BY_NUMBER_QUERY } from "@/sanity/queries"
import { writeClient } from "@/sanity/write-client"

const UUID = /^[0-9a-f-]{36}$/

const fail = (error: string, status: number) =>
  NextResponse.json({ error }, { status })

// The work after a payment runs on once the answer is sent.
export const maxDuration = 60

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const secret = process.env.LABEL_ADMIN_SECRET?.trim()
  if (!secret) return fail("Serviço indisponível.", 503)
  const sent =
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? ""
  if (!safeEqual(sent, secret)) return fail("Não autorizado.", 401)

  const { id } = await params

  try {
    const order = UUID.test(id)
      ? await getOrder(`order.${id}`)
      : id.startsWith("CM-")
        ? await writeClient.fetch(ORDER_BY_NUMBER_QUERY, { number: id })
        : null

    if (!order) return fail("Pedido não encontrado.", 404)
    if (order.status !== "pago") {
      return fail("O pedido não está com o status pago.", 409)
    }
    if (hasFinishedLabel(order)) {
      return fail("Este pedido já tem etiqueta.", 409)
    }

    const result = await generateShipmentForOrder(order)
    if (!result) return fail("Não foi possível gerar a etiqueta.", 502)

    return NextResponse.json({ ok: true, result })
  } catch (err) {
    console.error("[api/etiqueta] failed to generate shipment:", err)
    return fail("Falha ao gerar etiqueta.", 500)
  }
}
