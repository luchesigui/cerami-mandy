import { NextResponse } from "next/server"
import { isValidEmail } from "@lib/br-documents"
import { isRateLimited } from "@lib/rate-limit"
import { createFairInterest } from "@lib/fair-mode"

export async function POST(request: Request) {
  let body: { productId?: unknown; email?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Dados inválidos." }, { status: 400 })
  }
  const productId = typeof body.productId === "string" ? body.productId : ""
  const email = typeof body.email === "string" ? body.email.trim() : ""
  if (!productId || !isValidEmail(email))
    return NextResponse.json(
      { error: "Informe um e-mail válido." },
      { status: 400 },
    )
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"
  if (
    isRateLimited(`fair-interest:${ip}`, { windowMs: 10 * 60 * 1000, max: 5 })
  )
    return NextResponse.json(
      { error: "Muitas tentativas. Tente novamente mais tarde." },
      { status: 429 },
    )
  try {
    const result = await createFairInterest(productId, email)
    if (result === "missing")
      return NextResponse.json(
        { error: "Peça não encontrada." },
        { status: 404 },
      )
    if (result === "unavailable")
      return NextResponse.json(
        { error: "Esta peça não está mais disponível." },
        { status: 409 },
      )
    if (result === "duplicate")
      return NextResponse.json(
        { error: "Você já demonstrou interesse nesta peça." },
        { status: 409 },
      )
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json(
      { error: "Não foi possível registrar seu interesse." },
      { status: 500 },
    )
  }
}
