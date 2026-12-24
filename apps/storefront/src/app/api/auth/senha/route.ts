import { NextRequest, NextResponse } from "next/server"

import {
  getCustomerAuthByEmail,
  setCustomerPassword,
} from "@lib/auth/customer"
import { isValidPassword, verifyPassword } from "@lib/auth/password"
import { authUnavailableResponse, getSession } from "@lib/auth/session"
import { clientIp } from "@lib/client-ip"
import { rateLimitResponse } from "@lib/rate-limit"

const WINDOW_MS = 10 * 60 * 1000

export async function POST(req: NextRequest) {
  const unavailable = authUnavailableResponse()
  if (unavailable) return unavailable

  const session = await getSession()
  if (!session) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 })
  }

  try {
    const body = (await req.json().catch(() => null)) as {
      currentPassword?: unknown
      newPassword?: unknown
    } | null

    const newPassword = body?.newPassword
    const currentPassword =
      typeof body?.currentPassword === "string" ? body.currentPassword : ""

    if (typeof newPassword !== "string" || !isValidPassword(newPassword)) {
      return NextResponse.json(
        { error: "A nova senha deve ter de 8 a 128 caracteres." },
        { status: 400 }
      )
    }

    const limited = await rateLimitResponse(
      [`password:ip:${clientIp(req)}`, { windowMs: WINDOW_MS, max: 20 }],
      [`password:email:${session.email}`, { windowMs: WINDOW_MS, max: 10 }]
    )
    if (limited) return limited

    const customerAuth = await getCustomerAuthByEmail(session.email)
    if (!customerAuth) {
      return NextResponse.json({ error: "Cliente não encontrado." }, { status: 404 })
    }

    // If customer already has a password, verify current password
    if (customerAuth.passwordHash) {
      if (!currentPassword) {
        return NextResponse.json(
          { error: "Informe a sua senha atual." },
          { status: 400 }
        )
      }
      if (!(await verifyPassword(currentPassword, customerAuth.passwordHash))) {
        return NextResponse.json(
          { error: "Senha atual incorreta." },
          { status: 400 }
        )
      }
    }

    await setCustomerPassword(session.customerId, newPassword)

    return NextResponse.json({
      ok: true,
      message: customerAuth.passwordHash
        ? "Senha alterada com sucesso."
        : "Senha cadastrada com sucesso.",
    })
  } catch (err) {
    console.error(
      `[auth] senha route error (${
        err instanceof Error ? err.name : "unknown error"
      })`
    )
    return NextResponse.json(
      { error: "Não foi possível atualizar a senha agora." },
      { status: 500 }
    )
  }
}
