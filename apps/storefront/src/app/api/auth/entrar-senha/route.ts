import { NextRequest, NextResponse } from "next/server"

import { isValidEmail } from "@lib/br-documents"
import { verifyCustomerCredentials } from "@lib/auth/customer"
import { MAX_LOGIN_PASSWORD_LENGTH } from "@lib/auth/password"
import { authUnavailableResponse, setSessionCookie } from "@lib/auth/session"
import { clientIp } from "@lib/client-ip"
import { rateLimitResponse } from "@lib/rate-limit"

const WINDOW_MS = 10 * 60 * 1000
const GENERIC_ERROR = "E-mail ou senha incorretos."

const refused = () =>
  NextResponse.json({ error: GENERIC_ERROR }, { status: 400 })

export async function POST(req: NextRequest) {
  const unavailable = authUnavailableResponse()
  if (unavailable) return unavailable

  try {
    const body = (await req.json().catch(() => null)) as {
      email?: unknown
      password?: unknown
    } | null
    const email =
      typeof body?.email === "string" ? body.email.toLowerCase().trim() : ""
    const password = body?.password

    if (!email || !isValidEmail(email)) {
      return NextResponse.json({ error: "Informe um e-mail válido." }, { status: 400 })
    }

    if (!password || typeof password !== "string") {
      return NextResponse.json({ error: "Informe a sua senha." }, { status: 400 })
    }

    if (password.length > MAX_LOGIN_PASSWORD_LENGTH) return refused()

    const limited = await rateLimitResponse(
      [`login:ip:${clientIp(req)}`, { windowMs: WINDOW_MS, max: 30 }],
      [`login:email:${email}`, { windowMs: WINDOW_MS, max: 10 }]
    )
    if (limited) return limited

    const result = await verifyCustomerCredentials(email, password)
    if (!result.success) return refused()

    const { customer } = result
    await setSessionCookie({
      customerId: customer._id,
      email: customer.email ?? email,
      name: customer.name ?? undefined,
    })

    return NextResponse.json({
      ok: true,
      customer: { name: customer.name, email: customer.email },
    })
  } catch (err) {
    console.error(
      `[auth] entrar-senha route error (${
        err instanceof Error ? err.name : "unknown error"
      })`
    )
    return NextResponse.json(
      { error: "Não foi possível realizar o login agora. Tente novamente." },
      { status: 500 }
    )
  }
}
