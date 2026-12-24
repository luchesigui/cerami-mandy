import { NextResponse } from "next/server"

import { safeEqual } from "@lib/safe-equal"
import {
  endFairMode,
  getFairStatus,
  parseSales,
  startFairMode,
} from "@lib/fair-mode"
import { isConflict } from "@lib/orders/store"

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  const secret = process.env.FAIR_MODE_SECRET
  if (!secret)
    return NextResponse.json(
      { error: "Serviço indisponível." },
      { status: 503 }
    )
  if (
    !safeEqual(
      request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "",
      secret
    )
  )
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 })
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 })
  }
  try {
    if (body.action === "status")
      return NextResponse.json(await getFairStatus())
    if (body.action === "on") return NextResponse.json(await startFairMode())
    if (body.action === "off") {
      const sales = parseSales(body)
      if (!sales) {
        return NextResponse.json(
          { error: "Lista de peças inválida." },
          { status: 400 }
        )
      }
      const result = await endFairMode(sales, body.fairId)
      return NextResponse.json(result, {
        status: "error" in result ? 409 : 200,
      })
    }
    return NextResponse.json({ error: "Ação inválida." }, { status: 400 })
  } catch (error) {
    if (isConflict(error)) {
      return NextResponse.json(
        {
          error:
            "O estoque ou a feirinha mudou. Consulte o status antes de tentar de novo.",
        },
        { status: 409 }
      )
    }
    console.error("[fair-mode] admin operation failed")
    return NextResponse.json(
      { error: "Não foi possível atualizar o modo feirinha." },
      { status: 500 }
    )
  }
}
