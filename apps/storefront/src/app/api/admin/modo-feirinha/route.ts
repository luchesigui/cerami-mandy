import { NextResponse } from "next/server"

import { safeEqual } from "@lib/safe-equal"
import { endFairMode, getFairStatus, setFairMode } from "@lib/fair-mode"

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  const secret = process.env.FAIR_MODE_SECRET
  if (!secret)
    return NextResponse.json(
      { error: "Serviço indisponível." },
      { status: 503 },
    )
  if (
    !safeEqual(
      request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "",
      secret,
    )
  )
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 })
  let body: { action?: string; soldProductIds?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 })
  }
  try {
    if (body.action === "status")
      return NextResponse.json(await getFairStatus())
    if (body.action === "on") {
      await setFairMode(true)
      return NextResponse.json({ active: true })
    }
    if (body.action === "off") {
      if (
        body.soldProductIds !== undefined &&
        (!Array.isArray(body.soldProductIds) ||
          body.soldProductIds.some((id) => typeof id !== "string"))
      )
        return NextResponse.json(
          { error: "Lista de peças inválida." },
          { status: 400 },
        )
      return NextResponse.json(
        await endFairMode(body.soldProductIds as string[] | undefined),
      )
    }
    return NextResponse.json({ error: "Ação inválida." }, { status: 400 })
  } catch {
    return NextResponse.json(
      { error: "Não foi possível atualizar o modo feirinha." },
      { status: 500 },
    )
  }
}
