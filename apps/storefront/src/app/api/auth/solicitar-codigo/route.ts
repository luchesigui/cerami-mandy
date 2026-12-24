import { NextRequest, NextResponse } from "next/server"

import { isValidEmail } from "@lib/br-documents"
import { requestOtp } from "@lib/auth/otp"
import { authUnavailableResponse } from "@lib/auth/session"
import { clientIp } from "@lib/client-ip"
import { rateLimitResponse } from "@lib/rate-limit"

const WINDOW_MS = 10 * 60 * 1000

export async function POST(req: NextRequest) {
  const unavailable = authUnavailableResponse()
  if (unavailable) return unavailable

  try {
    const body = (await req.json().catch(() => null)) as {
      email?: unknown
    } | null
    const email =
      typeof body?.email === "string" ? body.email.toLowerCase().trim() : ""

    if (!email || !isValidEmail(email)) {
      return NextResponse.json({ error: "Informe um e-mail válido." }, { status: 400 })
    }

    // Shared with sign-up: both send an email with a code.
    const limited = await rateLimitResponse(
      [`code-send:ip:${clientIp(req)}`, { windowMs: WINDOW_MS, max: 20 }],
      [`code-send:email:${email}`, { windowMs: WINDOW_MS, max: 4 }]
    )
    if (limited) return limited

    const result = await requestOtp(email)
    if (!result.success) {
      return result.retryAfter
        ? NextResponse.json(
            { error: result.error },
            { status: 429, headers: { "Retry-After": String(result.retryAfter) } }
          )
        : NextResponse.json({ error: result.error }, { status: 500 })
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error(
      `[auth] request-otp route error (${
        err instanceof Error ? err.name : "unknown error"
      })`
    )
    return NextResponse.json({ error: "Não foi possível enviar o código agora." }, { status: 500 })
  }
}
