import { NextResponse } from "next/server"
import { isValidEmail } from "@lib/br-documents"
import { clientIp } from "@lib/client-ip"
import { rateLimitResponse } from "@lib/rate-limit"
import { createFairInterest } from "@lib/fair-mode"

export async function POST(request: Request) {
  let body: { productId?: unknown; email?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Dados inválidos." }, { status: 400 })
  }
  const productId = typeof body?.productId === "string" ? body.productId : ""
  const email = typeof body?.email === "string" ? body.email.trim() : ""
  if (!productId || !isValidEmail(email))
    return NextResponse.json(
      { error: "Informe um e-mail válido." },
      { status: 400 },
    )
  // Generous: at the fair many visitors share the same connection.
  const windowMs = 10 * 60 * 1000
  const limited = await rateLimitResponse(
    [`fair-interest:ip:${clientIp(request)}`, { windowMs, max: 30 }],
    [`fair-interest:email:${email.toLowerCase()}`, { windowMs, max: 10 }],
  )
  if (limited) return limited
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
    if (result === "closed")
      return NextResponse.json(
        { error: "A feirinha terminou. Recarregue a página para comprar." },
        { status: 409 },
      )
    if (result === "duplicate")
      return NextResponse.json(
        { error: "Você já demonstrou interesse nesta peça." },
        { status: 409 },
      )
    return NextResponse.json({ ok: true })
  } catch {
    console.error("[fair-mode] interest signup failed")
    return NextResponse.json(
      { error: "Não foi possível registrar seu interesse." },
      { status: 500 },
    )
  }
}
